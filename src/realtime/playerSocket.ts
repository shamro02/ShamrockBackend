import type { Server as HttpServer } from "http";
import { Server, type Socket } from "socket.io";
import { originAllowed } from "../app";
import { User } from "../models/User";
import { verifyToken } from "../utils/jwt";
import { eventBus, type BalanceEvent, type SiteEvent } from "./eventBus";
import { markActive } from "./presence";
import { markInGame, markLeftGame } from "./inGame";
import { addStreamClient, removeStreamClient, type StreamClient } from "./jackpotStream";
import { onStreamOpened } from "../services/jackpot";
import { listOverrides, lobbyBus } from "../controllers/lobbyController";
import { publicSiteSwitches } from "../controllers/siteProtectionController";

/**
 * One socket per open page (player pages and the signed-out lobby) — it replaces the page's
 * repeated checks and its separate live streams. Spins do NOT use it: they stay plain requests
 * (games/shared/playRoutes.ts), so money never depends on this connection.
 *
 * Server → page
 *   site              { inspectLock, maintenance, maintenanceMessage }  on connect + when changed
 *   lobby             { games }                    lobby cards' admin overrides, on connect + when changed
 *   balance           { newBalance }               a balance change outside a spin (signed in)
 *   announcements     –                            the player's Vendor changed its announcements
 *   session:replaced  –                            this account logged in elsewhere (then closed)
 *   jackpot:state     { gameId, data }             the pool, for a game that watches it
 *   jackpot:pending   { gameId, data }             a jackpot hit ready for this player
 *
 * Page → server (signed in)
 *   game:enter gameId / game:leave       the player is in this game (realtime/inGame.ts)
 *   jackpot:watch { gameId, canDeliver } / jackpot:unwatch { gameId }
 *   visible boolean                      the tab is shown — counts the player online
 *
 * The page re-sends game:enter / jackpot:watch after every reconnect, and the server sends the
 * site / lobby state again, so a dropped connection catches up by itself.
 */

/** Under /api so the existing reverse-proxy rule for the API reaches it. */
export const SOCKET_PATH = "/api/socket.io";
/** How often players with an open page are marked online / in their game (in memory, no network). */
const REFRESH_MS = 15_000;
const GAME_ID = /^[a-z0-9-]{1,64}$/;

interface SocketData {
  userId: string | null;
  sid: string | null;
  vendorId: string | null;
  replaced: boolean;
  game: string | null;
  visible: boolean;
  jackpot: Map<string, StreamClient>;
}

type PlayerSocket = Socket & { data: SocketData };

let io: Server | null = null;

const userRoom = (userId: string) => `user:${userId}`;
const vendorRoom = (vendorId: string) => `vendor:${vendorId}`;

/** Who's behind the socket: signed out (no / bad token) still gets the public state. */
async function identify(socket: PlayerSocket): Promise<void> {
  const data = socket.data;
  data.userId = null;
  data.sid = null;
  data.vendorId = null;
  data.replaced = false;
  data.game = null;
  data.visible = true;
  data.jackpot = new Map();

  const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
  if (typeof token !== "string" || !token) return;
  let claims: { userId: string; sid?: string };
  try {
    claims = verifyToken(token);
  } catch {
    return;
  }
  const user = await User.findById(claims.userId).select("disabled deletedAt sessionId vendorId").lean();
  if (!user || user.disabled || user.deletedAt) return;
  data.userId = String(claims.userId);
  data.sid = claims.sid ?? null;
  data.vendorId = user.vendorId ? String(user.vendorId) : null;
  data.replaced = !!user.sessionId && claims.sid !== user.sessionId;
}

/** Another of the player's open pages still sits in a game (several tabs). */
function otherGameOf(userId: string, except: string): string | null {
  if (!io) return null;
  for (const id of io.sockets.adapter.rooms.get(userRoom(userId)) ?? []) {
    if (id === except) continue;
    const other = io.sockets.sockets.get(id) as PlayerSocket | undefined;
    if (other?.data.game) return other.data.game;
  }
  return null;
}

function leaveGame(socket: PlayerSocket): void {
  const { userId, game } = socket.data;
  socket.data.game = null;
  if (!userId || !game) return;
  const other = otherGameOf(userId, socket.id);
  if (other) markInGame(userId, other);
  else markLeftGame(userId);
}

function unwatch(socket: PlayerSocket, gameId: string): void {
  const client = socket.data.jackpot.get(gameId);
  if (!client) return;
  removeStreamClient(client.id);
  socket.data.jackpot.delete(gameId);
}

function wireSignedIn(socket: PlayerSocket, userId: string): void {
  socket.on("visible", (visible: unknown) => {
    socket.data.visible = visible !== false;
    if (socket.data.visible) markActive(userId);
  });

  socket.on("game:enter", (gameId: unknown) => {
    if (typeof gameId !== "string" || !GAME_ID.test(gameId)) return;
    socket.data.game = gameId;
    markInGame(userId, gameId);
    markActive(userId);
  });
  socket.on("game:leave", () => leaveGame(socket));

  socket.on("jackpot:watch", (body: unknown) => {
    const { gameId, canDeliver } = (body ?? {}) as { gameId?: unknown; canDeliver?: unknown };
    if (typeof gameId !== "string" || !GAME_ID.test(gameId)) return;
    unwatch(socket, gameId);
    const client = addStreamClient({ userId, gameId, canDeliver: canDeliver === true }, (frame) =>
      socket.emit(`jackpot:${frame.event}`, { gameId, data: frame.data })
    );
    socket.data.jackpot.set(gameId, client);
    onStreamOpened(client);
  });
  socket.on("jackpot:unwatch", (body: unknown) => {
    const gameId = (body as { gameId?: unknown } | null)?.gameId;
    if (typeof gameId === "string") unwatch(socket, gameId);
  });

  socket.on("disconnect", () => {
    for (const gameId of [...socket.data.jackpot.keys()]) unwatch(socket, gameId);
    leaveGame(socket);
  });
}

function onConnect(socket: PlayerSocket): void {
  // signed in: wired up at once (before anything is awaited), so the page's first messages —
  // sent the moment it connects — are never missed
  const { userId, vendorId } = socket.data;
  if (userId && socket.data.replaced) {
    socket.emit("session:replaced");
    socket.disconnect(true);
    return;
  }
  if (userId) {
    socket.join(userRoom(userId));
    if (vendorId) socket.join(vendorRoom(vendorId));
    markActive(userId);
    wireSignedIn(socket, userId);
  }
  // the public state, signed in or not
  Promise.all([publicSiteSwitches(), listOverrides()]).then(
    ([site, games]) => {
      socket.emit("site", site);
      socket.emit("lobby", { games });
    },
    (err) => console.error("[socket] first state failed", err)
  );
}

/** Starts the socket on the API's HTTP server. Call once, before listen. */
export function attachPlayerSocket(server: HttpServer): Server {
  const ioServer = new Server(server, {
    path: SOCKET_PATH,
    serveClient: false,
    cors: {
      origin: (origin, cb) => cb(originAllowed(origin) ? null : new Error("Not allowed by CORS"), originAllowed(origin)),
      credentials: true,
    },
    // how fast a page that vanished (no clean close) is noticed: about 45 s at most
    pingInterval: 20_000,
    pingTimeout: 25_000,
    maxHttpBufferSize: 10_000,
  });
  io = ioServer;

  ioServer.use((socket, next) => {
    identify(socket as PlayerSocket).then(
      () => next(),
      () => next() // a database hiccup: connect as signed out rather than refuse
    );
  });
  ioServer.on("connection", (socket) => {
    onConnect(socket as PlayerSocket);
  });

  eventBus.on("balance", (p: BalanceEvent) => {
    ioServer.to(userRoom(p.userId)).emit("balance", { newBalance: p.newBalance });
  });
  eventBus.on("site", (p: SiteEvent) => ioServer.emit("site", p));
  lobbyBus.on("lobby", (p: unknown) => ioServer.emit("lobby", p));
  eventBus.on("announcements", ({ vendorId }: { vendorId: string }) => {
    ioServer.to(vendorRoom(vendorId)).emit("announcements");
  });
  eventBus.on("session", ({ userId, sid }: { userId: string; sid: string }) => {
    for (const id of ioServer.sockets.adapter.rooms.get(userRoom(userId)) ?? []) {
      const s = ioServer.sockets.sockets.get(id) as PlayerSocket | undefined;
      if (!s || s.data.sid === sid) continue;
      s.emit("session:replaced");
      s.disconnect(true);
    }
  });

  // players with an open page stay online, and in their game, without any request from the page
  setInterval(() => {
    for (const raw of ioServer.sockets.sockets.values()) {
      const s = raw as PlayerSocket;
      const { userId, game, visible } = s.data;
      if (!userId) continue;
      if (game) markInGame(userId, game);
      if (visible || game) markActive(userId);
    }
  }, REFRESH_MS).unref();

  return ioServer;
}

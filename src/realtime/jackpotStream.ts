import { Response } from "express";
import { randomUUID } from "crypto";
import { markActive } from "./presence";

const PING_INTERVAL_MS = 20_000;

/**
 * One open game watching the jackpot = one client here. It arrives over the player's socket
 * (realtime/playerSocket.ts, "jackpot:watch") — or, from a page loaded before the socket existed,
 * over the old SSE stream (openStream below). While it's open the player counts as playing that
 * game (the jackpot service reads `listStreamClients` to pick random winners), and the server pushes
 * the live tier balances and any jackpot hit that's ready for them — so the game never polls.
 */
export interface StreamClient {
  id: string;
  userId: string;
  gameId: string;
  /** The game can force its feature and pay a jackpot (not every game is wired up yet). */
  canDeliver: boolean;
  send: (frame: Frame) => void;
}

/** An event with its payload serialised once, so a broadcast doesn't re-serialise it per client. */
export interface Frame {
  event: string;
  data: string;
}

const clients = new Map<string, StreamClient>();

export function sseFrame(event: string, payload: unknown): Frame {
  return { event, data: JSON.stringify(payload) };
}

/** Adds a watcher; `send` delivers a frame to it. Remove it with removeStreamClient. */
export function addStreamClient(info: { userId: string; gameId: string; canDeliver: boolean }, send: (frame: Frame) => void): StreamClient {
  const client: StreamClient = { id: randomUUID(), ...info, send };
  clients.set(client.id, client);
  markActive(client.userId);
  return client;
}

export function removeStreamClient(id: string): void {
  clients.delete(id);
}

/** The old SSE stream (GET /api/jackpot/stream) — kept for pages loaded before the socket. */
export function openStream(res: Response, info: { userId: string; gameId: string; canDeliver: boolean }): StreamClient {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    // Stops nginx-style proxies from buffering the stream.
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();

  const write = (text: string) => {
    try {
      res.write(text);
    } catch {
      /* socket already gone — its close handler removes it */
    }
  };
  const client = addStreamClient(info, (frame) => write(`event: ${frame.event}\ndata: ${frame.data}\n\n`));

  // Keeps the connection (and the player's online status) alive while they sit in the game.
  const pingId = setInterval(() => {
    write(": ping\n\n");
    markActive(client.userId);
  }, PING_INTERVAL_MS);

  res.on("close", () => {
    clearInterval(pingId);
    removeStreamClient(client.id);
  });
  return client;
}

export function listStreamClients(): StreamClient[] {
  return Array.from(clients.values());
}

export function sendFrame(client: StreamClient, frame: Frame): void {
  try {
    client.send(frame);
  } catch {
    /* connection already gone — removed when it closes */
  }
}

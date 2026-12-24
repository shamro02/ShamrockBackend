import { Request, Response } from "express";
import { EventEmitter } from "events";
import { Types } from "mongoose";
import { LobbyGame, LOBBY_TAGS, LobbyTag } from "../models/LobbyGame";
import { ComingSoonGame, COMING_SOON_CATEGORIES, ComingSoonCategory } from "../models/ComingSoonGame";
import { webpSize } from "./homeBackgroundController";
import { registerSseClient } from "../realtime/sse";

export interface LobbyGameOverride {
  slug: string;
  visible: boolean;
  tag: LobbyTag | null;
  /** false = switched off site-wide by the Super Admin. */
  enabled: boolean;
}

/** Its own bus (not the shared eventBus) because every open home page holds a listener — that
 * can be far more than the shared bus's listener cap. */
export const lobbyBus = new EventEmitter();
lobbyBus.setMaxListeners(0);

const SLUG_PATTERN = /^[a-z0-9-]{1,64}$/;
const VALID_TAGS = new Set<string>(LOBBY_TAGS);

/** Every open page's socket asks for this when it connects (thousands at once after a deploy):
 * kept in memory, re-read after every admin change and at most this old otherwise. */
const OVERRIDES_CACHE_MS = 30_000;
let overridesCache: { at: number; games: LobbyGameOverride[] } | null = null;

export async function listOverrides(): Promise<LobbyGameOverride[]> {
  if (overridesCache && Date.now() - overridesCache.at < OVERRIDES_CACHE_MS) return overridesCache.games;
  const docs = await LobbyGame.find().select("slug visible tag enabled").lean();
  const games = docs.map((d) => ({ slug: d.slug, visible: d.visible, tag: d.tag ?? null, enabled: d.enabled !== false }));
  overridesCache = { at: Date.now(), games };
  return games;
}

/** A "Coming soon" card the Super Admin added (no picture bytes: the page loads them from
 * /api/lobby/coming-soon/:slug/image?v=<version>). */
export interface ComingSoonCard {
  slug: string;
  name: string;
  category: ComingSoonCategory;
  version: number;
}

let comingSoonCache: { at: number; cards: ComingSoonCard[] } | null = null;

export async function listComingSoon(): Promise<ComingSoonCard[]> {
  if (comingSoonCache && Date.now() - comingSoonCache.at < OVERRIDES_CACHE_MS) return comingSoonCache.cards;
  const docs = await ComingSoonGame.find().select("slug name category updatedAt").sort({ createdAt: 1 }).lean();
  const cards = docs.map((d) => ({ slug: d.slug, name: d.name, category: d.category, version: new Date(d.updatedAt).getTime() }));
  comingSoonCache = { at: Date.now(), cards };
  return cards;
}

/** What every page gets on "lobby": the admin's per-game settings and the added coming-soon cards. */
export async function lobbyPayload(): Promise<{ games: LobbyGameOverride[]; comingSoon: ComingSoonCard[] }> {
  const [games, comingSoon] = await Promise.all([listOverrides(), listComingSoon()]);
  return { games, comingSoon };
}

async function announceLobby(): Promise<void> {
  overridesCache = null;
  comingSoonCache = null;
  lobbyBus.emit("lobby", await lobbyPayload());
}

/** Games the Super Admin switched off site-wide. */
export async function disabledGames(): Promise<string[]> {
  return (await listOverrides()).filter((g) => !g.enabled).map((g) => g.slug);
}

/** Public: the lobby is browsable signed-out, so no auth. */
export async function getLobbyGames(_req: Request, res: Response): Promise<void> {
  res.json(await lobbyPayload());
}

/** Public SSE: sends the full override list on connect, then again on every admin change. */
export async function streamLobbyGames(req: Request, res: Response): Promise<void> {
  registerSseClient(req, res, lobbyBus, ["lobby"]);
  res.write(`event: lobby\ndata: ${JSON.stringify(await lobbyPayload())}\n\n`);
}

/** Admin: sets one game's visibility and badge. */
export async function updateLobbyGame(req: Request, res: Response): Promise<void> {
  const { slug } = req.params;
  const { visible, tag } = req.body ?? {};

  if (!SLUG_PATTERN.test(slug)) {
    res.status(400).json({ error: "Invalid game slug" });
    return;
  }
  if (typeof visible !== "boolean") {
    res.status(400).json({ error: "visible must be true or false" });
    return;
  }
  if (tag !== null && !VALID_TAGS.has(tag)) {
    res.status(400).json({ error: `tag must be null or one of ${LOBBY_TAGS.join(", ")}` });
    return;
  }

  const doc = await LobbyGame.findOneAndUpdate(
    { slug },
    { $set: { visible, tag } },
    { upsert: true, new: true }
  );

  await announceLobby();
  res.json({ game: { slug: doc.slug, visible: doc.visible, tag: doc.tag ?? null, enabled: doc.enabled !== false } });
}

/** Super Admin: switches one game on or off for the whole site. Its card setting (shown/hidden, badge)
 * and every Vendor's own game list are kept, so switching it back on restores them. */
export async function setGameEnabled(req: Request, res: Response): Promise<void> {
  const { slug } = req.params;
  const { enabled } = req.body ?? {};

  if (!SLUG_PATTERN.test(slug)) {
    res.status(400).json({ error: "Invalid game slug" });
    return;
  }
  if (typeof enabled !== "boolean") {
    res.status(400).json({ error: "enabled must be true or false" });
    return;
  }

  const doc = await LobbyGame.findOneAndUpdate({ slug }, { $set: { enabled } }, { upsert: true, new: true, setDefaultsOnInsert: true });

  await announceLobby();
  res.json({ game: { slug: doc.slug, visible: doc.visible, tag: doc.tag ?? null, enabled: doc.enabled !== false } });
}

/* ---------------- "Coming soon" cards added by the Super Admin (Games On/Off) ---------------- */

const CARD_MAX_BYTES = 1024 * 1024;
const NAME_MAX = 40;

/** JPEG's width / height from its SOF marker — null if it isn't a JPEG. */
function jpegSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

/** GET /api/lobby/coming-soon/:slug/image?v=<version> — public: the card picture. A new upload is a
 * new card (new slug), so browsers may keep a copy for a year. */
export async function getComingSoonImage(req: Request, res: Response): Promise<void> {
  if (!SLUG_PATTERN.test(req.params.slug)) {
    res.status(400).json({ error: "Invalid card" });
    return;
  }
  // not lean(): a full document gives `data` as a real Node Buffer
  const doc = await ComingSoonGame.findOne({ slug: req.params.slug }).select("data mime");
  if (!doc?.data) {
    res.status(404).json({ error: "No such card" });
    return;
  }
  // the home page is on another domain than this API
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.type(doc.mime).send(Buffer.from(doc.data));
}

/**
 * POST /api/admin/lobby/coming-soon?name=<name>&category=<slots|keno|fishing> — Super Admin only; the
 * body is the finished card picture (WebP or JPEG, portrait, made by the dashboard).
 */
export async function createComingSoon(req: Request, res: Response): Promise<void> {
  const name = typeof req.query.name === "string" ? req.query.name.trim().replace(/\s+/g, " ") : "";
  const category = String(req.query.category ?? "");
  if (!name || name.length > NAME_MAX) {
    res.status(400).json({ error: `Give the game a name (up to ${NAME_MAX} characters)` });
    return;
  }
  if (!(COMING_SOON_CATEGORIES as readonly string[]).includes(category)) {
    res.status(400).json({ error: "Pick a category" });
    return;
  }
  const body = req.body;
  if (!Buffer.isBuffer(body) || body.length === 0) {
    res.status(400).json({ error: "Send the card picture" });
    return;
  }
  if (body.length > CARD_MAX_BYTES) {
    res.status(413).json({ error: "The picture is larger than 1 MB" });
    return;
  }
  const webp = webpSize(body);
  const jpeg = webp ? null : jpegSize(body);
  const size = webp ?? jpeg;
  if (!size) {
    res.status(400).json({ error: "Only WebP or JPEG pictures can be uploaded" });
    return;
  }
  if (size.width >= size.height) {
    res.status(400).json({ error: "The card picture must be portrait" });
    return;
  }
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "game";
  const slug = `cs-${base}-${new Types.ObjectId().toHexString().slice(-6)}`;
  const doc = await ComingSoonGame.create({
    slug,
    name,
    // checked above to be one of COMING_SOON_CATEGORIES (the cast keeps every mongoose version happy)
    category: category as ComingSoonCategory,
    data: body,
    mime: webp ? "image/webp" : "image/jpeg",
    size: body.length,
    createdBy: req.staff?.username ?? null,
  });
  await announceLobby();
  res.status(201).json({ card: { slug: doc.slug, name: doc.name, category: doc.category, version: new Date(doc.updatedAt).getTime() } });
}

/** DELETE /api/admin/lobby/coming-soon/:slug — Super Admin only: the card is gone from every page,
 * with its lobby settings. */
export async function deleteComingSoon(req: Request, res: Response): Promise<void> {
  const { slug } = req.params;
  if (!SLUG_PATTERN.test(slug) || !slug.startsWith("cs-")) {
    res.status(400).json({ error: "Invalid card" });
    return;
  }
  const gone = await ComingSoonGame.deleteOne({ slug });
  if (gone.deletedCount === 0) {
    res.status(404).json({ error: "That card was already deleted" });
    return;
  }
  await LobbyGame.deleteOne({ slug });
  await announceLobby();
  res.json({ ok: true });
}

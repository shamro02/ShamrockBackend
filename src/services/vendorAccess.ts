import { Request, Response, NextFunction } from "express";
import { Types } from "mongoose";
import { User } from "../models/User";
import { verifyToken } from "../utils/jwt";
import { disabledGames } from "../controllers/lobbyController";

/**
 * Per-Vendor game access and "which Vendor is this player under" — on the hot path (every spin
 * log, every game load), so both are cached for a few seconds. The admin's changes invalidate the
 * cache on this server straight away.
 */

const CACHE_MS = 10_000;
/** An entry older than CACHE_MS is still used (and read again in the background, so a spin doesn't wait
 * for it) up to this age; past it the request waits for the read. */
const STALE_MAX_MS = 30 * 60_000;
const rereading = new Set<string>();

/** A cached value: fresh, or stale and being read again in the background; undefined = read it now. */
function cached<T>(map: Map<string, { value: T; expiresAt: number }>, tag: string, key: string, reread: () => Promise<unknown>): T | undefined {
  const hit = map.get(key);
  if (!hit) return undefined;
  const now = Date.now();
  if (hit.expiresAt > now) return hit.value;
  if (now - hit.expiresAt > STALE_MAX_MS) return undefined;
  const id = `${tag}:${key}`;
  if (!rereading.has(id)) {
    rereading.add(id);
    reread()
      .catch((err) => console.error("[vendor access] couldn't read again", err))
      .finally(() => rereading.delete(id));
  }
  return hit.value;
}

const vendorOfPlayer = new Map<string, { value: Types.ObjectId | null; expiresAt: number }>();
const blockedOfVendor = new Map<string, { value: string[]; expiresAt: number }>();

/** The player's Vendor (null = none, or not a player). */
export async function playerVendorId(userId: Types.ObjectId | string): Promise<Types.ObjectId | null> {
  const key = String(userId);
  const hit = cached(vendorOfPlayer, "player", key, () => readPlayerVendor(key));
  if (hit !== undefined) return hit;
  return readPlayerVendor(key);
}

async function readPlayerVendor(userId: string): Promise<Types.ObjectId | null> {
  const key = userId;
  const user = await User.findById(userId).select("vendorId role").lean();
  const value = user && user.role === "user" && user.vendorId ? (user.vendorId as Types.ObjectId) : null;
  vendorOfPlayer.set(key, { value, expiresAt: Date.now() + CACHE_MS });
  return value;
}

/** Games switched off for this Vendor's players. */
export async function vendorBlockedGames(vendorId: Types.ObjectId | string | null): Promise<string[]> {
  if (!vendorId) return [];
  const key = String(vendorId);
  const hit = cached(blockedOfVendor, "vendor", key, () => readBlocked(key));
  if (hit !== undefined) return hit;
  return readBlocked(key);
}

async function readBlocked(vendorId: string): Promise<string[]> {
  const key = vendorId;
  const vendor = await User.findById(vendorId).select("blockedGames").lean();
  const value = vendor?.blockedGames ?? [];
  blockedOfVendor.set(key, { value, expiresAt: Date.now() + CACHE_MS });
  return value;
}

export function invalidateVendorAccessCache(vendorId?: string): void {
  if (vendorId) blockedOfVendor.delete(vendorId);
  else blockedOfVendor.clear();
  vendorOfPlayer.clear();
}

/** Games switched off for this player: the ones the Super Admin switched off site-wide, plus their
 * Vendor's list. */
export async function playerBlockedGames(userId: string): Promise<string[]> {
  const [offSiteWide, vendorList] = await Promise.all([disabledGames(), playerVendorId(userId).then(vendorBlockedGames)]);
  if (offSiteWide.length === 0) return vendorList;
  return [...new Set([...offSiteWide, ...vendorList])];
}

/** The Keno games share one RTP config ("keno"): it's blocked only when all of them are. */
const SHARED_CONFIG_GAMES: Record<string, string[]> = { keno: ["hexa-keno", "super-keno-balls", "supernova-keno"] };

export async function isGameBlockedForPlayer(userId: string, gameId: string): Promise<boolean> {
  const blocked = await playerBlockedGames(userId);
  if (blocked.length === 0) return false;
  const members = SHARED_CONFIG_GAMES[gameId];
  return members ? members.every((g) => blocked.includes(g)) : blocked.includes(gameId);
}

/** The signed-in user's id from the Bearer token, or null (no / bad token — the route's own
 * requireAuth then answers). */
export function tokenUserId(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;
  try {
    return verifyToken(header.slice("Bearer ".length)).userId;
  } catch {
    return null;
  }
}

/** Put in front of a game's routes (and its RTP config): a player whose Vendor has this game
 * switched off gets a 403 — so a hidden lobby card can't be got around by typing the address. */
export function gameAccessGuard(gameId: string) {
  return async function (req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const userId = tokenUserId(req);
      if (userId && (await isGameBlockedForPlayer(userId, gameId))) {
        res.status(403).json({ error: "This game isn't available for your account", code: "GAME_BLOCKED" });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

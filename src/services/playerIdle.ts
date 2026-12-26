import { Request } from "express";
import { Types } from "mongoose";
import { User, type UserRole } from "../models/User";

/**
 * Every account is logged out after a while without activity (IDLE_LIMIT_MINUTES): players 15 minutes
 * (home page and games), the Super Admin, distributors and sub-distributors 30, vendors 60.
 *
 * The browser does the visible part (frontEnd src/auth/IdleLogout.tsx: a 30-second warning, then
 * logout). The server enforces it too, so a login left idle can't keep being used:
 *   - `lastActiveAt` on the player is set at login, by the browser's "still active" signal
 *     (POST /api/users/activity, sent about once a minute while the player really is active), and
 *     by any action the player sends (a POST/PUT/DELETE such as a spin) — but NOT by the page's
 *     automatic background requests (GETs like balance or announcements polling, and the
 *     in-game heartbeat), which would otherwise keep an idle player logged in forever;
 *   - requireAuth rejects a player whose lastActiveAt is older than its role's limit + GRACE_MS with
 *     401 { code: "IDLE_TIMEOUT" }, and the browser logs out.
 * Every role — players, the Super Admin, distributors, sub-distributors and vendors.
 */

/** Minutes without activity before each role is logged out (vendors then need the code to log in
 * again). Keep the same as the browser's: frontEnd src/auth/activity.ts. */
export const IDLE_LIMIT_MINUTES: Record<UserRole, number> = {
  user: 15,
  admin: 30,
  distributor: 30,
  sub_distributor: 30,
  vendor: 60,
};
/** The signal comes about once a minute, so allow for one late signal before the server says no. */
export const GRACE_MS = 90_000;
/** Don't write lastActiveAt more often than this for one player. */
const WRITE_EVERY_MS = 30_000;

export const IDLE_TIMEOUT_CODE = "IDLE_TIMEOUT";

/** Is this player past the idle limit? (A player never seen yet — e.g. logged in before this
 * existed — is not; their clock starts now.) */
export function isIdleExpired(lastActiveAt: Date | null | undefined, role: UserRole, now = Date.now()): boolean {
  return !!lastActiveAt && now - lastActiveAt.getTime() > IDLE_LIMIT_MINUTES[role] * 60_000 + GRACE_MS;
}

/** Requests that count as the player doing something: anything that isn't a plain read, except
 * the automatic in-game heartbeat and reports of past play (which the browser may re-send long
 * after the spin — live play is covered by the browser's activity signal instead). */
export function countsAsActivity(req: Request): boolean {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return false;
  if (settlesPastPlay(req)) return false;
  return !/\/api\/users\/in-game(\/|$)/.test(req.originalUrl);
}

/**
 * Requests that settle play which has ALREADY happened — never refused for being idle (the login
 * itself is still checked). The browser re-sends a spin report that didn't get through, and a
 * refused one is dropped for good (frontEnd api/spinLogQueue.ts), so refusing it here would lose a
 * spin the player really played, and its balance change. Starting new play is still refused.
 *   - a slot spin's report: POST /api/games/<id>/spin-log
 *   - Tiger Strike's hits and the end of a visit: POST /api/games/tiger-strike/session/<id>/hits|end
 *   - a server-decided game's bonus offer being taken: POST /api/games/<id>/bonus/take
 *   - a jackpot win being claimed: POST /api/jackpot/claim
 */
export function settlesPastPlay(req: Request): boolean {
  if (req.method !== "POST") return false;
  const path = req.originalUrl.split("?")[0];
  return (
    /^\/api\/games\/[^/]+\/spin-log$/.test(path) ||
    /^\/api\/games\/tiger-strike\/session\/[^/]+\/(hits|end)$/.test(path) ||
    /^\/api\/games\/[^/]+\/bonus\/take$/.test(path) ||
    path === "/api/jackpot/claim"
  );
}

/** Record activity now (skipped when it was recorded very recently, to keep DB writes low). */
export async function touchActivity(userId: string | Types.ObjectId, lastActiveAt: Date | null | undefined, force = false): Promise<void> {
  const now = Date.now();
  if (!force && lastActiveAt && now - lastActiveAt.getTime() < WRITE_EVERY_MS) return;
  await User.updateOne({ _id: userId }, { $set: { lastActiveAt: new Date(now) } });
}

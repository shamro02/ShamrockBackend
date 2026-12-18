import { Request, Response, NextFunction } from "express";
import { verifyToken } from "../utils/jwt";
import { User, type UserRole } from "../models/User";
import { markActive } from "../realtime/presence";
import { MAINTENANCE_CODE, isMaintenanceOn } from "../controllers/siteProtectionController";
import { onUserWrite } from "../services/fastSpinWatch";
import { IDLE_LIMIT_MINUTES, IDLE_TIMEOUT_CODE, countsAsActivity, isIdleExpired, settlesPastPlay, touchActivity } from "../services/playerIdle";

/** 401 code: this account logged in on another device / browser, which replaced this login. */
export const SESSION_REPLACED_CODE = "SESSION_REPLACED";

/** A spin's login check uses the account as read up to this long ago — dropped at once whenever the
 * account is written (logged in elsewhere, disabled, removed…: services/fastSpinWatch.ts), so a spin
 * doesn't wait for the database just to check it. */
const KEEP_MS = 15_000;
/** Older than KEEP_MS (up to this): still used while it's read again in the background — so a player who
 * paused doesn't wait on their next spin. Any write to the account drops it at once. */
const STALE_MS = 30 * 60_000;
const LOGIN_FIELDS = "disabled deletedAt role lastActiveAt sessionId idleLocked";
type LoginUser = { disabled?: boolean; deletedAt?: Date | null; role: UserRole; lastActiveAt?: Date | null; sessionId?: string | null; idleLocked?: boolean };
const kept = new Map<string, { user: LoginUser; at: number }>();
/** Moves on with every write to the account: a read that started before it isn't kept. */
const writes = new Map<string, number>();
let allWrites = 0;
onUserWrite((userId) => {
  if (userId === null) {
    allWrites++;
    kept.clear();
  } else {
    writes.set(userId, (writes.get(userId) ?? 0) + 1);
    kept.delete(userId);
  }
});

const rereading = new Set<string>();

async function loginUser(userId: string, keep: boolean): Promise<LoginUser | null> {
  const hit = keep ? kept.get(userId) : undefined;
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < KEEP_MS) return hit.user;
  if (hit && age < STALE_MS) {
    if (!rereading.has(userId)) {
      rereading.add(userId);
      readLoginUser(userId, true)
        .catch((err) => console.error("[auth] couldn't read the account again", err))
        .finally(() => rereading.delete(userId));
    }
    return hit.user;
  }
  return readLoginUser(userId, keep);
}

async function readLoginUser(userId: string, keep: boolean): Promise<LoginUser | null> {
  const before = `${allWrites}/${writes.get(userId) ?? 0}`;
  const user = await User.findById(userId).select(LOGIN_FIELDS).lean<LoginUser>();
  if (keep && user && before === `${allWrites}/${writes.get(userId) ?? 0}`) {
    if (kept.size > 50_000) kept.clear();
    kept.set(userId, { user, at: Date.now() });
  }
  return user;
}

/** Spins (POST …/play): the requests a player sends most, and waits on — and the game opening (POST
 * …/recover), so the login is ready for the first spin. */
const isSpin = (req: Request) => req.method === "POST" && /\/(play|recover)$/.test(req.originalUrl.split("?")[0]);

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing or invalid Authorization header" });
    return;
  }

  const token = header.slice("Bearer ".length);
  let userId: string;
  let sid: string | undefined;
  try {
    const payload = verifyToken(token);
    userId = payload.userId;
    sid = payload.sid;
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
    return;
  }

  try {
    const user = await loginUser(userId, isSpin(req));
    if (!user || user.disabled || user.deletedAt) {
      res.status(401).json({ error: "Account is no longer active" });
      return;
    }
    // One login per account: a newer login (another device / browser) replaced this one. A report
    // of play that already happened still goes through (see settlesPastPlay) so it isn't lost.
    if (user.sessionId && sid !== user.sessionId && !settlesPastPlay(req)) {
      res.status(401).json({ error: "Your account was logged in on another device", code: SESSION_REPLACED_CODE });
      return;
    }
    // Vendors: once logged out for inactivity (by the server here, or by their browser through
    // POST /api/auth/idle-lock) the login stays refused until they log in again with the code shown
    // (controllers/authController.ts → login).
    if (user.role === "vendor" && (user.idleLocked || isIdleExpired(user.lastActiveAt, user.role))) {
      if (!user.idleLocked) await User.updateOne({ _id: userId }, { $set: { idleLocked: true } });
      res.status(401).json({ error: `Logged out after ${IDLE_LIMIT_MINUTES[user.role]} minutes of inactivity`, code: IDLE_TIMEOUT_CODE });
      return;
    }
    // Every account (players, the Super Admin and all staff): logged out after their role's time
    // without activity (players 15 minutes, the rest 30 — services/playerIdle.ts). A report of play that already happened is never refused.
    // (Vendors: 60 minutes — handled just above)
    if (user.role !== "vendor" && isIdleExpired(user.lastActiveAt, user.role) && !settlesPastPlay(req)) {
      res.status(401).json({ error: `Logged out after ${IDLE_LIMIT_MINUTES[user.role]} minutes of inactivity`, code: IDLE_TIMEOUT_CODE });
      return;
    }
    // first request since this existed: start their clock; an action they sent: record it
    // (not waited for: the request needn't wait on it — the next one 30s on writes it again anyway)
    if (!user.lastActiveAt || countsAsActivity(req)) {
      touchActivity(userId, user.lastActiveAt)
        // that write dropped the kept login (spins): read it again now, not on the next spin
        .then(() => (isSpin(req) ? loginUser(userId, true) : null))
        .catch((err) => console.error("[auth] couldn't record activity", err));
    }
    if (user.role === "user") {
      // Maintenance mode (Super Admin → Overview): players can't play or use their account. They stay
      // logged in (GET /api/auth/me still answers) and a report of play that already happened is
      // still accepted, so nothing is lost.
      if (!settlesPastPlay(req) && req.originalUrl.split("?")[0] !== "/api/auth/me" && (await isMaintenanceOn())) {
        res.status(503).json({ error: "We're doing some maintenance. Please come back soon.", code: MAINTENANCE_CODE });
        return;
      }
    }
    req.userId = userId;
    markActive(userId);
    next();
  } catch (err) {
    next(err);
  }
}

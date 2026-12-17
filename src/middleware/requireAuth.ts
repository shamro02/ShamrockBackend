import { Request, Response, NextFunction } from "express";
import { verifyToken } from "../utils/jwt";
import { User } from "../models/User";
import { markActive } from "../realtime/presence";
import { MAINTENANCE_CODE, isMaintenanceOn } from "../controllers/siteProtectionController";
import { IDLE_LIMIT_MINUTES, IDLE_TIMEOUT_CODE, countsAsActivity, isIdleExpired, settlesPastPlay, touchActivity } from "../services/playerIdle";

/** 401 code: this account logged in on another device / browser, which replaced this login. */
export const SESSION_REPLACED_CODE = "SESSION_REPLACED";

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
    const user = await User.findById(userId).select("disabled deletedAt role lastActiveAt sessionId idleLocked").lean();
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
      touchActivity(userId, user.lastActiveAt).catch((err) => console.error("[auth] couldn't record activity", err));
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

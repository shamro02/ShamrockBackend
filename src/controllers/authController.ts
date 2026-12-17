import { isStaffRole } from "../middleware/requireStaff";
import { MAINTENANCE_CODE, isMaintenanceOn } from "./siteProtectionController";
import { randomUUID } from "crypto";
import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { IUser, User, UserRole } from "../models/User";
import { signToken } from "../utils/jwt";
import { emitSessionEvent } from "../realtime/eventBus";
import { touchActivity } from "../services/playerIdle";
import { checkCaptcha } from "../services/captcha";
import { env } from "../config/env";

function publicUser(user: {
  _id: unknown;
  email: string | null;
  username: string;
  balance: number;
  role: UserRole;
  permissions?: string[];
  avatar?: string | null;
  fullName?: string | null;
  phone?: string | null;
  createdAt?: Date;
  playerPasswordChangedAt?: Date | null;
}) {
  return {
    id: String(user._id),
    email: user.email,
    username: user.username,
    // full name (a Vendor's dashboard address is built from it)
    fullName: user.fullName ?? null,
    balance: user.balance,
    role: user.role,
    // Distributors / sub-distributors / vendors: the dashboard features they were given (their
    // dashboard shows only these)
    permissions: isStaffRole(user.role) && user.role !== "admin" ? user.permissions ?? [] : [],
    // profile picture (dashboard → Profile)
    avatarUrl: user.avatar ?? null,
    // shown in the player's profile popup on the home page
    phone: user.phone ?? null,
    createdAt: user.createdAt ? user.createdAt.toISOString() : null,
    // players may change their own password once (after that their vendor resets it)
    canChangePassword: user.role === "user" && !user.playerPasswordChangedAt,
  };
}

/** Promotes the user to admin if their email is in ADMIN_EMAILS and they aren't already. */
async function syncAdminRole(user: IUser): Promise<IUser> {
  const shouldBeAdmin = Boolean(user.email) && env.adminEmails.includes(user.email as string);
  if (shouldBeAdmin && user.role !== "admin") {
    user.role = "admin";
    await user.save();
  }
  return user;
}

/**
 * There is no sign-up: nobody can create their own account. Players are created by their Vendor
 * (or by the Super Admin under a chosen Vendor) from the dashboard — see admin/usersController.ts.
 */

/** Accepts either an email or a username as the login identifier (admin-generated accounts have no email). */
export async function login(req: Request, res: Response): Promise<void> {
  const { identifier, password } = req.body ?? {};
  // Which login form this is: "staff" = /dashboard (Super Admin, distributors, sub-distributors,
  // vendors); anything else = the players' one (home page, Android app).
  const staffForm = req.body?.portal === "staff";

  if (typeof identifier !== "string" || typeof password !== "string") {
    res.status(400).json({ error: "identifier and password are required" });
    return;
  }

  const value = identifier.trim();
  const user = await User.findOne({
    $or: [{ email: value.toLowerCase() }, { username: value }],
  });
  if (!user || user.deletedAt) {
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }
  if (user.disabled) {
    res.status(403).json({ error: "This account has been disabled" });
    return;
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }

  await syncAdminRole(user);
  // Each form only lets its own accounts in. The same answer as a wrong password, so neither form
  // tells what kind of account a username is.
  if (isStaffRole(user.role) !== staffForm) {
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }
  // Maintenance mode: only the Super Admin and Vendors can log in.
  if (user.role === "user" && (await isMaintenanceOn())) {
    res.status(503).json({ error: "We're doing some maintenance. Please come back soon.", code: MAINTENANCE_CODE });
    return;
  }
  // A Vendor logged out for inactivity must also type the code shown (services/captcha.ts) — only
  // then; every other login is unchanged. The code is used up whether it's right or wrong.
  if (user.role === "vendor" && user.idleLocked) {
    const { captchaId, captchaCode } = req.body ?? {};
    if (!captchaId || !captchaCode) {
      res.status(401).json({ error: "Please type the code shown", code: "CAPTCHA_REQUIRED" });
      return;
    }
    if (!checkCaptcha(captchaId, captchaCode)) {
      res.status(401).json({ error: "Wrong code — please type the new one", code: "CAPTCHA_WRONG" });
      return;
    }
    await User.updateOne({ _id: user._id }, { $set: { idleLocked: false } });
  }
  // a fresh login starts a fresh idle clock (services/playerIdle.ts) — every role
  await touchActivity(user._id, null, true);

  // One login per account: this login becomes the account's only valid one — any other device or
  // browser still signed in is logged out on its next request (middleware/requireAuth.ts).
  const sid = randomUUID();
  await User.updateOne({ _id: user._id }, { $set: { sessionId: sid } });
  // its pages still open elsewhere are logged out now, over their socket (realtime/playerSocket.ts)
  emitSessionEvent(String(user._id), sid);
  const token = signToken({ userId: String(user._id), sid });
  res.json({ token, user: publicUser(user) });
}

export async function me(req: Request, res: Response): Promise<void> {
  const user = await User.findById(req.userId);
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json({ user: publicUser(user) });
}

import { isStaffRole } from "../../middleware/requireStaff";
import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { User } from "../../models/User";
import { encryptPassword } from "../../utils/passwordVault";
import { emitVendorEvent } from "../../realtime/eventBus";
import { announceStaffPassword } from "../../services/staffPasswords";

/** Same rule as when a Vendor is created (vendorsController). */
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;

/**
 * PUT /api/admin/profile/password { password, confirmPassword } — the logged-in Super Admin or
 * Vendor changes ITS OWN password (no other account can be reached here). Stored like every staff
 * password: a bcrypt hash for login + the encrypted copy the Super Admin can reveal for Vendors.
 * A Vendor's change is announced on the Super Admin's live stream (no password in it — the Super
 * Admin's Vendors table re-fetches through the normal API), so it shows there at once.
 * The person stays logged in; the new password applies to the next login.
 */
export async function changeOwnPassword(req: Request, res: Response): Promise<void> {
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const confirm = typeof req.body?.confirmPassword === "string" ? req.body.confirmPassword : "";
  if (password.length < PASSWORD_MIN_LENGTH) {
    res.status(400).json({ error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters` });
    return;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    res.status(400).json({ error: `Password is too long (max ${PASSWORD_MAX_LENGTH} characters)` });
    return;
  }
  if (password !== confirm) {
    res.status(400).json({ error: "The passwords don't match" });
    return;
  }
  const user = await User.findById(req.userId).select("role parentId passwordHash passwordEncrypted");
  if (!user || !isStaffRole(user.role)) {
    res.status(403).json({ error: "Dashboard access required" });
    return;
  }
  if (await bcrypt.compare(password, user.passwordHash)) {
    res.status(400).json({ error: "That's already your current password" });
    return;
  }
  user.passwordHash = await bcrypt.hash(password, 10);
  user.passwordEncrypted = encryptPassword(password);
  await user.save();
  if (user.role === "vendor") emitVendorEvent({ vendorId: String(user._id), change: "password" });
  // the Super Admin's and the parent's lists show the new one at once (no password in the event)
  announceStaffPassword(user);
  res.json({ ok: true });
}

/**
 * The logged-in staff account's own profile (dashboard → Profile) — the Super Admin's or a
 * Vendor's. Behind requireAuth + requireStaff (routes/adminRoutes.ts); every action only ever
 * touches the caller's own account.
 */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_PATTERN = /^[+\d][\d\s()-]{4,24}$/;
/** A data URL of a PNG / JPEG / WebP image — resized in the browser to 256×256 before upload. */
const AVATAR_PATTERN = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const AVATAR_MAX_CHARS = 300_000; // ≈ 220 KB of image

function profileOf(u: {
  _id: unknown;
  username: string;
  role: string;
  fullName?: string | null;
  email?: string | null;
  phone?: string | null;
  avatar?: string | null;
  createdAt: Date;
  permissions?: string[];
}) {
  return {
    id: String(u._id),
    username: u.username,
    role: u.role,
    fullName: u.fullName ?? null,
    email: u.email ?? null,
    phone: u.phone ?? null,
    avatarUrl: u.avatar ?? null,
    createdAt: u.createdAt,
    permissions: isStaffRole(u.role) && u.role !== "admin" ? u.permissions ?? [] : [],
  };
}

const FIELDS = "username role fullName email phone avatar createdAt permissions";

/** GET /api/admin/profile */
export async function getProfile(req: Request, res: Response): Promise<void> {
  const me = await User.findById(req.staff!.userId).select(FIELDS).lean();
  if (!me) return void res.status(404).json({ error: "Account not found" });
  res.json({ profile: profileOf(me) });
}

/** PATCH /api/admin/profile { fullName?, email?, phone? } — empty = clear it. The username can't change. */
export async function updateProfile(req: Request, res: Response): Promise<void> {
  const me = await User.findById(req.staff!.userId);
  if (!me) return void res.status(404).json({ error: "Account not found" });
  const { fullName, email, phone } = req.body ?? {};

  // Every value is checked for its type first, then trimmed and validated.
  if (fullName !== undefined) {
    if (fullName !== null && typeof fullName !== "string") return void res.status(400).json({ error: "Invalid full name" });
    const name = (fullName ?? "").trim().replace(/\s+/g, " ");
    if (name.length > 80) return void res.status(400).json({ error: "Full name is too long (max 80 characters)" });
    me.fullName = name || null;
  }
  if (email !== undefined) {
    if (email !== null && typeof email !== "string") return void res.status(400).json({ error: "Invalid email address" });
    const mail = (email ?? "").trim().toLowerCase() || null;
    if (mail && (mail.length > 254 || !EMAIL_PATTERN.test(mail))) return void res.status(400).json({ error: "Invalid email address" });
    if (mail && (await User.exists({ email: mail, _id: { $ne: me._id } }))) {
      return void res.status(409).json({ error: "That email is already used by another account" });
    }
    me.email = mail;
  }
  if (phone !== undefined) {
    if (phone !== null && typeof phone !== "string") return void res.status(400).json({ error: "Invalid phone number" });
    const tel = (phone ?? "").trim() || null;
    if (tel && !PHONE_PATTERN.test(tel)) return void res.status(400).json({ error: "Invalid phone number" });
    if (tel && (await User.exists({ phone: tel, _id: { $ne: me._id } }))) {
      return void res.status(409).json({ error: "That phone number is already used by another account" });
    }
    me.phone = tel;
  }

  await me.save();
  res.json({ profile: profileOf(me.toObject()) });
}

/** PUT /api/admin/profile/avatar { image: "data:image/…;base64,…" } */
export async function updateAvatar(req: Request, res: Response): Promise<void> {
  const image = req.body?.image;
  if (typeof image !== "string" || !AVATAR_PATTERN.test(image)) {
    return void res.status(400).json({ error: "Choose a PNG, JPEG or WebP image" });
  }
  if (image.length > AVATAR_MAX_CHARS) return void res.status(400).json({ error: "That image is too large" });
  const me = await User.findByIdAndUpdate(req.staff!.userId, { $set: { avatar: image } }, { new: true }).select(FIELDS).lean();
  if (!me) return void res.status(404).json({ error: "Account not found" });
  res.json({ profile: profileOf(me) });
}

/** DELETE /api/admin/profile/avatar */
export async function removeAvatar(req: Request, res: Response): Promise<void> {
  const me = await User.findByIdAndUpdate(req.staff!.userId, { $set: { avatar: null } }, { new: true }).select(FIELDS).lean();
  if (!me) return void res.status(404).json({ error: "Account not found" });
  res.json({ profile: profileOf(me) });
}

import { Request, Response } from "express";
import { User } from "../../models/User";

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
    permissions: u.role === "vendor" ? u.permissions ?? [] : [],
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

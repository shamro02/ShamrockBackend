import { USERNAME_TAKEN, isUsernameTaken, retireUsername } from "../../utils/usernames";
import { balanceHistoryOf } from "./staffBalanceController";
import { Request, Response } from "express";
import { Types } from "mongoose";
import { randomInt } from "crypto";
import bcrypt from "bcryptjs";
import { User } from "../../models/User";
import { permissionsFor } from "../../config/vendorPermissions";
import type { Staff } from "../../middleware/requireStaff";
import { encryptPassword, decryptPassword } from "../../utils/passwordVault";
import { moveVendorBalance, recordVendorBalance } from "../../services/vendorBalance";
import { startDefaultHold } from "../../services/houseHold";

/**
 * Vendors (dashboard → Vendor → Add Vendor). Behind requireAuth + requireAdmin (routes/adminRoutes.ts),
 * so only an admin (the Super Admin) can use any of this. A Vendor is an account with role "vendor".
 *
 * Delete is a soft delete (the Vendor can't log in and moves to the "Deleted" tab); purge then
 * removes a deleted Vendor from the database for good.
 */

export const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,32}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_PATTERN = /^[+\d][\d\s()-]{4,24}$/;
export const PASSWORD_MIN_LENGTH = 8;
const VENDOR_FIELDS = "username fullName email phone permissions vendorBalance parentId ancestors disabled deletedAt createdAt +passwordEncrypted";

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export type Check<T> = { ok: true; value: T } | { ok: false; error: string };

// Every value is checked for its type first (an object where a string belongs is how query
// injection gets in), then trimmed and validated.
/** The nick name (stored as fullName) of a vendor / distributor / sub-distributor — optional: empty
 * means none (null). */
export function checkFullName(value: unknown): Check<string | null> {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!name) return { ok: true, value: null };
  if (name.length > 80) return { ok: false, error: "Nick name is too long (max 80 characters)" };
  return { ok: true, value: name };
}

export function checkEmail(value: unknown): Check<string | null> {
  if (value === undefined || value === null || value === "") return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false, error: "Invalid email address" };
  const mail = value.trim().toLowerCase() || null;
  if (mail && (mail.length > 254 || !EMAIL_PATTERN.test(mail))) return { ok: false, error: "Invalid email address" };
  return { ok: true, value: mail };
}

export function checkPhone(value: unknown): Check<string | null> {
  if (value === undefined || value === null || value === "") return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false, error: "Invalid phone number" };
  const tel = value.trim() || null;
  if (tel && !PHONE_PATTERN.test(tel)) return { ok: false, error: "Invalid phone number" };
  return { ok: true, value: tel };
}

// No look-alike characters (0/O, 1/l/I), so a reset password read out or copied by hand is typed right.
const PASSWORD_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
export function generatePassword(length = 10): string {
  for (;;) {
    let out = "";
    for (let i = 0; i < length; i++) out += PASSWORD_CHARS[randomInt(0, PASSWORD_CHARS.length)];
    if (/\d/.test(out) && /[a-z]/.test(out) && /[A-Z]/.test(out)) return out;
  }
}

export function readPassword(encrypted: string | null | undefined): string | null {
  if (!encrypted) return null;
  try {
    return decryptPassword(encrypted);
  } catch {
    return null;
  }
}

/** What the dashboard shows for a Vendor — the current password too (admin only), never the hash.
 * Vendors added before passwords were stored have password null. */
function publicVendor(v: {
  _id: unknown;
  username: string;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  permissions?: string[];
  vendorBalance?: number;
  passwordEncrypted?: string | null;
  parentId?: Types.ObjectId | null;
  ancestors?: Types.ObjectId[];
  disabled: boolean;
  deletedAt?: Date | null;
  createdAt: Date;
}, showPassword = true) {
  return {
    _id: String(v._id),
    username: v.username,
    fullName: v.fullName,
    email: v.email,
    phone: v.phone,
    permissions: v.permissions ?? [],
    vendorBalance: v.vendorBalance ?? 0,
    password: showPassword ? readPassword(v.passwordEncrypted) : null,
    // where it sits in the staff tree (null = unassigned — a vendor from before the tree)
    subDistributorId: v.parentId ? String(v.parentId) : null,
    distributorId: v.ancestors?.length ? String(v.ancestors[0]) : null,
    disabled: v.disabled,
    deletedAt: v.deletedAt ?? null,
    createdAt: v.createdAt,
  };
}

/** The Vendor with this id (any status), or null — a bad id is just "not found". With `staff`: a
 * sub-distributor only finds its own vendors (the Super Admin any). */
async function findVendor(id: unknown, staff?: Staff) {
  if (typeof id !== "string" || !Types.ObjectId.isValid(id)) return null;
  const own = staff && staff.role !== "admin" ? { parentId: new Types.ObjectId(staff.userId) } : {};
  return User.findOne({ _id: id, role: "vendor", ...own }).select(VENDOR_FIELDS);
}

/** Whether this staff member may see this vendor's password: the Super Admin, or the vendor's own
 * sub-distributor given accounts.view_password. */
const seesVendorPassword = (staff: Staff, v: { parentId?: Types.ObjectId | null }) =>
  staff.role === "admin" || (String(v.parentId) === staff.userId && staff.permissions.includes("accounts.view_password"));

const notFound = (res: Response) => res.status(404).json({ error: "Vendor not found" });

/**
 * GET /api/admin/vendors?status=active|deleted|all[&subDistributorId=][&distributorId=] — newest
 * first. The Super Admin: every vendor; a distributor / sub-distributor: the vendors under it.
 */
export async function listVendors(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const status = String(req.query.status ?? "active");
  const filter: Record<string, unknown> =
    status === "deleted" ? { deletedAt: { $ne: null } } : status === "all" ? {} : { deletedAt: null };
  if (staff.role !== "admin") filter.ancestors = new Types.ObjectId(staff.userId);
  // narrow to one branch of the tree ("none" = unassigned vendors, Super Admin only)
  const sub = req.query.subDistributorId;
  const dist = req.query.distributorId;
  if (sub === "none" && staff.role === "admin") filter.parentId = null;
  else if (typeof sub === "string" && Types.ObjectId.isValid(sub)) filter.parentId = new Types.ObjectId(sub);
  if (typeof dist === "string" && Types.ObjectId.isValid(dist)) {
    filter.ancestors = staff.role === "admin" ? new Types.ObjectId(dist) : { $all: [new Types.ObjectId(staff.userId), new Types.ObjectId(dist)] };
  }
  const vendors = await User.find({ role: "vendor", ...filter }).sort({ createdAt: -1 }).select(VENDOR_FIELDS).lean();
  // How many players (not deleted) each Vendor has.
  const counts = await User.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: { role: "user", deletedAt: null, vendorId: { $in: vendors.map((v) => v._id) } } },
    { $group: { _id: "$vendorId", n: { $sum: 1 } } },
  ]);
  const byVendor = new Map(counts.map((c) => [String(c._id), c.n]));
  // the names of the sub-distributors / distributors above them
  const aboveIds = [...new Set(vendors.flatMap((v) => (v.ancestors ?? []).map(String)))];
  const above = await User.find({ _id: { $in: aboveIds } }).select("username").lean();
  const nameOf = new Map(above.map((a) => [String(a._id), a.username]));
  res.json({
    vendors: vendors.map((v) => ({
      // a vendor's password: the Super Admin, or the sub-distributor it belongs to
      ...publicVendor(v, seesVendorPassword(staff, v)),
      subDistributorUsername: v.parentId ? nameOf.get(String(v.parentId)) ?? null : null,
      distributorUsername: v.ancestors?.length ? nameOf.get(String(v.ancestors[0])) ?? null : null,
      playerCount: byVendor.get(String(v._id)) ?? 0,
    })),
  });
}

/** Players (any status) still belonging to this Vendor — it can't be deleted / purged while it has any. */
async function playersOf(vendorId: Types.ObjectId): Promise<number> {
  return User.countDocuments({ role: "user", vendorId });
}

const hasPlayersError = (res: Response, n: number) =>
  res.status(409).json({
    error: `This vendor still has ${n} player${n === 1 ? "" : "s"}. Move them to another vendor first.`,
    code: "VENDOR_HAS_PLAYERS",
  });

/** POST /api/admin/vendors { fullName, username, email?, phone?, password, confirmPassword, permissions[] } */
export async function createVendor(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const { fullName, username, email, phone, password, confirmPassword, permissions, subDistributorId } = req.body ?? {};

  // Its place in the tree: always under a sub-distributor. The Super Admin must choose one; a
  // sub-distributor's new vendor goes under itself.
  const parentDoc =
    staff.role === "sub_distributor"
      ? await User.findById(staff.userId).select("ancestors permissions").lean()
      : typeof subDistributorId === "string" && Types.ObjectId.isValid(subDistributorId)
        ? await User.findOne({ _id: subDistributorId, role: "sub_distributor", deletedAt: null }).select("ancestors permissions").lean()
        : null;
  if (!parentDoc) return void res.status(400).json({ error: "Choose the sub-distributor this vendor belongs to" });

  // The dashboard features this Vendor may use — only known keys (config/vendorPermissions.ts); a
  // sub-distributor can give anything a vendor may hold except the Super-Admin-only ones.
  const perms = permissionsFor(permissions, "vendor", staff.role === "admin");
  if (!perms) return void res.status(400).json({ error: "Unknown permission" });

  const name = checkFullName(fullName);
  if (!name.ok) return void res.status(400).json({ error: name.error });

  const uname = typeof username === "string" ? username.trim() : "";
  if (!USERNAME_PATTERN.test(uname)) {
    return void res
      .status(400)
      .json({ error: "Username must be 3–32 characters: letters, numbers, dot, dash or underscore" });
  }

  const mail = checkEmail(email);
  if (!mail.ok) return void res.status(400).json({ error: mail.error });
  const tel = checkPhone(phone);
  if (!tel.ok) return void res.status(400).json({ error: tel.error });

  if (typeof password !== "string" || password.length < PASSWORD_MIN_LENGTH) {
    return void res.status(400).json({ error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters` });
  }
  if (password.length > 128) return void res.status(400).json({ error: "Password is too long" });
  if (password !== confirmPassword) return void res.status(400).json({ error: "Passwords don't match" });

  // unique across every account in any letter case, and never a purged account's (utils/usernames.ts)
  if (await isUsernameTaken(uname)) {
    return void res.status(409).json({ error: USERNAME_TAKEN });
  }
  if (mail.value && (await User.exists({ email: mail.value }))) {
    return void res.status(409).json({ error: "That email is already used by another account" });
  }
  if (tel.value && (await User.exists({ phone: tel.value }))) {
    return void res.status(409).json({ error: "That phone number is already used by another account" });
  }

  const vendor = await User.create({
    username: uname,
    fullName: name.value,
    email: mail.value,
    phone: tel.value,
    passwordHash: await bcrypt.hash(password, 10),
    // so the admin can see it in the table (same "view password" vault as players)
    passwordEncrypted: encryptPassword(password),
    role: "vendor",
    permissions: perms,
    parentId: parentDoc._id,
    ancestors: [...(parentDoc.ancestors ?? []), parentDoc._id],
    balance: 0,
  });
  // new Vendors start in Game Hold mode with the default segments (Game Hold page → Default)
  await startDefaultHold(vendor._id as Types.ObjectId).catch((err) => console.error("default game hold failed", err));

  res.status(201).json({ vendor: publicVendor(vendor.toObject()) });
}

/** PATCH /api/admin/vendors/:id { fullName, email?, phone? } — Edit profile. */
export async function updateVendor(req: Request, res: Response): Promise<void> {
  const vendor = await findVendor(req.params.id, req.staff);
  if (!vendor || vendor.deletedAt) return void notFound(res);
  const { fullName, email, phone } = req.body ?? {};

  const name = checkFullName(fullName);
  if (!name.ok) return void res.status(400).json({ error: name.error });
  const mail = checkEmail(email);
  if (!mail.ok) return void res.status(400).json({ error: mail.error });
  const tel = checkPhone(phone);
  if (!tel.ok) return void res.status(400).json({ error: tel.error });

  if (mail.value && (await User.exists({ email: mail.value, _id: { $ne: vendor._id } }))) {
    return void res.status(409).json({ error: "That email is already used by another account" });
  }
  if (tel.value && (await User.exists({ phone: tel.value, _id: { $ne: vendor._id } }))) {
    return void res.status(409).json({ error: "That phone number is already used by another account" });
  }

  vendor.fullName = name.value;
  vendor.email = mail.value;
  vendor.phone = tel.value;
  await vendor.save();
  res.json({ vendor: publicVendor(vendor.toObject(), seesVendorPassword(req.staff!, vendor)) });
}

/** PATCH /api/admin/vendors/:id/permissions { permissions[] } — Edit access. */
export async function updateVendorPermissions(req: Request, res: Response): Promise<void> {
  const vendor = await findVendor(req.params.id, req.staff);
  if (!vendor || vendor.deletedAt) return void notFound(res);
  if (!Array.isArray(req.body?.permissions)) return void res.status(400).json({ error: "permissions must be a list" });
  // a sub-distributor can't give or take away the Super-Admin-only ones: the vendor keeps those it has
  const perms = permissionsFor(req.body.permissions, "vendor", req.staff!.role === "admin", vendor.permissions ?? []);
  if (!perms) return void res.status(400).json({ error: "Unknown permission" });
  vendor.permissions = perms;
  await vendor.save();
  res.json({ vendor: publicVendor(vendor.toObject(), seesVendorPassword(req.staff!, vendor)) });
}

/** POST /api/admin/vendors/:id/reset-password — a new random password, returned once. */
export async function resetVendorPassword(req: Request, res: Response): Promise<void> {
  const vendor = await findVendor(req.params.id, req.staff);
  if (!vendor || vendor.deletedAt) return void notFound(res);
  const password = generatePassword();
  vendor.passwordHash = await bcrypt.hash(password, 10);
  vendor.passwordEncrypted = encryptPassword(password);
  await vendor.save();
  res.json({ credentials: { username: vendor.username, password }, vendor: publicVendor(vendor.toObject(), seesVendorPassword(req.staff!, vendor)) });
}

/** PATCH /api/admin/vendors/:id/disable { disabled: boolean } — switches the vendor's dashboard login
 * off / on (the Super Admin, or its sub-distributor with accounts.disable). */
export async function setVendorDisabled(req: Request, res: Response): Promise<void> {
  if (typeof req.body?.disabled !== "boolean") return void res.status(400).json({ error: "disabled must be true or false" });
  const vendor = await findVendor(req.params.id, req.staff);
  if (!vendor || vendor.deletedAt) return void notFound(res);
  vendor.disabled = req.body.disabled;
  await vendor.save();
  res.json({ vendor: publicVendor(vendor.toObject(), seesVendorPassword(req.staff!, vendor)) });
}

/** PATCH /api/admin/vendors/:id/delete — soft delete: can't log in, moves to the "Deleted" tab. */
export async function deleteVendor(req: Request, res: Response): Promise<void> {
  const vendor = await findVendor(req.params.id, req.staff);
  if (!vendor) return void notFound(res);
  const players = await playersOf(vendor._id);
  if (players > 0) return void hasPlayersError(res, players);
  if (!vendor.deletedAt) {
    vendor.deletedAt = new Date();
    await vendor.save();
  }
  res.json({ vendor: publicVendor(vendor.toObject(), seesVendorPassword(req.staff!, vendor)) });
}

/** DELETE /api/admin/vendors/:id/purge — removes an already-deleted Vendor from the database for good. */
export async function purgeVendor(req: Request, res: Response): Promise<void> {
  const vendor = await findVendor(req.params.id);
  if (!vendor) return void notFound(res);
  if (!vendor.deletedAt) return void res.status(400).json({ error: "Delete the vendor first, then purge it" });
  const players = await playersOf(vendor._id);
  if (players > 0) return void hasPlayersError(res, players);
  await User.deleteOne({ _id: vendor._id, role: "vendor" });
  await retireUsername(vendor.username);
  res.status(204).send();
}

// ---------------- Vendor balance (services/vendorBalance.ts) ----------------

const roundCents = (n: number) => Math.round(n * 100) / 100;

/** POST /api/admin/vendors/:id/balance { action: "add" | "remove", amount } — the admin gives a
 * Vendor balance to hand out to its players, or takes unused balance back (never below 0). */
export async function adjustVendorBalance(req: Request, res: Response): Promise<void> {
  const { action } = req.body ?? {};
  const amount = Number(req.body?.amount);
  if (action !== "add" && action !== "remove") return void res.status(400).json({ error: 'action must be "add" or "remove"' });
  if (!Number.isFinite(amount) || amount <= 0 || Math.abs(roundCents(amount) - amount) > 1e-9) {
    return void res.status(400).json({ error: "Amount must be above 0 with at most 2 decimal places" });
  }
  const vendor = await findVendor(req.params.id);
  if (!vendor || vendor.deletedAt) return void notFound(res);
  // the chain: balance reaches a vendor only from its own sub-distributor (staffBalanceController).
  // The admin can still take back balance it gave a vendor directly before the chain existed.
  if (action === "add") {
    return void res.status(400).json({ error: "Balance goes down the chain: give it to the distributor, who gives it on to the sub-distributor, who gives it to this vendor." });
  }

  const delta = action === "add" ? amount : -amount;
  const moved = await moveVendorBalance(vendor._id, delta);
  if (!moved) {
    return void res
      .status(400)
      .json({ error: `Can't take back more than the vendor has ($${(vendor.vendorBalance ?? 0).toFixed(2)})` });
  }
  const admin = await User.findById(req.userId).select("username").lean();
  try {
    await recordVendorBalance({
      vendorId: vendor._id,
      type: action === "add" ? "admin_add" : "admin_remove",
      delta,
      previousBalance: moved.previousBalance,
      newBalance: moved.newBalance,
      vendorUsername: vendor.username,
      createdBy: req.userId!,
      createdByUsername: admin?.username ?? null,
    });
  } catch (err) {
    // A balance change must never go unrecorded — undo it if the record couldn't be saved.
    await moveVendorBalance(vendor._id, -delta);
    throw err;
  }
  res.json({ vendorBalance: moved.newBalance });
}

/** GET /api/admin/vendors/:id/balance — a Vendor's balance and its history (admin). */
export async function getVendorBalance(req: Request, res: Response): Promise<void> {
  const vendor = await findVendor(req.params.id);
  if (!vendor) return void notFound(res);
  res.json({ vendorBalance: vendor.vendorBalance ?? 0, history: await balanceHistoryOf(vendor._id) });
}

/** GET /api/admin/my-vendor-balance — the caller's own balance and history (a vendor, distributor
 * or sub-distributor — the admin has none). */
export async function getMyVendorBalance(req: Request, res: Response): Promise<void> {
  if (!req.staff || req.staff.role === "admin") return void res.status(403).json({ error: "The admin has no balance of its own" });
  const me = await User.findById(req.staff.userId).select("vendorBalance").lean();
  res.json({ vendorBalance: me?.vendorBalance ?? 0, history: await balanceHistoryOf(req.staff.userId) });
}

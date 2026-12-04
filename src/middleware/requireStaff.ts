import { Request, Response, NextFunction } from "express";
import { Types } from "mongoose";
import { User } from "../models/User";
import type { VendorPermission } from "../config/vendorPermissions";

/**
 * The dashboard API is used by the admin (the Super Admin — everything, every player) and by the
 * staff tree under it: distributor → sub-distributor → vendor. Each sees only what is below it and
 * only the features it was given. Runs after requireAuth.
 */
export type StaffRole = "admin" | "distributor" | "sub_distributor" | "vendor";
export const STAFF_ROLES: StaffRole[] = ["admin", "distributor", "sub_distributor", "vendor"];

/** Distributors and sub-distributors: they watch the vendors (and players) under them. */
export type PartnerRole = "distributor" | "sub_distributor";
export const isPartnerRole = (role: unknown): role is PartnerRole => role === "distributor" || role === "sub_distributor";
export const isStaffRole = (role: unknown): role is StaffRole => STAFF_ROLES.includes(role as StaffRole);

export interface Staff {
  userId: string;
  username: string;
  role: StaffRole;
  permissions: string[];
  /** Distributors / sub-distributors: every vendor under them (deleted ones too, so history still
   * counts). Undefined for the admin and vendors. */
  vendorIds?: Types.ObjectId[];
}

/** Every vendor under a distributor / sub-distributor (any status). */
export async function vendorIdsUnder(staffId: string | Types.ObjectId): Promise<Types.ObjectId[]> {
  const vendors = await User.find({ role: "vendor", ancestors: new Types.ObjectId(String(staffId)) }).select("_id").lean();
  return vendors.map((v) => v._id);
}

declare module "express-serve-static-core" {
  interface Request {
    staff?: Staff;
  }
}

/**
 * Lets in the admin, or a distributor / sub-distributor / vendor that isn't disabled / deleted —
 * and none of the accounts above it is either (a disabled distributor locks out its whole branch).
 * Sets req.staff.
 */
export async function requireStaff(req: Request, res: Response, next: NextFunction): Promise<void> {
  const user = await User.findById(req.userId).select("username role permissions disabled deletedAt ancestors").lean();
  if (!user || user.disabled || user.deletedAt || !isStaffRole(user.role)) {
    res.status(403).json({ error: "Dashboard access required" });
    return;
  }
  if (user.role !== "admin" && user.ancestors?.length) {
    const blockedAbove = await User.exists({ _id: { $in: user.ancestors }, $or: [{ disabled: true }, { deletedAt: { $ne: null } }] });
    if (blockedAbove) {
      res.status(403).json({ error: "Your account is switched off by the account above you" });
      return;
    }
  }
  req.staff = {
    userId: String(user._id),
    username: user.username,
    role: user.role,
    permissions: user.role === "admin" ? [] : user.permissions ?? [],
    ...(isPartnerRole(user.role) ? { vendorIds: await vendorIdsUnder(user._id) } : {}),
  };
  next();
}

/** True for the admin; for a Vendor, only when it was given one of these permissions. */
export function canAccess(staff: Staff | undefined, ...permissions: VendorPermission[]): boolean {
  if (!staff) return false;
  if (staff.role === "admin") return true;
  return permissions.some((p) => staff.permissions.includes(p));
}

/** The admin, or a Vendor holding (any of) these permissions. */
export function requireAccess(...permissions: VendorPermission[]) {
  return function (req: Request, res: Response, next: NextFunction): void {
    if (canAccess(req.staff, ...permissions)) return next();
    res.status(403).json({ error: "You don't have access to this" });
  };
}

/** Admin only (e.g. managing Vendors). */
export function requireAdminStaff(req: Request, res: Response, next: NextFunction): void {
  if (req.staff?.role === "admin") return next();
  res.status(403).json({ error: "Admin access required" });
}

/**
 * Managing players (edit, reset password, disable, delete, purge, add / remove money) is the
 * player's Vendor's job only — a Vendor holding (any of) these permissions. The admin (Super Admin)
 * only views players and reports, and gets a 403 here.
 */
export function requireVendorAccess(...permissions: VendorPermission[]) {
  return function (req: Request, res: Response, next: NextFunction): void {
    if (req.staff?.role !== "vendor") {
      res.status(403).json({ error: "Players are managed by their vendor. The Super Admin can view them and their reports." });
      return;
    }
    if (canAccess(req.staff, ...permissions)) return next();
    res.status(403).json({ error: "You don't have access to this" });
  };
}

// ---------------- data scope: a Vendor only ever reaches its own players ----------------

/** Mongo filter for the players this staff member may see. The admin: every player (role "user");
 * a vendor: its own players; a distributor / sub-distributor: the players of every vendor under it. */
export function playerScope(staff: Staff): Record<string, unknown> {
  if (staff.role === "admin") return { role: "user" };
  if (staff.role === "vendor") return { role: "user", vendorId: new Types.ObjectId(staff.userId) };
  return { role: "user", vendorId: { $in: staff.vendorIds ?? [] } };
}

/** Ids of the staff member's players (deleted ones too, so their history still counts) — null for
 * the admin, meaning "no restriction". For filtering spins, balance records, forced outcomes… */
export async function scopedPlayerIds(staff: Staff): Promise<Types.ObjectId[] | null> {
  if (staff.role === "admin") return null;
  const players = await User.find(playerScope(staff)).select("_id").lean();
  return players.map((p) => p._id);
}

/** True when this vendor is within the staff member's view (the admin: any vendor). */
export function vendorInScope(staff: Staff, vendorId: unknown): boolean {
  if (staff.role === "admin") return true;
  if (staff.role === "vendor") return String(vendorId) === staff.userId;
  return (staff.vendorIds ?? []).some((id) => String(id) === String(vendorId));
}

/** A `userId` condition limiting records to the staff member's players ({} for the admin). */
export async function userIdScope(staff: Staff): Promise<Record<string, unknown>> {
  const ids = await scopedPlayerIds(staff);
  return ids === null ? {} : { userId: { $in: ids } };
}

/**
 * The "Vendor" filter (Live Feed, Players): a condition on players.
 *  - a vendor's id → that vendor's players;
 *  - "dist:<id>" / "sub:<id>" → the players of every vendor under that distributor / sub-distributor;
 *  - "none" → players without a vendor (Super Admin only).
 * Null = no filter; always null for a vendor (it only ever sees its own players anyway). Anything
 * outside the caller's view matches nobody.
 */
export async function vendorFilter(staff: Staff, raw: unknown): Promise<Record<string, unknown> | null> {
  if (staff.role === "vendor" || typeof raw !== "string" || !raw) return null;
  const nobody = { _id: null };
  if (raw === "none") return staff.role === "admin" ? { vendorId: null } : nobody;
  const branch = /^(dist|sub):([0-9a-f]{24})$/i.exec(raw);
  if (branch) {
    const id = new Types.ObjectId(branch[2]);
    const role = branch[1] === "dist" ? "distributor" : "sub_distributor";
    // the branch must be the caller's own, or under it
    const inView =
      staff.role === "admin" || String(id) === staff.userId || (await User.exists({ _id: id, role, ancestors: new Types.ObjectId(staff.userId) }));
    if (!inView || !(await User.exists({ _id: id, role }))) return nobody;
    return { vendorId: { $in: await vendorIdsUnder(id) } };
  }
  if (!Types.ObjectId.isValid(raw) || !vendorInScope(staff, raw)) return nobody;
  return { vendorId: new Types.ObjectId(raw) };
}

/** Ids of the players matching vendorFilter's condition (deleted ones too, so history still counts). */
export async function vendorFilterIds(condition: Record<string, unknown>): Promise<Types.ObjectId[]> {
  const players = await User.find({ role: "user", ...condition }).select("_id").lean();
  return players.map((p) => p._id);
}

/** True when this player id is within the staff member's scope. */
export async function playerInScope(staff: Staff, id: unknown): Promise<boolean> {
  if (typeof id !== "string" || !Types.ObjectId.isValid(id)) return false;
  return Boolean(await User.exists({ _id: id, ...playerScope(staff) }));
}

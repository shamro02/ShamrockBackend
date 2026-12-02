import { Request, Response, NextFunction } from "express";
import { Types } from "mongoose";
import { User } from "../models/User";
import type { VendorPermission } from "../config/vendorPermissions";

/**
 * The dashboard API is used by the admin (the Super Admin — everything, every player) and by
 * Vendors (their own dashboard — only the features the admin ticked for them, and only their own
 * players). Runs after requireAuth.
 */
export interface Staff {
  userId: string;
  username: string;
  role: "admin" | "vendor";
  permissions: string[];
}

declare module "express-serve-static-core" {
  interface Request {
    staff?: Staff;
  }
}

/** Lets in an admin, or a Vendor that isn't disabled / deleted. Sets req.staff. */
export async function requireStaff(req: Request, res: Response, next: NextFunction): Promise<void> {
  const user = await User.findById(req.userId).select("username role permissions disabled deletedAt").lean();
  if (!user || user.disabled || user.deletedAt || (user.role !== "admin" && user.role !== "vendor")) {
    res.status(403).json({ error: "Dashboard access required" });
    return;
  }
  req.staff = {
    userId: String(user._id),
    username: user.username,
    role: user.role,
    permissions: user.role === "vendor" ? user.permissions ?? [] : [],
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
 * a Vendor: its own players. */
export function playerScope(staff: Staff): Record<string, unknown> {
  return staff.role === "admin" ? { role: "user" } : { role: "user", vendorId: new Types.ObjectId(staff.userId) };
}

/** Ids of the Vendor's players (deleted ones too, so their history still counts) — null for the
 * admin, meaning "no restriction". For filtering spins, balance records, forced outcomes… */
export async function scopedPlayerIds(staff: Staff): Promise<Types.ObjectId[] | null> {
  if (staff.role === "admin") return null;
  const players = await User.find({ role: "user", vendorId: new Types.ObjectId(staff.userId) }).select("_id").lean();
  return players.map((p) => p._id);
}

/** A `userId` condition limiting records to the staff member's players ({} for the admin). */
export async function userIdScope(staff: Staff): Promise<Record<string, unknown>> {
  const ids = await scopedPlayerIds(staff);
  return ids === null ? {} : { userId: { $in: ids } };
}

/**
 * The Super Admin's "Vendor" filter (Live Feed): a condition on players — a Vendor's id → that
 * Vendor's players, "none" → players without a Vendor. Null = no filter; always null for a Vendor
 * (it only ever sees its own players anyway).
 */
export function vendorFilter(staff: Staff, raw: unknown): Record<string, unknown> | null {
  if (staff.role !== "admin" || typeof raw !== "string" || !raw) return null;
  if (raw === "none") return { vendorId: null };
  if (!Types.ObjectId.isValid(raw)) return { _id: null }; // an unknown id matches nobody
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

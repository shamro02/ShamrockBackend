import mongoose, { Types } from "mongoose";
import { User } from "../models/User";
import { encryptPassword } from "../utils/passwordVault";
import { emitStaffAccountEvent } from "../realtime/eventBus";
import { PARTNER_ON_BY_DEFAULT_KEYS } from "../config/vendorPermissions";

/**
 * Staff passwords the account directly above can view (the Super Admin, or a distributor /
 * sub-distributor with View passwords — controllers/admin/partnersController.ts canManage,
 * vendorsController.ts seesVendorPassword).
 */

const STAFF_BELOW_ADMIN = ["distributor", "sub_distributor", "vendor"] as const;
type StaffBelowAdmin = (typeof STAFF_BELOW_ADMIN)[number];

/** Tells the Super Admin and the account directly above that this account's password changed. */
export function announceStaffPassword(account: { _id: unknown; role: string; parentId?: Types.ObjectId | null }): void {
  if (!(STAFF_BELOW_ADMIN as readonly string[]).includes(account.role)) return;
  emitStaffAccountEvent({
    accountId: String(account._id),
    parentId: account.parentId ? String(account.parentId) : null,
    role: account.role as StaffBelowAdmin,
    change: "password",
  });
}

/**
 * A distributor / sub-distributor / vendor just logged in with `password` (already checked): an
 * account from before passwords were stored has no viewable copy — it gets one now, so it shows in
 * the login details from then on. Accounts that have one are not touched.
 */
export async function savePasswordAtLogin(user: { _id: unknown; role: string; parentId?: Types.ObjectId | null }, password: string): Promise<void> {
  if (!(STAFF_BELOW_ADMIN as readonly string[]).includes(user.role)) return;
  const res = await User.updateOne(
    { _id: user._id, $or: [{ passwordEncrypted: null }, { passwordEncrypted: { $exists: false } }] },
    { $set: { passwordEncrypted: encryptPassword(password) } }
  );
  if (res.modifiedCount) announceStaffPassword(user);
}

/**
 * View passwords is ON by default for distributors / sub-distributors (PARTNER_ON_BY_DEFAULT_KEYS):
 * the ones that existed before get it too — ONCE (a marker in "migrations"), so the Super Admin can
 * switch it off for an account afterwards and it stays off.
 */
export async function migrateViewPasswordsDefault(): Promise<void> {
  const markers = mongoose.connection.collection<{ _id: string; at: Date }>("migrations");
  try {
    await markers.insertOne({ _id: "partner-view-passwords-default", at: new Date() });
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) return; // already done
    throw err;
  }
  const res = await User.updateMany(
    { role: { $in: ["distributor", "sub_distributor"] }, permissions: { $nin: PARTNER_ON_BY_DEFAULT_KEYS } },
    { $addToSet: { permissions: { $each: PARTNER_ON_BY_DEFAULT_KEYS } } }
  );
  console.log(`[view passwords] switched View passwords on for ${res.modifiedCount} distributors / sub-distributors`);
}

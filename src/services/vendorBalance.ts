import { Types } from "mongoose";
import { User } from "../models/User";
import { VendorBalanceEntry, type VendorBalanceEntryType } from "../models/VendorBalanceEntry";
import { emitStaffBalanceEvent } from "../realtime/eventBus";

/**
 * A Vendor's balance: the money the admin assigns a Vendor to hand out to its players. Giving a
 * player money (add money, or a new player's starting balance) takes it from here, and is refused
 * when the Vendor hasn't enough; taking money back from a player puts it back here. The admin adds
 * to it or takes unused balance back. Every move is recorded in VendorBalanceEntry.
 *
 * Stored in User.vendorBalance (a Vendor's own `balance` is left alone). Vendors created before
 * this existed have no field — they read as 0.
 */

const roundCents = (n: number) => Math.round(n * 100) / 100;

/** The accounts that hold a balance to give: the chain below the admin (admin → distributor →
 * sub-distributor → vendor). The admin has none — it gives without limit. */
export const BALANCE_ROLES = ["distributor", "sub_distributor", "vendor"];

/** Moves a Vendor's balance by `delta` as one atomic update (a removal only if there's enough), so
 * two changes at once can't overdraw it. Returns the balance before and after, or null when the
 * Vendor wasn't found or hasn't enough. */
export async function moveVendorBalance(
  vendorId: Types.ObjectId | string,
  delta: number
): Promise<{ previousBalance: number; newBalance: number; username: string } | null> {
  const filter: Record<string, unknown> = { _id: vendorId, role: { $in: BALANCE_ROLES } };
  if (delta < 0) filter.vendorBalance = { $gte: roundCents(-delta) };
  const vendor = await User.findOneAndUpdate(
    filter,
    [{ $set: { vendorBalance: { $round: [{ $add: [{ $ifNull: ["$vendorBalance", 0] }, delta] }, 2] } } }],
    { new: true }
  )
    .select("vendorBalance username parentId")
    .lean();
  if (!vendor) return null;
  const newBalance = vendor.vendorBalance ?? 0;
  // live: the account and the one above it see the new balance right away
  emitStaffBalanceEvent({ accountId: String(vendor._id), parentId: vendor.parentId ? String(vendor.parentId) : null, balance: newBalance });
  return { previousBalance: roundCents(newBalance - delta), newBalance, username: vendor.username };
}

/** A Vendor's balance right now (0 for a Vendor that's never had one). */
export async function vendorBalanceOf(vendorId: Types.ObjectId | string): Promise<number> {
  const vendor = await User.findOne({ _id: vendorId, role: { $in: BALANCE_ROLES } }).select("vendorBalance").lean();
  return vendor?.vendorBalance ?? 0;
}

/** Records a move made with moveVendorBalance. */
export async function recordVendorBalance(entry: {
  vendorId: Types.ObjectId | string;
  type: VendorBalanceEntryType;
  delta: number;
  previousBalance: number;
  newBalance: number;
  vendorUsername: string | null;
  createdBy: Types.ObjectId | string;
  createdByUsername: string | null;
  playerId?: Types.ObjectId | string | null;
  playerUsername?: string | null;
  childId?: Types.ObjectId | string | null;
  childUsername?: string | null;
}): Promise<{ _id: Types.ObjectId }> {
  const row = await VendorBalanceEntry.create({
    ...entry,
    playerId: entry.playerId ?? null,
    playerUsername: entry.playerUsername ?? null,
    childId: entry.childId ?? null,
    childUsername: entry.childUsername ?? null,
  });
  return { _id: row._id };
}

export const notEnoughVendorBalance = (balance: number) =>
  `Not enough balance — you have $${balance.toFixed(2)} to give. Ask the account above you to add more.`;

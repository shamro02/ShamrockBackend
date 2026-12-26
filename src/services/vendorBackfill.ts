import { Types } from "mongoose";
import { User } from "../models/User";
import { SpinHistory } from "../models/SpinHistory";
import { TigerStrikeSession } from "../models/TigerStrikeSession";

/**
 * One-time fill-in (safe to run on every start — it only touches records without a vendorId yet):
 * spins and Tiger Strike visits saved before the Vendor Pools existed get the Vendor their player is under
 * now, so each Vendor's pool history starts complete. Records of players without a Vendor get null.
 */
export async function backfillSpinVendors(): Promise<void> {
  const missing = { vendorId: { $exists: false } };
  const [spinsLeft, tigerStrikeLeft] = await Promise.all([SpinHistory.exists(missing), TigerStrikeSession.exists(missing)]);
  if (!spinsLeft && !tigerStrikeLeft) return;

  const players = await User.find({ role: "user", vendorId: { $ne: null } }).select("vendorId").lean();
  const byVendor = new Map<string, Types.ObjectId[]>();
  for (const p of players) {
    const key = String(p.vendorId);
    const list = byVendor.get(key) ?? [];
    list.push(p._id as Types.ObjectId);
    byVendor.set(key, list);
  }

  let spins = 0;
  let tigerStrike = 0;
  for (const [vendorId, userIds] of byVendor) {
    const filter = { userId: { $in: userIds }, ...missing };
    const set = { $set: { vendorId: new Types.ObjectId(vendorId) } };
    spins += (await SpinHistory.updateMany(filter, set)).modifiedCount;
    tigerStrike += (await TigerStrikeSession.updateMany(filter, set)).modifiedCount;
  }
  spins += (await SpinHistory.updateMany(missing, { $set: { vendorId: null } })).modifiedCount;
  tigerStrike += (await TigerStrikeSession.updateMany(missing, { $set: { vendorId: null } })).modifiedCount;
  console.log(`[vendor backfill] spins: ${spins}, Tiger Strike visits: ${tigerStrike}`);
}

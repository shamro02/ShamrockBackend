import { Types } from "mongoose";
import { User } from "../models/User";
import { SpinHistory } from "../models/SpinHistory";
import { FishSession } from "../models/FishSession";

/**
 * One-time fill-in (safe to run on every start — it only touches records without a vendorId yet):
 * spins and fish visits saved before the Vendor Pools existed get the Vendor their player is under
 * now, so each Vendor's pool history starts complete. Records of players without a Vendor get null.
 */
export async function backfillSpinVendors(): Promise<void> {
  const missing = { vendorId: { $exists: false } };
  const [spinsLeft, fishLeft] = await Promise.all([SpinHistory.exists(missing), FishSession.exists(missing)]);
  if (!spinsLeft && !fishLeft) return;

  const players = await User.find({ role: "user", vendorId: { $ne: null } }).select("vendorId").lean();
  const byVendor = new Map<string, Types.ObjectId[]>();
  for (const p of players) {
    const key = String(p.vendorId);
    const list = byVendor.get(key) ?? [];
    list.push(p._id as Types.ObjectId);
    byVendor.set(key, list);
  }

  let spins = 0;
  let fish = 0;
  for (const [vendorId, userIds] of byVendor) {
    const filter = { userId: { $in: userIds }, ...missing };
    const set = { $set: { vendorId: new Types.ObjectId(vendorId) } };
    spins += (await SpinHistory.updateMany(filter, set)).modifiedCount;
    fish += (await FishSession.updateMany(filter, set)).modifiedCount;
  }
  spins += (await SpinHistory.updateMany(missing, { $set: { vendorId: null } })).modifiedCount;
  fish += (await FishSession.updateMany(missing, { $set: { vendorId: null } })).modifiedCount;
  console.log(`[vendor backfill] spins: ${spins}, fish visits: ${fish}`);
}

/**
 * Puts every player (role "user") under one Vendor.
 *
 *   npx ts-node scripts/assignPlayersToVendor.ts <vendorUsername>            — DRY RUN, changes nothing
 *   npx ts-node scripts/assignPlayersToVendor.ts <vendorUsername> --confirm  — does it
 *
 * Uses MONGODB_URI from .env. Admin and Vendor accounts are not touched. Players that already
 * belong to another Vendor are moved too (the script lists them first).
 *
 * Vendor Pools history: the past spins / Tiger Strike visits of players who had NO Vendor (counted under
 * "No vendor") move to this Vendor too. Past play of players who were under another Vendor stays in
 * that Vendor's pool — that's where it was played; only their future play counts here.
 */
import "dotenv/config";
import mongoose from "mongoose";
import { User } from "../src/models/User";
import { SpinHistory } from "../src/models/SpinHistory";
import { TigerStrikeSession } from "../src/models/TigerStrikeSession";

async function main() {
  const args = process.argv.slice(2);
  const confirm = args.includes("--confirm");
  const vendorName = args.find((a) => !a.startsWith("--"));
  if (!vendorName) throw new Error("Usage: npx ts-node scripts/assignPlayersToVendor.ts <vendorUsername> [--confirm]");
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set");

  await mongoose.connect(process.env.MONGODB_URI);
  console.log(`Database: ${mongoose.connection.host}/${mongoose.connection.name}`);

  // Case-insensitive: "vendorT" finds "VendorT".
  const escaped = vendorName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const vendor = await User.findOne({ role: "vendor", username: new RegExp(`^${escaped}$`, "i"), deletedAt: null })
    .select("username fullName")
    .lean();
  if (!vendor) {
    const all = await User.find({ role: "vendor", deletedAt: null }).select("username").lean();
    throw new Error(
      `No active vendor with the username "${vendorName}". Active vendors: ${all.map((v) => v.username).join(", ") || "(none)"}`
    );
  }

  const players = await User.find({ role: "user" }).select("username vendorId deletedAt").lean();
  const toMove = players.filter((p) => String(p.vendorId) !== String(vendor._id));
  const fromOther = toMove.filter((p) => p.vendorId);

  console.log(`Vendor: ${vendor.username} (${vendor.fullName ?? "-"})`);
  console.log(`Players: ${players.length} — ${toMove.length} to put under this vendor, ${players.length - toMove.length} already there`);
  if (fromOther.length) console.log(`  of which ${fromOther.length} currently belong to another vendor: ${fromOther.map((p) => p.username).join(", ")}`);
  console.log(`  ${toMove.map((p) => p.username + (p.deletedAt ? " (deleted)" : "")).join(", ") || "(none)"}`);

  // History of the players who had no Vendor ("No vendor" in Vendor Pools) moves with them.
  const noVendorIds = toMove.filter((p) => !p.vendorId).map((p) => p._id);
  const historyFilter = { userId: { $in: noVendorIds }, $or: [{ vendorId: null }, { vendorId: { $exists: false } }] };
  const [spinCount, tigerStrikeCount] = await Promise.all([
    SpinHistory.countDocuments(historyFilter),
    TigerStrikeSession.countDocuments(historyFilter),
  ]);
  console.log(`History of the ${noVendorIds.length} player(s) with no vendor: ${spinCount} spin(s), ${tigerStrikeCount} Tiger Strike visit(s) go to this vendor's pool`);

  if (!confirm) {
    console.log('\nDRY RUN — nothing changed. Add "--confirm" to do it.');
  } else if (toMove.length) {
    const result = await User.updateMany({ _id: { $in: toMove.map((p) => p._id) }, role: "user" }, { $set: { vendorId: vendor._id } });
    const spins = await SpinHistory.updateMany(historyFilter, { $set: { vendorId: vendor._id } });
    const tigerStrike = await TigerStrikeSession.updateMany(historyFilter, { $set: { vendorId: vendor._id } });
    console.log(`\nDone — ${result.modifiedCount} player(s) now belong to ${vendor.username}.`);
    console.log(`Moved to its pool: ${spins.modifiedCount} spin(s), ${tigerStrike.modifiedCount} Tiger Strike visit(s).`);
  } else {
    console.log("\nNothing to do.");
  }
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error("FAILED:", err instanceof Error ? err.message : err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});

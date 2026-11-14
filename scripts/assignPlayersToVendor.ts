/**
 * Puts every player (role "user") under one Vendor.
 *
 *   npx ts-node scripts/assignPlayersToVendor.ts <vendorUsername>            — DRY RUN, changes nothing
 *   npx ts-node scripts/assignPlayersToVendor.ts <vendorUsername> --confirm  — does it
 *
 * Uses MONGODB_URI from .env. Admin and Vendor accounts are not touched. Players that already
 * belong to another Vendor are moved too (the script lists them first).
 */
import "dotenv/config";
import mongoose from "mongoose";
import { User } from "../src/models/User";

async function main() {
  const args = process.argv.slice(2);
  const confirm = args.includes("--confirm");
  const vendorName = args.find((a) => !a.startsWith("--"));
  if (!vendorName) throw new Error("Usage: npx ts-node scripts/assignPlayersToVendor.ts <vendorUsername> [--confirm]");
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set");

  await mongoose.connect(process.env.MONGODB_URI);
  console.log(`Database: ${mongoose.connection.host}/${mongoose.connection.name}`);

  const vendor = await User.findOne({ role: "vendor", username: vendorName, deletedAt: null }).select("username fullName").lean();
  if (!vendor) throw new Error(`No active vendor with the username "${vendorName}"`);

  const players = await User.find({ role: "user" }).select("username vendorId deletedAt").lean();
  const toMove = players.filter((p) => String(p.vendorId) !== String(vendor._id));
  const fromOther = toMove.filter((p) => p.vendorId);

  console.log(`Vendor: ${vendor.username} (${vendor.fullName ?? "-"})`);
  console.log(`Players: ${players.length} — ${toMove.length} to put under this vendor, ${players.length - toMove.length} already there`);
  if (fromOther.length) console.log(`  of which ${fromOther.length} currently belong to another vendor: ${fromOther.map((p) => p.username).join(", ")}`);
  console.log(`  ${toMove.map((p) => p.username + (p.deletedAt ? " (deleted)" : "")).join(", ") || "(none)"}`);

  if (!confirm) {
    console.log('\nDRY RUN — nothing changed. Add "--confirm" to do it.');
  } else if (toMove.length) {
    const result = await User.updateMany({ _id: { $in: toMove.map((p) => p._id) }, role: "user" }, { $set: { vendorId: vendor._id } });
    console.log(`\nDone — ${result.modifiedCount} player(s) now belong to ${vendor.username}.`);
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

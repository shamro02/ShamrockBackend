/**
 * Gives every existing Vendor the new "announcements.manage" permission (new Vendors get it by
 * default — config/vendorPermissions.ts). Vendors that already have it are left alone.
 *
 *   npx ts-node scripts/grantAnnouncementsPermission.ts            — DRY RUN, changes nothing
 *   npx ts-node scripts/grantAnnouncementsPermission.ts --confirm  — does it
 *
 * Uses MONGODB_URI from .env (run it on the live server for the live database). Only the Vendors'
 * permission lists change; nothing else.
 */
import "dotenv/config";
import mongoose from "mongoose";
import { User } from "../src/models/User";

const KEY = "announcements.manage";

async function main() {
  const confirm = process.argv.includes("--confirm");
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set");
  await mongoose.connect(process.env.MONGODB_URI);
  console.log(`Database: ${mongoose.connection.host}/${mongoose.connection.name}`);

  const vendors = await User.find({ role: "vendor", permissions: { $ne: KEY } }).select("username").lean();
  console.log(`Vendors without "${KEY}": ${vendors.length}${vendors.length ? " — " + vendors.map((v) => v.username).join(", ") : ""}`);
  if (!vendors.length) return;
  if (!confirm) {
    console.log("DRY RUN — nothing changed. Add --confirm to grant it.");
    return;
  }
  const r = await User.updateMany({ role: "vendor", permissions: { $ne: KEY } }, { $addToSet: { permissions: KEY } });
  console.log(`Granted to ${r.modifiedCount} vendor(s).`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());

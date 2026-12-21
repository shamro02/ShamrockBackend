/**
 * Brings existing distributors / sub-distributors / vendors in line with the per-role permission
 * lists (config/vendorPermissions.ts):
 *  - removes what the account's role may never hold — e.g. a sub-distributor's "Create players",
 *    money or announcements (those are the vendor's work);
 *  - with --strip-admin-grants, also removes the Super-Admin-only ones (view passwords, Earnings)
 *    from every distributor / sub-distributor / vendor, so the admin can give them again by hand.
 *    Site-wide settings are left alone (only the admin could ever give them).
 *
 *   npx ts-node scripts/cleanAccountPermissions.ts                                — DRY RUN
 *   npx ts-node scripts/cleanAccountPermissions.ts --confirm                      — does it
 *   npx ts-node scripts/cleanAccountPermissions.ts --strip-admin-grants [--confirm]
 *
 * Uses MONGODB_URI from .env (run it on the live server for the live database). Only permission
 * lists change; nothing else.
 */
import "dotenv/config";
import mongoose from "mongoose";
import { User } from "../src/models/User";
import { allowedKeysFor, type AccountRole } from "../src/config/vendorPermissions";

const STRIP = ["players.view_password", "accounts.view_password", "earnings.view"];

async function main() {
  const confirm = process.argv.includes("--confirm");
  const strip = process.argv.includes("--strip-admin-grants");
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set");
  await mongoose.connect(process.env.MONGODB_URI);
  console.log(`Database: ${mongoose.connection.host}/${mongoose.connection.name}`);

  const accounts = await User.find({ role: { $in: ["distributor", "sub_distributor", "vendor"] } })
    .select("username role permissions")
    .lean();
  let changed = 0;
  for (const a of accounts) {
    const allowed: string[] = allowedKeysFor(a.role as AccountRole);
    const before: string[] = a.permissions ?? [];
    const after = before.filter((k) => allowed.includes(k) && !(strip && STRIP.includes(k)));
    const removed = before.filter((k) => !after.includes(k));
    if (!removed.length) continue;
    changed++;
    console.log(`${a.role} ${a.username}: remove ${removed.join(", ")}`);
    if (confirm) await User.updateOne({ _id: a._id }, { $set: { permissions: after } });
  }
  console.log(`${changed} of ${accounts.length} account(s) ${confirm ? "updated" : "would change"}.`);
  if (!confirm && changed) console.log("DRY RUN — nothing changed. Add --confirm to do it.");
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());

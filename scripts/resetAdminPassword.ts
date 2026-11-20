/**
 * Resets the password of a Super Admin (role "admin") account to a new random password and prints
 * it ONCE. For when the admin password is forgotten — there's no "forgot password" email.
 *
 *   npx ts-node scripts/resetAdminPassword.ts <username or email>            — DRY RUN, changes nothing
 *   npx ts-node scripts/resetAdminPassword.ts <username or email> --confirm  — does it
 *
 * Uses MONGODB_URI from .env, so it resets the account in whichever database that .env points to
 * (run it on the live server to reset the live admin). Only admin accounts can be reset here.
 * The password is stored like every other password: a bcrypt hash for logging in, plus the
 * encrypted copy (passwordVault) — PASSWORD_ENCRYPTION_KEY in .env must be the one the server uses.
 */
import "dotenv/config";
import { randomInt } from "crypto";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { User } from "../src/models/User";
import { encryptPassword } from "../src/utils/passwordVault";

// no look-alike characters (0/O, 1/l/I) so it's easy to type
const CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
const SYMBOLS = "@#$%";

function generatePassword(length = 16): string {
  for (;;) {
    let out = "";
    for (let i = 0; i < length - 1; i++) out += CHARS[randomInt(0, CHARS.length)];
    // one symbol at a random spot
    const at = randomInt(0, length);
    out = out.slice(0, at) + SYMBOLS[randomInt(0, SYMBOLS.length)] + out.slice(at);
    if (/\d/.test(out) && /[a-z]/.test(out) && /[A-Z]/.test(out)) return out;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const confirm = args.includes("--confirm");
  const who = args.find((a) => !a.startsWith("--"))?.trim();
  if (!who) throw new Error("Usage: npx ts-node scripts/resetAdminPassword.ts <username or email> [--confirm]");
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set");

  await mongoose.connect(process.env.MONGODB_URI);
  console.log(`Database: ${mongoose.connection.host}/${mongoose.connection.name}`);

  const lower = who.toLowerCase();
  const user = await User.findOne({ $or: [{ username: who }, { email: lower }] });
  if (!user) throw new Error(`No account "${who}"`);
  if (user.role !== "admin") throw new Error(`"${user.username}" is a ${user.role}, not an admin — not changed`);
  console.log(`Account: ${user.username} (${user.email ?? "no email"}), role admin${user.disabled ? ", DISABLED" : ""}${user.deletedAt ? ", DELETED" : ""}`);

  if (!confirm) {
    console.log("DRY RUN — nothing changed. Add --confirm to reset the password.");
    return;
  }

  const password = generatePassword();
  user.passwordHash = await bcrypt.hash(password, 10);
  user.passwordEncrypted = encryptPassword(password);
  await user.save();

  // check it really works before showing it
  const fresh = await User.findById(user._id).select("passwordHash");
  if (!fresh || !(await bcrypt.compare(password, fresh.passwordHash))) throw new Error("Password check failed after saving");

  console.log("Password reset. New login (shown once — keep it somewhere safe):");
  console.log(`  username: ${user.username}`);
  console.log(`  password: ${password}`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());

/**
 * Clears all play / money history and sets every account's balance to 0 — a fresh start for the
 * numbers (wagered, payout, net, house profit, Live Feed, charts, Earnings, Vendor Report / Pools).
 *
 *   npx ts-node scripts/resetActivityData.ts            — DRY RUN: only counts, changes nothing
 *   npx ts-node scripts/resetActivityData.ts --confirm  — does it (no backup — can't be undone)
 *
 * Uses MONGODB_URI from .env (prints which database first).
 *
 * Deleted: spins, Tiger Strike visits, money added / removed history, jackpot payouts, player rewards,
 * forced outcomes, spin-report receipts, daily bonus claims. Reset: the jackpot pool's collected
 * amounts (its settings stay). Balance → 0: every account (players, vendors, admins).
 * Kept: every account (players, vendors, admins) and every setting (RTP tables, vendor RTP / games,
 * lobby, jackpot and Tiger Strike settings).
 */
import "dotenv/config";
import mongoose from "mongoose";
import { User } from "../src/models/User";
import { SpinHistory } from "../src/models/SpinHistory";
import { TigerStrikeSession } from "../src/models/TigerStrikeSession";
import { BalanceAdjustment } from "../src/models/BalanceAdjustment";
import { JackpotHit } from "../src/models/JackpotHit";
import { JackpotState } from "../src/models/JackpotState";
import { PlayerReward } from "../src/models/PlayerReward";
import { ForcedOutcome } from "../src/models/ForcedOutcome";
import { SpinLogReceipt } from "../src/models/SpinLogReceipt";
import { DailyBonusClaim } from "../src/models/DailyBonusClaim";

async function main() {
  const confirm = process.argv.includes("--confirm");
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set");
  await mongoose.connect(process.env.MONGODB_URI);
  console.log(`Database: ${mongoose.connection.host}/${mongoose.connection.name}`);

  const history = [
    ["Spins", SpinHistory],
    ["Tiger Strike visits", TigerStrikeSession],
    ["Money added / removed records", BalanceAdjustment],
    ["Jackpot hits / payouts", JackpotHit],
    ["Player rewards", PlayerReward],
    ["Forced outcomes", ForcedOutcome],
    ["Spin-report receipts", SpinLogReceipt],
    ["Daily bonus claims", DailyBonusClaim],
  ] as const;

  for (const [label, model] of history) {
    console.log(`  ${label.padEnd(32)} ${(await (model as typeof SpinHistory).countDocuments()).toLocaleString()} to delete`);
  }
  const accounts = await User.countDocuments();
  const withMoney = await User.countDocuments({ balance: { $ne: 0 } });
  const totalBalance = (await User.aggregate<{ t: number }>([{ $group: { _id: null, t: { $sum: "$balance" } } }]))[0]?.t ?? 0;
  console.log(`  Accounts kept: ${accounts} — ${withMoney} with a balance (total ${totalBalance.toFixed(2)}) → all set to 0`);
  const pool = await JackpotState.findOne().select("balances").lean();
  if (pool) console.log(`  Jackpot pool collected: ${JSON.stringify(pool.balances)} → all 0 (settings kept)`);

  if (!confirm) {
    console.log('\nDRY RUN — nothing changed. Add "--confirm" to do it.');
    await mongoose.disconnect();
    return;
  }

  for (const [label, model] of history) {
    const r = await (model as typeof SpinHistory).deleteMany({});
    console.log(`Deleted ${r.deletedCount.toLocaleString()} ${label.toLowerCase()}`);
  }
  const b = await User.updateMany({}, { $set: { balance: 0 } });
  console.log(`Balance set to 0 on ${b.modifiedCount} account(s)`);
  await JackpotState.updateMany({}, { $set: { "balances.jackpot": 0, "balances.major": 0, "balances.minor": 0, "balances.mini": 0, "seedIn.jackpot": 0, "seedIn.major": 0, "seedIn.minor": 0, "seedIn.mini": 0 } });
  console.log("Jackpot pool collected amounts set to 0");
  console.log("\nDone. Restart the backend so it drops anything it had cached (jackpot pool, open Tiger Strike visits).");
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error("FAILED:", err instanceof Error ? err.message : err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});

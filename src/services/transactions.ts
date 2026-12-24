import mongoose from "mongoose";
import { BalanceAdjustment } from "../models/BalanceAdjustment";
import { Transaction } from "../models/Transaction";
import { User } from "../models/User";
import { VendorBalanceEntry } from "../models/VendorBalanceEntry";

/** How far apart (ms) an old player record and its Vendor record can be and still be one transaction. */
const MATCH_WINDOW_MS = 10_000;

/**
 * Once, when the Transactions collection is still empty: every Add balance / Redeem made before it
 * existed, rebuilt from the player's record (BalanceAdjustment admin_add / admin_remove) and the
 * matching Vendor record (VendorBalanceEntry to_player / from_player — same player and amount,
 * closest in time). Runs in the background at startup; safe to run again (one row per adjustment).
 */
export async function backfillTransactions(): Promise<void> {
  if (await Transaction.exists({})) return;
  const adjustments = await BalanceAdjustment.find({ type: { $in: ["admin_add", "admin_remove"] } }).sort({ createdAt: 1 }).lean();
  if (adjustments.length === 0) return;

  const players = await User.find({ _id: { $in: [...new Set(adjustments.map((a) => String(a.userId)))] } })
    .select("vendorId")
    .lean();
  const vendorOf = new Map(players.map((p) => [String(p._id), p.vendorId ?? null]));
  const entries = await VendorBalanceEntry.find({ type: { $in: ["to_player", "from_player"] }, playerId: { $ne: null } }).lean();
  const used = new Set<string>();

  const rows = adjustments.map((a) => {
    const isAdd = a.type === "admin_add";
    const amount = Math.abs(a.delta);
    const t = a.createdAt.getTime();
    // the Vendor's record of the same move: same player, same amount, nearest in time
    let match: (typeof entries)[number] | null = null;
    for (const e of entries) {
      if (used.has(String(e._id)) || String(e.playerId) !== String(a.userId)) continue;
      if (e.type !== (isAdd ? "to_player" : "from_player") || Math.abs(Math.abs(e.delta) - amount) > 0.005) continue;
      const gap = Math.abs(e.createdAt.getTime() - t);
      if (gap <= MATCH_WINDOW_MS && (!match || gap < Math.abs(match.createdAt.getTime() - t))) match = e;
    }
    if (match) used.add(String(match._id));
    return {
      type: isAdd ? "add" : "redeem",
      amount,
      playerId: a.userId,
      vendorId: match?.vendorId ?? vendorOf.get(String(a.userId)) ?? null,
      playerBalanceBefore: a.previousBalance,
      playerBalanceAfter: a.newBalance,
      vendorBalanceBefore: match?.previousBalance ?? null,
      vendorBalanceAfter: match?.newBalance ?? null,
      createdBy: a.createdBy,
      playerUsername: a.username ?? match?.playerUsername ?? null,
      vendorUsername: match?.vendorUsername ?? null,
      createdByUsername: a.createdByUsername ?? null,
      adjustmentId: a._id,
      createdAt: a.createdAt,
    };
  });
  await Transaction.insertMany(rows, { ordered: false }).catch((err) => {
    // another instance got there first (duplicate adjustmentId): fine
    if (err?.code !== 11000 && !err?.writeErrors) throw err;
  });
  console.log(`[transactions] backfilled ${rows.length} transactions`);
}

/**
 * Starting balances given before they were in the Transactions Report: one "starting" row each, rebuilt
 * from the player's record (BalanceAdjustment starting_balance) and the vendor's record of the same
 * money (VendorBalanceEntry to_player — same player and amount, nearest in time). Runs in the
 * background at every startup and only adds what's missing (one row per adjustment), so it's cheap
 * once done and safe to run again.
 */
export async function backfillStartingBalances(): Promise<void> {
  const adjustments = await BalanceAdjustment.find({ type: "starting_balance" }).sort({ createdAt: 1 }).lean();
  if (adjustments.length === 0) return;
  const done = new Set(
    (await Transaction.find({ adjustmentId: { $in: adjustments.map((a) => a._id) } }).select("adjustmentId").lean()).map((t) => String(t.adjustmentId))
  );
  const missing = adjustments.filter((a) => !done.has(String(a._id)));
  if (missing.length === 0) return;

  const playerIds = [...new Set(missing.map((a) => String(a.userId)))];
  const players = await User.find({ _id: { $in: playerIds } }).select("vendorId").lean();
  const vendorOf = new Map(players.map((p) => [String(p._id), p.vendorId ?? null]));
  const entries = await VendorBalanceEntry.find({ type: "to_player", playerId: { $in: playerIds } }).sort({ createdAt: 1 }).lean();
  const used = new Set<string>();

  const rows = missing.map((a) => {
    const amount = Math.abs(a.delta);
    const t = a.createdAt.getTime();
    let match: (typeof entries)[number] | null = null;
    for (const e of entries) {
      if (used.has(String(e._id)) || String(e.playerId) !== String(a.userId)) continue;
      if (Math.abs(Math.abs(e.delta) - amount) > 0.005) continue;
      const gap = Math.abs(e.createdAt.getTime() - t);
      if (gap <= MATCH_WINDOW_MS && (!match || gap < Math.abs(match.createdAt.getTime() - t))) match = e;
    }
    if (match) used.add(String(match._id));
    return {
      type: "starting",
      amount,
      playerId: a.userId,
      vendorId: match?.vendorId ?? vendorOf.get(String(a.userId)) ?? null,
      playerBalanceBefore: a.previousBalance,
      playerBalanceAfter: a.newBalance,
      vendorBalanceBefore: match?.previousBalance ?? null,
      vendorBalanceAfter: match?.newBalance ?? null,
      createdBy: a.createdBy,
      playerUsername: a.username ?? match?.playerUsername ?? null,
      vendorUsername: match?.vendorUsername ?? null,
      createdByUsername: a.createdByUsername ?? null,
      adjustmentId: a._id,
      createdAt: a.createdAt,
    };
  });
  await Transaction.insertMany(rows, { ordered: false }).catch((err) => {
    // another instance got there first (duplicate adjustmentId): fine
    if (err?.code !== 11000 && !err?.writeErrors) throw err;
  });
  console.log(`[transactions] backfilled ${rows.length} starting balances`);
}

/** The "Balance Report" permission became "Transactions Report": accounts that had it keep it. */
export async function migrateTransactionsPermission(): Promise<void> {
  const res = await User.updateMany({ permissions: "balance_report.view" }, [
    {
      $set: {
        permissions: {
          $setUnion: [{ $filter: { input: "$permissions", cond: { $ne: ["$$this", "balance_report.view"] } } }, ["transactions.view"]],
        },
      },
    },
  ]);
  if (res.modifiedCount) console.log(`[transactions] moved ${res.modifiedCount} accounts to the Transactions Report permission`);
}

/**
 * Once: every vendor, distributor and sub-distributor that existed before the "Jackpot Record"
 * permission gets it (new accounts get it ticked by default). Only once — an admin who later takes it
 * away from someone isn't overruled on the next start. The marker lives in the "migrations"
 * collection.
 */
export async function migrateJackpotRecordsPermission(): Promise<void> {
  const markers = mongoose.connection.collection<{ _id: string; at: Date }>("migrations");
  try {
    await markers.insertOne({ _id: "jackpot-records-permission", at: new Date() });
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) return; // already done
    throw err;
  }
  const res = await User.updateMany(
    { role: { $in: ["vendor", "distributor", "sub_distributor"] }, permissions: { $ne: "jackpot_records.view" } },
    { $addToSet: { permissions: "jackpot_records.view" } }
  );
  console.log(`[jackpot records] gave the Jackpot Record permission to ${res.modifiedCount} accounts`);
}

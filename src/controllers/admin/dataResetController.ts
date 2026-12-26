import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { Types } from "mongoose";
import { User } from "../../models/User";
import { SpinHistory } from "../../models/SpinHistory";
import { BalanceAdjustment } from "../../models/BalanceAdjustment";
import { DailyBonusClaim } from "../../models/DailyBonusClaim";
import { TigerStrikeSession } from "../../models/TigerStrikeSession";
import { JackpotHit } from "../../models/JackpotHit";
import { JackpotState } from "../../models/JackpotState";
import { PlayerReward } from "../../models/PlayerReward";
import { ForcedOutcome } from "../../models/ForcedOutcome";
import { WithdrawalRequest } from "../../models/WithdrawalRequest";
import { VendorGameHold } from "../../models/VendorGameHold";
import { HoldCycleLog } from "../../models/HoldCycleLog";
import { VendorReward } from "../../models/VendorReward";
import { PlayerRecovery } from "../../models/PlayerRecovery";
import { onJackpotAdminChange } from "../../services/jackpot";

/**
 * POST /api/admin/reset-data { confirm: "RESET", password } — Super Admin only (adminRoutes).
 *
 * Sets every money / play number back to 0 and KEEPS every account:
 *   - every account's balance (players, Vendors, the Super Admin) → 0
 *   - deleted: spin history, balance history (money added / removed, starting balances…), daily
 *     bonus history, Tiger Strike sessions, jackpot hits, Player Rewards, forced outcomes (pending ones too,
 *     so no old "force a win" fires afterwards)
 *   - each player's daily bonus counters / timer cleared (everyone can collect again)
 *   - the jackpot's collected pools → 0 (its tier maxes, pool games and modes are kept)
 *   - every Vendor's Game Hold pools → 0 (benchmark pool, house hold pool, back at segment 1) and
 *     the hold history and the Vendor Rewards history; its Game Hold setting is kept
 * Kept: every account and its login / profile / Vendor / permissions / allowed games, every game
 * setting (RTP, paytables, Tiger Strike, jackpot, Game Hold settings, lobby, inspect lock) and players'
 * favourite games.
 *
 * `vendor` (optional): "all" (default) = everything above. A Vendor's id = only that Vendor's data
 * (resetVendorData below); "none" = only the players without a Vendor.
 *
 * It can't be undone: the caller must type RESET and give their own password again.
 */
export async function resetAllData(req: Request, res: Response): Promise<void> {
  if (req.body?.confirm !== "RESET") {
    res.status(400).json({ error: 'Type RESET to confirm' });
    return;
  }
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const admin = await User.findById(req.userId).select("username role passwordHash");
  if (!admin || admin.role !== "admin") {
    res.status(403).json({ error: "Super Admin only" });
    return;
  }
  if (!password || !(await bcrypt.compare(password, admin.passwordHash))) {
    res.status(403).json({ error: "Wrong password" });
    return;
  }

  const vendor = typeof req.body?.vendor === "string" && req.body.vendor ? req.body.vendor : "all";
  if (vendor !== "all") {
    await resetVendorData(req, res, vendor, admin.username);
    return;
  }

  const startedAt = new Date();
  console.warn(`[data-reset] started by ${admin.username} (${String(admin._id)}) at ${startedAt.toISOString()}`);

  // Pending forced outcomes / rewards first, so nothing old can fire while the rest is cleared.
  const forced = await ForcedOutcome.deleteMany({});
  const rewards = await PlayerReward.deleteMany({});
  const hits = await JackpotHit.deleteMany({});
  const spins = await SpinHistory.deleteMany({});
  const tigerStrike = await TigerStrikeSession.deleteMany({});
  const adjustments = await BalanceAdjustment.deleteMany({});
  const bonuses = await DailyBonusClaim.deleteMany({});
  // every balance goes to 0 below, so no old withdrawal request may stay waiting
  const withdrawals = await WithdrawalRequest.deleteMany({});
  // the spin history is gone too, so every Vendor's pools start again from 0: benchmark pool, house
  // hold pool and segment 1 — its Game Hold setting (segments, RTPs, %s) is KEPT. The older per-game
  // holds and the hold history (Hold Report) go.
  await VendorGameHold.deleteMany({ gameId: { $ne: "all" } });
  await VendorGameHold.updateMany(
    { gameId: "all" },
    {
      $set: {
        payable: 0,
        wagered: 0,
        won: 0,
        vendorShareTaken: 0,
        vendorRewardLeft: 0,
        phase: "collect",
        holdStage: 0,
        holdMark: 0,
        holdBase: null,
        phaseStartedAt: startedAt,
        phaseWagered: 0,
        phaseWon: 0,
      },
    }
  );
  await HoldCycleLog.deleteMany({});
  await VendorReward.deleteMany({});
  // the rewards are gone, so is anything still being lost back from them
  await PlayerRecovery.deleteMany({});
  await JackpotState.updateMany({}, { $set: { "balances.jackpot": 0, "balances.major": 0, "balances.minor": 0, "balances.mini": 0, "seedIn.jackpot": 0, "seedIn.major": 0, "seedIn.minor": 0, "seedIn.mini": 0 } });
  const accounts = await User.updateMany(
    {},
    {
      $set: {
        balance: 0,
        dailyBonusBoard: null,
        dailyBonusOpened: [],
        dailyBonusLastClaimAt: null,
        dailyBonusLastOpenedAt: null,
        dailyBonusClaimCount: 0,
        dailyBonusTotalWon: 0,
        dailyBonusPending: null,
      },
    }
  );

  // the jackpot keeps its pools in memory: reload them (now 0) and tell every open game
  await onJackpotAdminChange().catch((err) => console.error("[data-reset] jackpot reload failed", err));

  const summary = {
    balancesReset: accounts.modifiedCount,
    spinsDeleted: spins.deletedCount,
    balanceChangesDeleted: adjustments.deletedCount,
    dailyBonusesDeleted: bonuses.deletedCount,
    tigerStrikeSessionsDeleted: tigerStrike.deletedCount,
    jackpotHitsDeleted: hits.deletedCount,
    playerRewardsDeleted: rewards.deletedCount,
    forcedOutcomesDeleted: forced.deletedCount,
    withdrawalsDeleted: withdrawals.deletedCount,
  };
  console.warn(`[data-reset] done by ${admin.username} in ${Date.now() - startedAt.getTime()}ms`, summary);
  res.json({ ok: true, at: startedAt.toISOString(), summary });
}

/** Sets one Vendor's Game Hold pools back to 0 (segment 1) and deletes its hold history; its setting is kept. */
async function resetHold(vendorKey: string, startedAt: Date): Promise<void> {
  await VendorGameHold.deleteMany({ vendorKey, gameId: { $ne: "all" } });
  await VendorGameHold.updateMany(
    { vendorKey, gameId: "all" },
    {
      $set: {
        payable: 0,
        wagered: 0,
        won: 0,
        vendorShareTaken: 0,
        vendorRewardLeft: 0,
        phase: "collect",
        holdStage: 0,
        holdMark: 0,
        holdBase: null,
        phaseStartedAt: startedAt,
        phaseWagered: 0,
        phaseWon: 0,
      },
    }
  );
  await HoldCycleLog.deleteMany({ vendorKey });
}

/**
 * One Vendor only (`vendor` = its id), or "none" = the players without a Vendor:
 *   - its players' balances → 0 (and the Vendor's own balance), their daily bonus counters cleared
 *   - deleted: the spins / Tiger Strike sessions played under this Vendor, its players' balance history,
 *     daily bonus history, Player Rewards, forced outcomes, withdrawal requests and rewards being
 *     lost back
 *   - its Game Hold pools → 0 (segment 1) and its Hold Report history; its Game Hold setting is kept
 * Kept: every other Vendor and its players untouched, every account, and the jackpot (its pools and
 * winners list are shared by all Vendors).
 */
async function resetVendorData(req: Request, res: Response, vendor: string, by: string): Promise<void> {
  let vendorId: Types.ObjectId | null = null;
  if (vendor !== "none") {
    if (!Types.ObjectId.isValid(vendor)) {
      res.status(400).json({ error: "Unknown vendor" });
      return;
    }
    const v = await User.findOne({ _id: vendor, role: "vendor" }).select("_id username");
    if (!v) {
      res.status(404).json({ error: "Vendor not found" });
      return;
    }
    vendorId = v._id as Types.ObjectId;
  }
  const vendorKey = vendorId ? String(vendorId) : "none";

  const startedAt = new Date();
  console.warn(`[data-reset] vendor ${vendorKey} started by ${by} (${String(req.userId)}) at ${startedAt.toISOString()}`);

  // its players (deleted ones too) — and, for a Vendor, the Vendor's own account
  const players = await User.find({ role: "user", vendorId }).select("_id").lean();
  const playerIds = players.map((p) => p._id);
  const accountIds = vendorId ? [...playerIds, vendorId] : playerIds;
  // played under this Vendor (what its pools are summed from), or by one of its players now
  const ofVendor = { $or: [{ vendorId }, { userId: { $in: playerIds } }] };

  const forced = await ForcedOutcome.deleteMany({ userId: { $in: playerIds } });
  const rewards = await PlayerReward.deleteMany(ofVendor);
  const spins = await SpinHistory.deleteMany(ofVendor);
  const tigerStrike = await TigerStrikeSession.deleteMany(ofVendor);
  const adjustments = await BalanceAdjustment.deleteMany({ userId: { $in: accountIds } });
  const bonuses = await DailyBonusClaim.deleteMany({ userId: { $in: playerIds } });
  const withdrawals = await WithdrawalRequest.deleteMany(ofVendor);
  await resetHold(vendorKey, startedAt);
  if (vendorId) await VendorReward.deleteMany({ vendorId });
  await PlayerRecovery.deleteMany({ userId: { $in: playerIds } });
  const accounts = await User.updateMany(
    { _id: { $in: accountIds } },
    {
      $set: {
        balance: 0,
        dailyBonusBoard: null,
        dailyBonusOpened: [],
        dailyBonusLastClaimAt: null,
        dailyBonusLastOpenedAt: null,
        dailyBonusClaimCount: 0,
        dailyBonusTotalWon: 0,
        dailyBonusPending: null,
      },
    }
  );

  const summary = {
    balancesReset: accounts.modifiedCount,
    spinsDeleted: spins.deletedCount,
    balanceChangesDeleted: adjustments.deletedCount,
    dailyBonusesDeleted: bonuses.deletedCount,
    tigerStrikeSessionsDeleted: tigerStrike.deletedCount,
    jackpotHitsDeleted: 0,
    playerRewardsDeleted: rewards.deletedCount,
    forcedOutcomesDeleted: forced.deletedCount,
    withdrawalsDeleted: withdrawals.deletedCount,
  };
  console.warn(`[data-reset] vendor ${vendorKey} done by ${by} in ${Date.now() - startedAt.getTime()}ms`, summary);
  res.json({ ok: true, at: startedAt.toISOString(), vendor: vendorKey, summary });
}

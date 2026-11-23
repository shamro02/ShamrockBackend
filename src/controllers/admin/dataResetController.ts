import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { User } from "../../models/User";
import { SpinHistory } from "../../models/SpinHistory";
import { BalanceAdjustment } from "../../models/BalanceAdjustment";
import { DailyBonusClaim } from "../../models/DailyBonusClaim";
import { FishSession } from "../../models/FishSession";
import { JackpotHit } from "../../models/JackpotHit";
import { JackpotState } from "../../models/JackpotState";
import { PlayerReward } from "../../models/PlayerReward";
import { ForcedOutcome } from "../../models/ForcedOutcome";
import { WithdrawalRequest } from "../../models/WithdrawalRequest";
import { VendorGameHold } from "../../models/VendorGameHold";
import { PlayerRecovery } from "../../models/PlayerRecovery";
import { onJackpotAdminChange } from "../../services/jackpot";

/**
 * POST /api/admin/reset-data { confirm: "RESET", password } — Super Admin only (adminRoutes).
 *
 * Sets every money / play number back to 0 and KEEPS every account:
 *   - every account's balance (players, Vendors, the Super Admin) → 0
 *   - deleted: spin history, balance history (money added / removed, starting balances…), daily
 *     bonus history, fish sessions, jackpot hits, Player Rewards, forced outcomes (pending ones too,
 *     so no old "force a win" fires afterwards)
 *   - each player's daily bonus counters / timer cleared (everyone can collect again)
 *   - the jackpot's collected pools → 0 (its tier maxes, pool games and modes are kept)
 * Kept: every account and its login / profile / Vendor / permissions / allowed games, every game
 * setting (RTP, paytables, fish, jackpot settings, lobby, inspect lock) and players' favourite games.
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

  const startedAt = new Date();
  console.warn(`[data-reset] started by ${admin.username} (${String(admin._id)}) at ${startedAt.toISOString()}`);

  // Pending forced outcomes / rewards first, so nothing old can fire while the rest is cleared.
  const forced = await ForcedOutcome.deleteMany({});
  const rewards = await PlayerReward.deleteMany({});
  const hits = await JackpotHit.deleteMany({});
  const spins = await SpinHistory.deleteMany({});
  const fish = await FishSession.deleteMany({});
  const adjustments = await BalanceAdjustment.deleteMany({});
  const bonuses = await DailyBonusClaim.deleteMany({});
  // every balance goes to 0 below, so no old withdrawal request may stay waiting
  const withdrawals = await WithdrawalRequest.deleteMany({});
  // the spin history is gone too, so every Vendor's house hold starts again from 0
  await VendorGameHold.deleteMany({});
  // the rewards are gone, so is anything still being lost back from them
  await PlayerRecovery.deleteMany({});
  await JackpotState.updateMany({}, { $set: { "balances.jackpot": 0, "balances.mega": 0, "balances.major": 0, "balances.mini": 0 } });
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
    fishSessionsDeleted: fish.deletedCount,
    jackpotHitsDeleted: hits.deletedCount,
    playerRewardsDeleted: rewards.deletedCount,
    forcedOutcomesDeleted: forced.deletedCount,
    withdrawalsDeleted: withdrawals.deletedCount,
  };
  console.warn(`[data-reset] done by ${admin.username} in ${Date.now() - startedAt.getTime()}ms`, summary);
  res.json({ ok: true, at: startedAt.toISOString(), summary });
}

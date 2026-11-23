import { Router, Request, Response } from "express";
import { SpinHistory } from "../../models/SpinHistory";
import { User } from "../../models/User";
import { applySpinToBalance } from "../../services/spinBalance";
import { settleSpinWithHold } from "../../services/houseHold";
import { creditRewardSpin } from "../../services/playerRewards";
import { requireAuth } from "../../middleware/requireAuth";
import { asyncHandler } from "../../utils/asyncHandler";
import { emitSpinEvent } from "../../realtime/eventBus";
import { rubberDuckMeta } from "./meta";

const WIN_TIERS = ["BIG WIN", "MEGA WIN", "JACKPOT"] as const;
type WinTierName = (typeof WIN_TIERS)[number];

const router = Router();

/**
 * Rubber Duck is a fully offline, client-side test game — RNG, win math, the free-spins round,
 * and balance are all computed entirely in the browser (see
 * frontEnd/src/games/RubberDuck/api.ts), nothing here decides or verifies the outcome. This is a
 * pure write-only logging sink: the client reports what already happened, purely for
 * record-keeping alongside every other game's SpinHistory, and the call is fire-and-forget on the
 * frontend — nothing in gameplay depends on it succeeding. betAmount can be 0 (a free spin stakes
 * nothing).
 *
 * The old /spin endpoint (and the FreeSpinRound document it read/wrote to authoritatively track
 * the round) is gone — that multi-request round is now entirely client-side state, see this
 * game's api.ts module doc comment.
 */
router.post(
  "/spin-log",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const { betAmount, winAmount, reelSymbols, balanceAfter, tier, rewardId } = req.body ?? {};

    if (!Number.isFinite(betAmount) || betAmount < 0) {
      res.status(400).json({ error: "betAmount must be a non-negative number" });
      return;
    }
    if (!Number.isFinite(winAmount) || winAmount < 0) {
      res.status(400).json({ error: "winAmount must be a non-negative number" });
      return;
    }
    if (!Number.isFinite(balanceAfter) || balanceAfter < 0) {
      res.status(400).json({ error: "balanceAfter must be a non-negative number" });
      return;
    }
    if (
      !Array.isArray(reelSymbols) ||
      reelSymbols.length === 0 ||
      !reelSymbols.every((reel) => Array.isArray(reel) && reel.every((s) => typeof s === "string"))
    ) {
      res.status(400).json({ error: "reelSymbols must be an array of symbol arrays" });
      return;
    }
    if (tier !== null && tier !== undefined && !WIN_TIERS.includes(tier)) {
      res.status(400).json({ error: "tier must be null or one of BIG WIN, MEGA WIN, JACKPOT" });
      return;
    }

    // A reward round's free spin (an admin's Player Reward): the server credits it, never more than
    // what's left of that reward (services/playerRewards.ts).
    let creditedWin: number = winAmount;
    let rewardRef: unknown = null;
    if (rewardId !== undefined && rewardId !== null) {
      const reward = await creditRewardSpin(req.userId!, rewardId, winAmount);
      if (!reward) {
        res.status(400).json({ error: "Not a valid reward spin" });
        return;
      }
      creditedWin = reward.win;
      rewardRef = reward.rewardId;
    }

    // Persist the spin to the player's stored balance (-bet +win) — the server's balance is what
    // every page load, refresh and the account page read, so it must follow every spin.
    // Never more than the player's Vendor's house hold for this game can pay (services/houseHold.ts).
    creditedWin = await settleSpinWithHold(req.userId!, rubberDuckMeta.id, betAmount, creditedWin, rewardRef !== null);
    const serverBalance = await applySpinToBalance(req.userId!, betAmount, creditedWin);
    if (serverBalance === null) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    const spinDoc = await SpinHistory.create({
      userId: req.userId,
      gameId: rubberDuckMeta.id,
      betAmount,
      winAmount: creditedWin,
      rewardId: rewardRef,
      reelSymbols,
      balanceAfter: serverBalance,
      tier: (tier ?? null) as WinTierName | null,
      forced: false,
      forcedOutcomeId: null,
    });

    // Best-effort — a user lookup failing here shouldn't fail the log write itself, just means
    // this one event won't show up in the admin Live Feed.
    const user = await User.findById(req.userId).select("username").lean().catch(() => null);
    if (user) {
      emitSpinEvent({
        userId: String(req.userId),
        username: user.username,
        gameId: rubberDuckMeta.id,
        bet: betAmount,
        winAmount: creditedWin,
        tier: (tier ?? null) as WinTierName | null,
        forced: false,
        balanceAfter: serverBalance,
        createdAt: spinDoc.createdAt.toISOString(),
        rewardId: rewardRef ? String(rewardRef) : null,
      });
    }

    res.status(201).json({ ok: true, balance: serverBalance });
  })
);

export default router;

import { Router, Request, Response } from "express";
import { User } from "../../models/User";
import { applySpinToBalance } from "../../services/spinBalance";
import { settleSpinWithHold } from "../../services/houseHold";
import { SpinHistory } from "../../models/SpinHistory";
import { requireAuth } from "../../middleware/requireAuth";
import { asyncHandler } from "../../utils/asyncHandler";
import { emitSpinEvent } from "../../realtime/eventBus";
import { superNovaKenoMeta } from "./meta";

const POOL_SIZE = 80;
const DRAWN_COUNT = 20;
const MAX_PICKS = 10;

const router = Router();

/** `min` to `max` different whole numbers from 1-80. */
function isNumberSet(v: unknown, min: number, max: number): v is number[] {
  return (
    Array.isArray(v) &&
    v.length >= min &&
    v.length <= max &&
    v.every((n) => Number.isInteger(n) && n >= 1 && n <= POOL_SIZE) &&
    new Set(v).size === v.length
  );
}

/**
 * Each draw is played in the browser (frontEnd/src/games/shared/keno.ts, on the admin's "keno" RTP
 * config) and reported here, like every other offline game: it's recorded in SpinHistory and
 * applied (-bet +win) to the player's stored balance, so the balance survives a refresh. The
 * outcome isn't decided here — only checked to be a possible draw, and its win capped by the
 * Vendor's house hold.
 */
router.post(
  "/spin-log",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const { betAmount, winAmount, picks, drawn } = req.body ?? {};
    if (!Number.isFinite(betAmount) || betAmount <= 0) {
      res.status(400).json({ error: "betAmount must be a positive number" });
      return;
    }
    if (!Number.isFinite(winAmount) || winAmount < 0) {
      res.status(400).json({ error: "winAmount must be a non-negative number" });
      return;
    }
    if (!isNumberSet(picks, 1, MAX_PICKS)) {
      res.status(400).json({ error: `picks must be 1-${MAX_PICKS} different numbers from 1 to ${POOL_SIZE}` });
      return;
    }
    if (!isNumberSet(drawn, DRAWN_COUNT, DRAWN_COUNT)) {
      res.status(400).json({ error: `drawn must be ${DRAWN_COUNT} different numbers from 1 to ${POOL_SIZE}` });
      return;
    }
    const matched = picks.filter((n) => drawn.includes(n));

    // Never more than the player's Vendor's house hold for this game can pay (services/houseHold.ts).
    const creditedWin = await settleSpinWithHold(req.userId!, superNovaKenoMeta.id, betAmount, winAmount, false);
    const serverBalance = await applySpinToBalance(req.userId!, betAmount, creditedWin);
    if (serverBalance === null) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    const spinDoc = await SpinHistory.create({
      userId: req.userId,
      gameId: superNovaKenoMeta.id,
      betAmount,
      winAmount: creditedWin,
      reelSymbols: [picks.map(String), drawn.map(String), matched.map(String)],
      balanceAfter: serverBalance,
      tier: null,
      forced: false,
      forcedOutcomeId: null,
    });

    // Best-effort: without the name this draw just isn't shown in the admin Live Feed.
    const user = await User.findById(req.userId).select("username").lean().catch(() => null);
    if (user) {
      emitSpinEvent({
        userId: String(req.userId),
        username: user.username,
        gameId: superNovaKenoMeta.id,
        bet: betAmount,
        winAmount: creditedWin,
        tier: null,
        forced: false,
        balanceAfter: serverBalance,
        createdAt: spinDoc.createdAt.toISOString(),
      });
    }

    res.status(201).json({ ok: true, balance: serverBalance });
  })
);

export default router;

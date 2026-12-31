import { Request, Response } from "express";
import { User, type DailyBonusPending } from "../models/User";
import { BalanceAdjustment } from "../models/BalanceAdjustment";
import { DailyBonusClaim } from "../models/DailyBonusClaim";
import { recordRankDailyBonus } from "../services/rankPoints";
import { emitBalanceEvent } from "../realtime/eventBus";
import {
  DAILY_BONUS_BOX_COUNT,
  DAILY_BONUS_COOLDOWN_MS,
  dealDailyBonusBoard,
  nextDailyBonusAt,
  placePickOutcome,
  rollPickOutcome,
  settleDailyBonusBoard,
} from "../services/dailyBonus";

const BONUS_FIELDS =
  "+dailyBonusBoard +dailyBonusOpened +dailyBonusPending dailyBonusLastClaimAt dailyBonusLastOpenedAt dailyBonusClaimCount dailyBonusTotalWon balance username";

/** What the player may see of a finished round waiting to be collected. */
function pendingView(p: DailyBonusPending) {
  return {
    index: p.pickedIndex,
    kind: p.kind,
    amount: p.amount,
    board: p.board.map((b) => ({ kind: b.kind, amount: b.amount })),
  };
}

/** GET /api/users/daily-bonus — is a round open, the boxes already opened in it (only those: the
 * rest of the board stays on the server), and a finished round still waiting to be collected. */
export async function getDailyBonus(req: Request, res: Response): Promise<void> {
  const user = await User.findById(req.userId).select(BONUS_FIELDS);
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  const next = nextDailyBonusAt(user.dailyBonusLastClaimAt);
  const pending = user.dailyBonusPending;
  const board = next || pending ? null : user.dailyBonusBoard;
  res.json({
    available: !next,
    nextAvailableAt: next?.toISOString() ?? null,
    lastClaimAt: user.dailyBonusLastClaimAt?.toISOString() ?? null,
    lastOpenedAt: user.dailyBonusLastOpenedAt?.toISOString() ?? null,
    cooldownMs: DAILY_BONUS_COOLDOWN_MS,
    claimCount: user.dailyBonusClaimCount ?? 0,
    opened: board ? user.dailyBonusOpened.map((index) => ({ index, kind: board[index].kind, amount: board[index].amount })) : [],
    pending: pending ? pendingView(pending) : null,
  });
}

/** POST /api/users/daily-bonus/pick { index } — opens one box. "retry" keeps the round open;
 * "prize" / "empty" ends it and reveals the whole board. Nothing is paid here: the result waits
 * (dailyBonusPending) until the player presses COLLECT (collectDailyBonus). */
export async function pickDailyBonusBox(req: Request, res: Response): Promise<void> {
  const index = Number(req.body?.index);
  if (!Number.isInteger(index) || index < 0 || index >= DAILY_BONUS_BOX_COUNT) {
    res.status(400).json({ error: "Invalid box" });
    return;
  }

  const user = await User.findById(req.userId).select(BONUS_FIELDS);
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  const next = nextDailyBonusAt(user.dailyBonusLastClaimAt);
  if (next) {
    res.status(409).json({ error: "Daily bonus already claimed", nextAvailableAt: next.toISOString() });
    return;
  }
  if (user.dailyBonusPending) {
    res.status(409).json({ error: "Collect your bonus first", pending: pendingView(user.dailyBonusPending) });
    return;
  }

  const opened = user.dailyBonusOpened ?? [];
  if (opened.includes(index)) {
    res.status(400).json({ error: "Box already opened" });
    return;
  }

  // Deal the board on the round's first pick (saved, so a refresh can't re-deal it).
  let board = user.dailyBonusBoard;
  let openedAt = user.dailyBonusLastOpenedAt ?? new Date();
  if (!board || board.length !== DAILY_BONUS_BOX_COUNT) {
    board = dealDailyBonusBoard();
    openedAt = new Date();
    const dealt = await User.updateOne(
      { _id: user._id, dailyBonusLastClaimAt: user.dailyBonusLastClaimAt, dailyBonusBoard: null, dailyBonusPending: null },
      { $set: { dailyBonusBoard: board, dailyBonusOpened: [], dailyBonusLastOpenedAt: openedAt } }
    );
    if (dealt.modifiedCount !== 1) {
      res.status(409).json({ error: "Please try again" });
      return;
    }
  }

  // What this box holds is decided now, by the odds (services/dailyBonus.ts): the board is arranged so
  // the opened box holds it.
  const outcome = rollPickOutcome();
  const placed = placePickOutcome(board, index, outcome.kind, opened);
  board = placed.board;
  const box = board[index];
  // Every write below is conditional on the round being exactly as read here, so two picks sent at
  // once can't both count.
  const guard = {
    _id: user._id,
    dailyBonusLastClaimAt: user.dailyBonusLastClaimAt,
    dailyBonusOpened: opened,
    dailyBonusPending: null,
  };

  if (box.kind === "retry") {
    const updated = await User.updateOne(guard, { $set: { dailyBonusBoard: board }, $push: { dailyBonusOpened: index } });
    if (updated.modifiedCount !== 1) {
      res.status(409).json({ error: "Please try again" });
      return;
    }
    res.json({ index, kind: "retry", amount: 0, done: false });
    return;
  }

  // The round ends here: settle the prize amounts (see settleDailyBonusBoard) and hold the result
  // until the player collects it.
  const finalBoard = settleDailyBonusBoard(board, index, outcome.kind === "prize" ? outcome.amount : undefined);
  const pending: DailyBonusPending = {
    pickedIndex: index,
    kind: box.kind,
    amount: finalBoard[index].amount,
    retries: opened.length,
    openedAt,
    revealedAt: new Date(),
    board: finalBoard,
  };
  const updated = await User.updateOne(guard, {
    $set: { dailyBonusPending: pending, dailyBonusBoard: null, dailyBonusOpened: [] },
  });
  if (updated.modifiedCount !== 1) {
    res.status(409).json({ error: "Please try again" });
    return;
  }

  res.json({ ...pendingView(pending), done: true });
}

/** POST /api/users/daily-bonus/collect — pays the finished round's prize (if any) into the balance,
 * records it, and starts the 24h wait. */
export async function collectDailyBonus(req: Request, res: Response): Promise<void> {
  const user = await User.findById(req.userId).select(BONUS_FIELDS);
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  const pending = user.dailyBonusPending;
  if (!pending) {
    res.status(409).json({ error: "Nothing to collect", balance: user.balance });
    return;
  }

  const won = pending.amount;
  const claimedAt = new Date();
  // Conditional on this exact pending round, so a double tap can't pay twice.
  const updatedUser = await User.findOneAndUpdate(
    { _id: user._id, "dailyBonusPending.revealedAt": pending.revealedAt },
    {
      $inc: { balance: won, dailyBonusClaimCount: 1, dailyBonusTotalWon: won },
      $set: { dailyBonusLastClaimAt: claimedAt, dailyBonusPending: null },
    },
    { new: true }
  );
  if (!updatedUser) {
    res.status(409).json({ error: "Already collected" });
    return;
  }

  await DailyBonusClaim.create({
    userId: updatedUser._id,
    username: updatedUser.username,
    openedAt: pending.openedAt,
    claimedAt,
    pickedIndex: pending.pickedIndex,
    kind: pending.kind,
    amount: won,
    retries: pending.retries,
    balanceAfter: updatedUser.balance,
    board: pending.board.map((b) => ({ kind: b.kind, amount: b.amount })),
  });
  // ranking: +5 Rank Points for collecting the daily bonus (services/rankPoints.ts)
  recordRankDailyBonus(updatedUser._id, claimedAt);

  if (won > 0) {
    const previousBalance = updatedUser.balance - won;
    const adjustment = await BalanceAdjustment.create({
      userId: updatedUser._id,
      previousBalance,
      newBalance: updatedUser.balance,
      delta: won,
      createdBy: updatedUser._id,
      type: "daily_bonus",
      username: updatedUser.username,
      createdByUsername: updatedUser.username,
    });
    emitBalanceEvent({
      userId: String(updatedUser._id),
      previousBalance,
      newBalance: updatedUser.balance,
      delta: won,
      createdAt: adjustment.createdAt.toISOString(),
    });
  }

  res.json({
    amount: won,
    balance: updatedUser.balance,
    nextAvailableAt: nextDailyBonusAt(claimedAt)?.toISOString() ?? null,
    lastClaimAt: claimedAt.toISOString(),
  });
}

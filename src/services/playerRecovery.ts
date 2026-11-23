import { Types } from "mongoose";
import { PlayerRecovery } from "../models/PlayerRecovery";

/**
 * Player Reward recovery: a reward can have a "keep" amount (the player keeps that much of it). Once
 * the reward is fully paid, the rest (amount − keep) must be lost back: every game then plays at
 * RECOVERY_RTP_PERCENT for that player — still random, with wins, but losing overall — until their
 * net losses since then (bets − wins, all games) reach it. Then they play normally again.
 * If the player doesn't play for RECOVERY_IDLE_DAYS it's dropped.
 * The games steer their draws toward the RTP (frontend games/shared/houseHold.ts; fish game: kill odds).
 */

/** The RTP a recovering player plays at. */
export const RECOVERY_RTP_PERCENT = 50;
/** A recovery nobody played on for this long is dropped. */
export const RECOVERY_IDLE_DAYS = 7;

const IDLE_MS = RECOVERY_IDLE_DAYS * 24 * 60 * 60 * 1000;
const cents = (n: number) => Math.round(n * 100) / 100;
const idleSince = () => new Date(Date.now() - IDLE_MS);

/** Adds `amount` to the player's recovery (a reward with a keep amount was just fully paid). */
export async function startRecovery(userId: string | Types.ObjectId, amount: number): Promise<void> {
  const add = cents(amount);
  if (!(add > 0)) return;
  const now = new Date();
  // an old one that went idle starts over instead of adding to it
  await PlayerRecovery.deleteOne({ userId, lastSpinAt: { $lt: idleSince() } });
  await PlayerRecovery.findOneAndUpdate(
    { userId },
    { $inc: { left: add, total: add }, $set: { lastSpinAt: now }, $setOnInsert: { startedAt: now } },
    { upsert: true }
  );
}

/** What the player still has to lose back (0 = plays normally). */
export async function recoveryLeft(userId: string | Types.ObjectId): Promise<number> {
  const doc = await PlayerRecovery.findOne({ userId }).select("left lastSpinAt").lean();
  if (!doc) return 0;
  if (doc.left <= 0.005 || doc.lastSpinAt < idleSince()) {
    await PlayerRecovery.deleteOne({ _id: doc._id });
    return 0;
  }
  return cents(doc.left);
}

/** A non-reward spin was played: its net loss (bet − win; negative when it won) counts toward it. */
export async function noteRecoverySpin(userId: string | Types.ObjectId, betAmount: number, winAmount: number): Promise<void> {
  const loss = cents(betAmount - winAmount);
  const doc = await PlayerRecovery.findOneAndUpdate(
    { userId, lastSpinAt: { $gte: idleSince() } },
    { $inc: { left: -loss }, $set: { lastSpinAt: new Date() } },
    { new: true }
  )
    .select("left")
    .lean();
  if (doc && doc.left <= 0.005) await PlayerRecovery.deleteOne({ _id: doc._id, left: { $lte: 0.005 } });
}

/** Each listed player's recovery still to lose back (for the admin page). */
export async function recoveriesOf(userIds: Types.ObjectId[]): Promise<Map<string, number>> {
  const docs = await PlayerRecovery.find({ userId: { $in: userIds }, left: { $gt: 0.005 }, lastSpinAt: { $gte: idleSince() } })
    .select("userId left")
    .lean();
  return new Map(docs.map((d) => [String(d.userId), cents(d.left)]));
}

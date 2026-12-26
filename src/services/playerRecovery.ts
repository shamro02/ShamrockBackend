import { Types } from "mongoose";
import { PlayerRecovery } from "../models/PlayerRecovery";
import { PlayerReward } from "../models/PlayerReward";
import { rewardGetBack } from "./houseHold";

/**
 * Player Reward recovery: a reward can have a "keep" amount (the player keeps that much of it). Once
 * the reward is fully paid, the rest (amount − keep) must be lost back: every game then plays at
 * RECOVERY_RTP_PERCENT for that player — still random, with wins, but losing overall — until their
 * net losses since then (bets − wins, all games) reach it. Then they play normally again.
 * If the player doesn't play for RECOVERY_IDLE_DAYS it's dropped.
 * The games steer their draws toward the RTP (frontend games/shared/houseHold.ts; Tiger Strike: kill odds).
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

/** An old-style recovery's left (0: none, or dropped for being idle). */
async function oldRecoveryLeft(userId: string | Types.ObjectId): Promise<number> {
  const doc = await PlayerRecovery.findOne({ userId }).select("left lastSpinAt").lean();
  if (!doc) return 0;
  if (doc.left <= 0.005 || doc.lastSpinAt < idleSince()) {
    await PlayerRecovery.deleteOne({ _id: doc._id });
    return 0;
  }
  return cents(doc.left);
}

/** The reward in segments this player is losing back a segment of now (the oldest), or null. */
function segmentRecovery(userId: string | Types.ObjectId) {
  return PlayerReward.findOne({ userId, status: "active", recoverLeft: { $gt: 0.005 } })
    .sort({ createdAt: 1 })
    .select("vendorId recoverLeft recoverRtp segment segments")
    .lean();
}

/**
 * What the player is losing back now and at what RTP, or null (plays normally): an old reward's
 * recovery first, else a segment of a reward in segments (no idle expiry: it waits for the player —
 * the next segment starts once it's lost back).
 */
export async function recoveryOf(userId: string | Types.ObjectId): Promise<{ left: number; rtpPercent: number } | null> {
  const old = await oldRecoveryLeft(userId);
  if (old > 0) return { left: old, rtpPercent: RECOVERY_RTP_PERCENT };
  const r = await segmentRecovery(userId);
  if (!r) return null;
  return { left: cents(r.recoverLeft), rtpPercent: typeof r.recoverRtp === "number" ? r.recoverRtp : RECOVERY_RTP_PERCENT };
}

/** What the player still has to lose back (0 = plays normally). */
export async function recoveryLeft(userId: string | Types.ObjectId): Promise<number> {
  return (await recoveryOf(userId))?.left ?? 0;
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
  if (doc) {
    if (doc.left <= 0.005) await PlayerRecovery.deleteOne({ _id: doc._id, left: { $lte: 0.005 } });
    return;
  }
  await noteSegmentRecoverySpin(userId, loss);
}

/**
 * A reward in segments, losing back a segment: the spin's net loss counts toward it. Once it's all lost
 * back, that money moves to the vendor's house hold pool (the reward was paid from there) and the next
 * segment starts — the player's next slot spin is boosted again.
 */
async function noteSegmentRecoverySpin(userId: string | Types.ObjectId, loss: number): Promise<void> {
  const current = await segmentRecovery(userId);
  if (!current) return;
  const r = await PlayerReward.findOneAndUpdate(
    { _id: current._id, userId, status: "active", recoverLeft: { $gt: 0.005 }, segment: current.segment },
    [{ $set: { recoverLeft: { $round: [{ $subtract: ["$recoverLeft", loss] }, 2] } } }],
    { new: true }
  )
    .select("vendorId recoverLeft segment segments")
    .lean();
  if (!r || r.recoverLeft > 0.005) return;
  const segments = r.segments ?? [];
  const next = segments[r.segment + 1];
  // only one spin moves it on (the filter: still this segment)
  const moved = await PlayerReward.updateOne(
    { _id: r._id, userId, segment: r.segment, recoverLeft: { $lte: 0.005 } },
    {
      $set: {
        recoverLeft: 0,
        recoverRtp: null,
        segment: r.segment + 1,
        ...(next ? { boostRtp: next.boostRtp, freeSpinsPercent: next.freeSpinsPercent } : {}),
      },
    }
  );
  const lostBack = cents(segments[r.segment]?.getBack ?? 0);
  if (moved.modifiedCount > 0 && lostBack > 0) await rewardGetBack(r.vendorId ?? null, lostBack);
}

/** Each listed player's recovery still to lose back (for the admin page). */
export async function recoveriesOf(userIds: Types.ObjectId[]): Promise<Map<string, number>> {
  const docs = await PlayerRecovery.find({ userId: { $in: userIds }, left: { $gt: 0.005 }, lastSpinAt: { $gte: idleSince() } })
    .select("userId left")
    .lean();
  return new Map(docs.map((d) => [String(d.userId), cents(d.left)]));
}

import { Types } from "mongoose";
import { PlayerReward, type IRewardSegment } from "../models/PlayerReward";

/**
 * Player Rewards delivered by a BOOST (rewards with `boostRtp`): from the player's next slot spin,
 * their games play at `boostRtp` % with only about BOOST_LOSS_PERCENT of spins losing, until their
 * net gain since it started (wins − bets, all slot games) reaches the reward — exactly: the spin that
 * reaches it is capped. It never expires; it carries on in whichever slot game the player opens.
 * The boosted spins are paid from the vendor's house hold pool (services/houseHold.ts
 * settleSpinWithHold), so its benchmark pool — and every other player — is untouched.
 *
 * `paid` is the net gain so far (it can dip while the player loses some spins).
 */

/** During a boost, about this share of spins lose (whatever the game's own loss rate). */
export const BOOST_LOSS_PERCENT = 50;
/** Default boost RTP for a new reward. */
export const DEFAULT_BOOST_RTP = 150;
/** Default for how often (%) a boost's wins come as free-spins rounds. */
export const DEFAULT_FREE_SPINS_PERCENT = 30;
/** The win that finishes a boost may go over what's left by up to this many × the bet (slots can't
 * hit an exact amount) — that bit is paid like a normal win, from the benchmark pool. */
export const BOOST_OVERSHOOT_X = 1;

const cents = (n: number) => Math.round(n * 100) / 100;

export interface ActiveBoost {
  rewardId: Types.ObjectId;
  vendorId: Types.ObjectId | null;
  /** The whole reward (all its segments). */
  amount: number;
  paid: number;
  keepAmount: number | null;
  /** Still to give in the current segment (its end − net gain so far; a plain reward: amount − paid). */
  left: number;
  /** Where `paid` stands when the current segment is fully given (a plain reward: amount). */
  target: number;
  /** The current segment's amount (a plain reward: amount) — the games size their rounds by it. */
  segmentAmount: number;
  /** The current segment (0-based) and all of them (empty: a plain reward). */
  segment: number;
  segments: IRewardSegment[];
  rtpPercent: number;
  freeSpinsPercent: number;
}

/** The player's boost reward still being given (the oldest), or null — also null while that player is
 * losing back a segment of it (services/playerRecovery.ts): the next segment waits for that. */
export async function activeBoost(userId: string | Types.ObjectId): Promise<ActiveBoost | null> {
  const r = await PlayerReward.findOne({ userId, status: { $in: ["pending", "active"] }, boostRtp: { $ne: null } })
    .sort({ createdAt: 1 })
    .select("vendorId amount paid keepAmount boostRtp freeSpinsPercent segments segment recoverLeft")
    .lean();
  if (!r || typeof r.boostRtp !== "number") return null;
  if ((r.recoverLeft ?? 0) > 0.005) return null;
  const segments = r.segments ?? [];
  const index = Math.min(Math.max(r.segment ?? 0, 0), Math.max(segments.length - 1, 0));
  const seg = segments.length ? segments[index] : null;
  const target = seg ? cents(segments.slice(0, index + 1).reduce((t, s) => t + s.amount, 0)) : r.amount;
  return {
    rewardId: r._id,
    vendorId: r.vendorId ?? null,
    amount: r.amount,
    paid: r.paid,
    keepAmount: r.keepAmount ?? null,
    left: cents(target - r.paid),
    target,
    segmentAmount: seg ? seg.amount : r.amount,
    segment: index,
    segments,
    rtpPercent: seg ? seg.boostRtp : r.boostRtp,
    freeSpinsPercent: seg ? seg.freeSpinsPercent : typeof r.freeSpinsPercent === "number" ? r.freeSpinsPercent : DEFAULT_FREE_SPINS_PERCENT,
  };
}

/**
 * Counts one settled boosted spin (net = credited win − bet) toward the reward — only if nothing else
 * counted one in between (`paid` unchanged). Returns whether it counted, and whether the reward is now
 * fully given (its last segment done). A segment before the last done: the player starts losing back
 * its getBack (the next segment waits for that), or — none — the next segment starts at once.
 */
export async function countBoostSpin(boost: ActiveBoost, gameId: string, net: number): Promise<{ counted: boolean; finished: boolean }> {
  const paid = cents(boost.paid + net);
  const segmentDone = paid >= boost.target - 0.005;
  const last = boost.segments.length === 0 || boost.segment >= boost.segments.length - 1;
  const finished = segmentDone && last;
  const now = new Date();
  const set: Record<string, unknown> = {
    paid: segmentDone ? boost.target : paid,
    status: finished ? "paid" : "active",
    gameId,
    ...(finished ? { paidAt: now } : {}),
  };
  if (segmentDone && !last) {
    const done = boost.segments[boost.segment];
    const next = boost.segments[boost.segment + 1];
    const getBack = cents(done.getBack ?? 0);
    if (getBack > 0) {
      set.recoverLeft = getBack;
      set.recoverRtp = done.recoveryRtp;
    } else {
      set.segment = boost.segment + 1;
      set.boostRtp = next.boostRtp;
      set.freeSpinsPercent = next.freeSpinsPercent;
    }
  }
  const r = await PlayerReward.updateOne(
    { _id: boost.rewardId, status: { $in: ["pending", "active"] }, paid: boost.paid, segment: boost.segments.length ? boost.segment : { $in: [0, null] } },
    { $set: set }
  );
  // when it started being given (the first boosted spin)
  if (r.modifiedCount > 0) await PlayerReward.updateOne({ _id: boost.rewardId, claimedAt: null }, { $set: { claimedAt: now } });
  return { counted: r.modifiedCount > 0, finished: finished && r.modifiedCount > 0 };
}

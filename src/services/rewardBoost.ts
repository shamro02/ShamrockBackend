import { Types } from "mongoose";
import { PlayerReward } from "../models/PlayerReward";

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
  amount: number;
  paid: number;
  keepAmount: number | null;
  /** Still to give (amount − net gain so far). */
  left: number;
  rtpPercent: number;
  freeSpinsPercent: number;
}

/** The player's boost reward still being given (the oldest), or null. */
export async function activeBoost(userId: string | Types.ObjectId): Promise<ActiveBoost | null> {
  const r = await PlayerReward.findOne({ userId, status: { $in: ["pending", "active"] }, boostRtp: { $ne: null } })
    .sort({ createdAt: 1 })
    .select("vendorId amount paid keepAmount boostRtp freeSpinsPercent")
    .lean();
  if (!r || typeof r.boostRtp !== "number") return null;
  return {
    rewardId: r._id,
    vendorId: r.vendorId ?? null,
    amount: r.amount,
    paid: r.paid,
    keepAmount: r.keepAmount ?? null,
    left: cents(r.amount - r.paid),
    rtpPercent: r.boostRtp,
    freeSpinsPercent: typeof r.freeSpinsPercent === "number" ? r.freeSpinsPercent : DEFAULT_FREE_SPINS_PERCENT,
  };
}

/**
 * Counts one settled boosted spin (net = credited win − bet) toward the reward — only if nothing else
 * counted one in between (`paid` unchanged). Returns whether it counted, and whether the reward is now
 * fully given.
 */
export async function countBoostSpin(boost: ActiveBoost, gameId: string, net: number): Promise<{ counted: boolean; finished: boolean }> {
  const paid = cents(boost.paid + net);
  const finished = paid >= boost.amount - 0.005;
  const now = new Date();
  const r = await PlayerReward.updateOne(
    { _id: boost.rewardId, status: { $in: ["pending", "active"] }, paid: boost.paid },
    {
      $set: {
        paid: finished ? boost.amount : paid,
        status: finished ? "paid" : "active",
        gameId,
        ...(finished ? { paidAt: now } : {}),
      },
    }
  );
  // when it started being given (the first boosted spin)
  if (r.modifiedCount > 0) await PlayerReward.updateOne({ _id: boost.rewardId, claimedAt: null }, { $set: { claimedAt: now } });
  return { counted: r.modifiedCount > 0, finished: finished && r.modifiedCount > 0 };
}

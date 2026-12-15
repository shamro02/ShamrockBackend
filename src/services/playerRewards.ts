import { Types } from "mongoose";
import { PlayerReward, IPlayerReward } from "../models/PlayerReward";
import { rewardGetBack } from "./houseHold";

/** Games whose free spins can pay a reward (the frontend has the reward round for these). */
export const REWARD_GAMES = new Set([
  "crazy-7",
  "president-45",
  "buffalo-777",
  "life-of-luxury",
  "shamrock-spin",
  "cash-machine",
  "crazy-777",
  "5x-rewind",
  "sizzling-7s",
  "crystal-clover",
  "fruity-777",
  "mega-10x-pay",
  "vegas-hits",
  "the-finer-thing",
  "gold-bar-7s",
  "fortune-luck",
  "pancncks-gold",
  "rubber-duck",
  "top-dollar",
  "gems-deluxe",
  "zeus-vs-hades",
]);

const cents = (n: number) => Math.round(n * 100) / 100;

/** The player's reward still to pay (oldest first) — an active one before a new pending one. */
async function openReward(userId: string): Promise<IPlayerReward | null> {
  return (
    // only older rewards (a free-spins round); a boost reward is given by the spins themselves
    (await PlayerReward.findOne({ userId, status: "active", boostRtp: null }).sort({ createdAt: 1 })) ??
    (await PlayerReward.findOne({ userId, status: "pending", boostRtp: null }).sort({ createdAt: 1 }))
  );
}

/** Whether the player has a reward waiting (the game asks this now and then — no amount). */
export async function hasOpenReward(userId: string): Promise<boolean> {
  return Boolean(await PlayerReward.exists({ userId, status: { $in: ["pending", "active"] }, boostRtp: null }));
}

/**
 * The game is about to start the reward round: marks the reward active in `gameId` and returns what
 * is left to pay. A reward cut short earlier (page reload) is claimed again for what's left.
 */
export async function claimReward(userId: string, gameId: string): Promise<{ rewardId: string; amount: number } | null> {
  if (!REWARD_GAMES.has(gameId)) return null;
  const reward = await openReward(userId);
  if (!reward) return null;
  const left = cents(reward.amount - reward.paid);
  if (left <= 0) {
    reward.status = "paid";
    reward.paidAt ??= new Date();
    await reward.save();
    return null;
  }
  reward.status = "active";
  reward.gameId = gameId;
  reward.claimedAt ??= new Date();
  await reward.save();
  return { rewardId: String(reward._id), amount: left };
}

/**
 * A reward spin reported by a game's spin-log: returns the win the server will credit — never more
 * than what's left of the reward (null = not a valid reward spin: wrong id / player, or already
 * finished). Marks the reward paid once its whole amount has been credited.
 */
export async function creditRewardSpin(userId: string, rewardId: unknown, winAmount: number): Promise<{ win: number; rewardId: Types.ObjectId } | null> {
  if (typeof rewardId !== "string" || !Types.ObjectId.isValid(rewardId)) return null;
  const reward = await PlayerReward.findOne({ _id: rewardId, userId, status: "active" });
  if (!reward) return null;
  const left = cents(reward.amount - reward.paid);
  const win = cents(Math.max(0, Math.min(winAmount, left)));
  // Conditional on `paid` not having moved, so two requests at once can't both credit the same cents.
  const updated = await PlayerReward.findOneAndUpdate(
    { _id: reward._id, status: "active", paid: reward.paid },
    [
      {
        $set: {
          paid: { $round: [{ $add: ["$paid", win] }, 2] },
          status: { $cond: [{ $gte: [{ $add: ["$paid", win, 0.001] }, "$amount"] }, "paid", "active"] },
          paidAt: { $cond: [{ $gte: [{ $add: ["$paid", win, 0.001] }, "$amount"] }, "$$NOW", null] },
        },
      },
    ],
    { new: true }
  );
  if (!updated) return null;
  // Fully paid now: the "get back" part (amount − keep) moves from the vendor's benchmark pool to its
  // house hold pool — the player then plays completely normally (services/houseHold.ts rewardGetBack).
  if (updated.status === "paid" && updated.keepAmount !== null && updated.keepAmount !== undefined) {
    await rewardGetBack(updated.vendorId ?? null, updated.amount - updated.keepAmount);
  }
  return { win, rewardId: reward._id };
}

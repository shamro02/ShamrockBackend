import { Schema, model, Document, Types } from "mongoose";
import { recordPoolBet } from "../services/jackpot";
import { playerVendorId } from "../services/vendorAccess";
import { feedTier } from "../gameTiers";
import { recordRankSpin } from "../services/rankPoints";

export interface ISpinHistory extends Document {
  userId: Types.ObjectId;
  /** The player's Vendor when the spin was played (null = none) — each Vendor's pool is summed from
   * this, so it stays right even if the player is moved to another Vendor later. Filled in by the
   * pre-save hook below, so the game routes don't have to. */
  vendorId: Types.ObjectId | null;
  gameId: string;
  betAmount: number;
  winAmount: number;
  reelSymbols: string[][];
  balanceAfter: number;
  tier: string | null;
  forced: boolean;
  forcedOutcomeId: Types.ObjectId | null;
  /** A Player Reward's free spin (models/PlayerReward.ts) — its win was the admin's reward, so the
   * Vendor Pools count it as "Rewards", not as a game win. Null for every normal spin. */
  rewardId: Types.ObjectId | null;
  createdAt: Date;
}

const spinHistorySchema = new Schema<ISpinHistory>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  vendorId: { type: Schema.Types.ObjectId, ref: "User", default: undefined },
  gameId: { type: String, required: true },
  betAmount: { type: Number, required: true },
  winAmount: { type: Number, required: true },
  reelSymbols: { type: [[String]], required: true },
  balanceAfter: { type: Number, required: true },
  tier: { type: String, enum: ["BIG WIN", "MEGA WIN", "JACKPOT", null], default: null },
  forced: { type: Boolean, required: true, default: false },
  forcedOutcomeId: { type: Schema.Types.ObjectId, ref: "ForcedOutcome", default: null },
  rewardId: { type: Schema.Types.ObjectId, ref: "PlayerReward", default: null },
  createdAt: { type: Date, default: () => new Date(), index: true },
});

// Every recorded spin on a pool game feeds the shared jackpot pool — hooked here once rather
// than in each game's /spin-log route. Only fires on create (isNew), never on later updates.
spinHistorySchema.index({ vendorId: 1, createdAt: -1 });
// home page Leaderboard: each player's biggest win (controllers/leaderboardController.ts)
spinHistorySchema.index({ userId: 1, winAmount: -1 });

spinHistorySchema.pre("save", async function () {
  this.$locals.isNewSpin = this.isNew;
  if (this.isNew && this.vendorId === undefined) {
    this.vendorId = await playerVendorId(this.userId);
  }
  // Big / Mega win label for the Live Feed (paid spins), the same rule for every game.
  if (this.isNew) this.tier = feedTier(this.betAmount, this.winAmount, this.tier);
});
spinHistorySchema.post("save", function (doc) {
  if (!doc.$locals.isNewSpin) return;
  recordPoolBet(doc.gameId, doc.betAmount);
  // ranking: Rank Points for this spin (services/rankPoints.ts — skips forced / reward spins)
  recordRankSpin(doc);
});

export const SpinHistory = model<ISpinHistory>("SpinHistory", spinHistorySchema);

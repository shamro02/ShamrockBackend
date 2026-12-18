import { Schema, model, Document, Types } from "mongoose";
import { keyOfUserIdFilter, watchSchema } from "../services/fastSpinWatch";

/**
 * pending   → created by the Super Admin, waiting for the player's next spin (no expiry).
 * active    → a game has started paying it as a free spins round (claimed); `paid` grows with each
 *             reward spin. A round cut short (page reload) is finished on the next claim.
 * paid      → the player has received the whole amount.
 * cancelled → cancelled by the Super Admin before it was used.
 */
export type PlayerRewardStatus = "pending" | "active" | "paid" | "cancelled";

/**
 * A one-time reward the Super Admin gives a player: on the player's very next spin (in any game that
 * supports rewards) free spins land, and their symbol wins add up to exactly `amount` (money, not x
 * of the bet). The server credits reward spins only up to `amount` (services/playerRewards.ts).
 */
export interface IPlayerReward extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  /** The player's Vendor when the reward was made (Vendor Pools: "Rewards"). */
  vendorId: Types.ObjectId | null;
  amount: number;
  /** How much of it the player keeps: once it's paid, the rest (amount − keep) is lost back at a low
   * RTP (services/playerRecovery.ts). null = no recovery, they keep it all. */
  keepAmount: number | null;
  /** Credited so far (a boost: the player's net gain so far). */
  paid: number;
  /** Delivered by a boost (services/rewardBoost.ts): the player's slot games play at this RTP % until
   * they've gained the amount. null = an older reward, paid by a free-spins round. */
  boostRtp: number | null;
  /** A boost: how often (%) the wins it gives come as free-spins rounds (null: the default). */
  freeSpinsPercent: number | null;
  note: string | null;
  status: PlayerRewardStatus;
  /** The game that paid (or is paying) it. */
  gameId: string | null;
  createdBy: Types.ObjectId;
  claimedAt: Date | null;
  paidAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const playerRewardSchema = new Schema<IPlayerReward>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    vendorId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    amount: { type: Number, required: true },
    keepAmount: { type: Number, default: null },
    paid: { type: Number, required: true, default: 0 },
    boostRtp: { type: Number, default: null },
    freeSpinsPercent: { type: Number, default: null },
    note: { type: String, default: null, trim: true, maxlength: 200 },
    status: { type: String, enum: ["pending", "active", "paid", "cancelled"], required: true, default: "pending" },
    gameId: { type: String, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    claimedAt: { type: Date, default: null },
    paidAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
  },
  { timestamps: true }
);

playerRewardSchema.index({ userId: 1, status: 1, createdAt: 1 });

// a reward or recovery changes how a player's spins play: fast spins drop what they kept (services/fastSpinWatch.ts)
watchSchema(playerRewardSchema, {
  area: "extras",
  keyOfFilter: keyOfUserIdFilter,
  keyOfDoc: (doc) => (doc.userId ? String(doc.userId) : null),
});

export const PlayerReward = model<IPlayerReward>("PlayerReward", playerRewardSchema);

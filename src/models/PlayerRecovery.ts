import { Schema, model, Document, Types } from "mongoose";
import { keyOfUserIdFilter, watchSchema } from "../services/fastSpinWatch";

/**
 * A player losing back a Player Reward (services/playerRecovery.ts). When a reward with a "keep"
 * amount is fully paid, the rest of it (amount − keep) is added to `left`; from then on the player's
 * games play at a low RTP until their net losses (bets − wins) have brought `left` to 0 — then they
 * play normally again. One per player (a second reward adds to it). Dropped after a long time without
 * playing (RECOVERY_IDLE_DAYS).
 */
export interface IPlayerRecovery extends Document {
  userId: Types.ObjectId;
  /** Still to lose back. */
  left: number;
  /** Everything added to it so far (for the admin page). */
  total: number;
  startedAt: Date;
  /** Last spin (or when it started) — for the idle expiry. */
  lastSpinAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const playerRecoverySchema = new Schema<IPlayerRecovery>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    left: { type: Number, required: true, default: 0 },
    total: { type: Number, required: true, default: 0 },
    startedAt: { type: Date, required: true },
    lastSpinAt: { type: Date, required: true },
  },
  { timestamps: true }
);

// a reward or recovery changes how a player's spins play: fast spins drop what they kept (services/fastSpinWatch.ts)
watchSchema(playerRecoverySchema, {
  area: "extras",
  keyOfFilter: keyOfUserIdFilter,
  keyOfDoc: (doc) => (doc.userId ? String(doc.userId) : null),
});

export const PlayerRecovery = model<IPlayerRecovery>("PlayerRecovery", playerRecoverySchema);

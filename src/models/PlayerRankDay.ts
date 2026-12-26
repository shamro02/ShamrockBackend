import { Schema, model, Document, Types } from "mongoose";

/**
 * Rank Points (RP) a player earned on one day (UTC, "YYYY-MM-DD") — the building block of the
 * ranking (services/rankPoints.ts). Weekly / monthly / all-time scores are sums of these days, and a
 * player is always ranked among their CURRENT Vendor's players (controllers/leaderboardController.ts).
 *
 *   wagerRp  — 1 RP per $1 bet (spins + Tiger Strike), capped per day (DAILY_WAGER_RP_CAP)
 *   bonusRp  — big-multiplier and win-tier bonuses
 *   dailyRp  — daily bonus collected
 *   played   — played that day (spin or Tiger Strike) → the "active day" bonus
 */
export interface IPlayerRankDay extends Document {
  userId: Types.ObjectId;
  day: string;
  wagerRp: number;
  bonusRp: number;
  dailyRp: number;
  played: boolean;
  wagered: number;
  spins: number;
  bestMultiplier: number;
  updatedAt: Date;
}

const playerRankDaySchema = new Schema<IPlayerRankDay>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    day: { type: String, required: true },
    wagerRp: { type: Number, default: 0 },
    bonusRp: { type: Number, default: 0 },
    dailyRp: { type: Number, default: 0 },
    played: { type: Boolean, default: false },
    wagered: { type: Number, default: 0 },
    spins: { type: Number, default: 0 },
    bestMultiplier: { type: Number, default: 0 },
  },
  { timestamps: { createdAt: false, updatedAt: true } }
);
playerRankDaySchema.index({ userId: 1, day: 1 }, { unique: true });
playerRankDaySchema.index({ day: 1 });

export const PlayerRankDay = model<IPlayerRankDay>("PlayerRankDay", playerRankDaySchema);

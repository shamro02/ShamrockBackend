import { Schema, model, Document, Types } from "mongoose";
import type { DailyBonusKind } from "./User";

/** One finished daily bonus round — who played, when they opened it and collected it, what they
 * picked and won, how many "try again" boxes they hit, and the whole revealed board. */
export interface IDailyBonusClaim extends Document {
  userId: Types.ObjectId;
  /** Name at the time, so the record still reads correctly after an account is purged. */
  username: string | null;
  /** When the round started (the first box was picked). */
  openedAt: Date;
  /** When the round ended and the prize was paid — the 24h wait counts from here. */
  claimedAt: Date;
  pickedIndex: number;
  kind: DailyBonusKind;
  amount: number;
  retries: number;
  balanceAfter: number;
  board: { kind: DailyBonusKind; amount: number }[];
}

const dailyBonusClaimSchema = new Schema<IDailyBonusClaim>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  username: { type: String, default: null },
  openedAt: { type: Date, required: true },
  claimedAt: { type: Date, required: true },
  pickedIndex: { type: Number, required: true },
  kind: { type: String, enum: ["prize", "empty", "retry"], required: true },
  amount: { type: Number, required: true },
  retries: { type: Number, required: true, default: 0 },
  balanceAfter: { type: Number, required: true },
  board: {
    type: [{ _id: false, kind: { type: String, enum: ["prize", "empty", "retry"], required: true }, amount: { type: Number, required: true } }],
    default: [],
  },
});

dailyBonusClaimSchema.index({ userId: 1, claimedAt: -1 });
dailyBonusClaimSchema.index({ claimedAt: -1 });

export const DailyBonusClaim = model<IDailyBonusClaim>("DailyBonusClaim", dailyBonusClaimSchema);

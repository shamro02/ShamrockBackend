import { Schema, model, Document } from "mongoose";

/**
 * One finished phase of a Vendor's Game Hold cycle (services/houseHold.ts): a stage's collect or
 * release, with how the hold moved and what was bet / won meanwhile. Written when the phase ends
 * (its amount reached — `done`), or when the Super Admin restarted the cycle part-way (`restart`).
 * Read by the Hold Report page (routes/admin/holdReport.ts).
 */
export interface IHoldCycleLog extends Document {
  vendorKey: string;
  /** 1-4 */
  stage: number;
  phase: "collect" | "pay";
  /** The stage's amount for this phase (collect or release). */
  amount: number;
  /** The hold (bets − wins) when the phase started / ended. */
  startHold: number;
  endHold: number;
  /** A release: what moved to the house hold pool when it was done (the segment's %, taken out of
   * endHold right after). (Before segments: a collect's Vendor share.) */
  vendorShare: number;
  /** A collect: what the house hold pool topped up for a release bigger than the benchmark pool. */
  returnedToHold: number;
  /** Bet and won by the Vendor's players during the phase (null for phases started before tracking). */
  wagered: number | null;
  won: number | null;
  startedAt: Date | null;
  endedAt: Date;
  endedBy: "done" | "restart";
}

const holdCycleLogSchema = new Schema<IHoldCycleLog>({
  vendorKey: { type: String, required: true },
  stage: { type: Number, required: true },
  phase: { type: String, enum: ["collect", "pay"], required: true },
  amount: { type: Number, required: true },
  startHold: { type: Number, required: true },
  endHold: { type: Number, required: true },
  vendorShare: { type: Number, default: 0 },
  returnedToHold: { type: Number, default: 0 },
  wagered: { type: Number, default: null },
  won: { type: Number, default: null },
  startedAt: { type: Date, default: null },
  endedAt: { type: Date, required: true },
  endedBy: { type: String, enum: ["done", "restart"], required: true, default: "done" },
});

holdCycleLogSchema.index({ vendorKey: 1, endedAt: -1 });

export const HoldCycleLog = model<IHoldCycleLog>("HoldCycleLog", holdCycleLogSchema);

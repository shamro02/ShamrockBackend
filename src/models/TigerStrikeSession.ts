import { Schema, model, Document, Types } from "mongoose";

export type TigerStrikeSessionStatus = "active" | "closed";
/** exit = player left via the game UI; idle = the in-game "still playing?" countdown ran out;
 * timeout = server stopped hearing from the client (tab closed, crash, lost connection);
 * replaced = the player opened the game again elsewhere while this one was still open. */
export type TigerStrikeSessionCloseReason = "exit" | "idle" | "timeout" | "replaced";

export interface TigerStrikeSpeciesTotals {
  hits: number;
  kills: number;
  wagered: number;
  won: number;
}

/**
 * One visit to Tiger Strike — from entering to leaving. Replaces one-document-per-bullet: each
 * batch of hits just $inc's these running totals, so the whole visit is a single document no
 * matter how many shots it has.
 */
export interface ITigerStrikeSession extends Document {
  userId: Types.ObjectId;
  /** The player's Vendor when the visit started (null = none) — its pool and its Tiger Strike settings. */
  vendorId: Types.ObjectId | null;
  gameId: string;
  status: TigerStrikeSessionStatus;
  closeReason: TigerStrikeSessionCloseReason | null;
  startBalance: number;
  endBalance: number | null;
  hits: number;
  kills: number;
  wagered: number;
  won: number;
  /** speciesId -> running totals for that creature within this session. */
  species: Record<string, TigerStrikeSpeciesTotals>;
  /** The laser (games/TigerStrike/config.ts LASER_SHARE): hits counted toward the next free shot, and the
   * money saved for it. Both move on to the player's next visit. */
  laserCharge: number;
  laserFund: number;
  lastActivityAt: Date;
  startedAt: Date;
  endedAt: Date | null;
}

const tigerStrikeSessionSchema = new Schema<ITigerStrikeSession>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  vendorId: { type: Schema.Types.ObjectId, ref: "User", default: undefined },
  gameId: { type: String, required: true },
  status: { type: String, enum: ["active", "closed"], required: true, default: "active" },
  closeReason: { type: String, enum: ["exit", "idle", "timeout", "replaced", null], default: null },
  startBalance: { type: Number, required: true },
  endBalance: { type: Number, default: null },
  hits: { type: Number, required: true, default: 0 },
  kills: { type: Number, required: true, default: 0 },
  wagered: { type: Number, required: true, default: 0 },
  won: { type: Number, required: true, default: 0 },
  species: { type: Schema.Types.Mixed, default: {} },
  laserCharge: { type: Number, default: 0 },
  laserFund: { type: Number, default: 0 },
  lastActivityAt: { type: Date, required: true, default: () => new Date() },
  startedAt: { type: Date, required: true, default: () => new Date(), index: true },
  endedAt: { type: Date, default: null },
});

tigerStrikeSessionSchema.index({ userId: 1, status: 1 });
tigerStrikeSessionSchema.index({ vendorId: 1, startedAt: -1 });
tigerStrikeSessionSchema.index({ status: 1, lastActivityAt: 1 });

export const TigerStrikeSession = model<ITigerStrikeSession>("TigerStrikeSession", tigerStrikeSessionSchema);

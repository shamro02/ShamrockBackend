import { Schema, model, Document, Types } from "mongoose";

/** Why a visit ended: the page closed (left) · moved to another game (switched) · the page stopped
 * answering (timeout: phone killed the tab, connection lost) · the server restarted (restart). */
export type VisitExitReason = "left" | "switched" | "timeout" | "restart";

/**
 * One player's visit to one game: from opening the game page to leaving it — the Live Feed's
 * "Started game" / "Exited game" rows (services/gameVisits.ts). Written from the in-game tracking
 * (realtime/inGame.ts), so it needs nothing from the game pages themselves.
 */
export interface IGameVisit extends Document {
  userId: Types.ObjectId;
  /** The player's Vendor at the time (null = none). */
  vendorId: Types.ObjectId | null;
  gameId: string;
  enteredAt: Date;
  /** Null while the player is still in the game. */
  exitedAt: Date | null;
  exitReason: VisitExitReason | null;
}

const gameVisitSchema = new Schema<IGameVisit>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  vendorId: { type: Schema.Types.ObjectId, ref: "User", default: null },
  gameId: { type: String, required: true },
  enteredAt: { type: Date, required: true },
  exitedAt: { type: Date, default: null },
  exitReason: { type: String, enum: ["left", "switched", "timeout", "restart", null], default: null },
});

gameVisitSchema.index({ enteredAt: -1 });
gameVisitSchema.index({ userId: 1, enteredAt: -1 });
gameVisitSchema.index({ exitedAt: 1 });

export const GameVisit = model<IGameVisit>("GameVisit", gameVisitSchema);

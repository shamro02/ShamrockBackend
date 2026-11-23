import { Schema, model, Document } from "mongoose";

/**
 * One Vendor's house hold for one game (services/houseHold.ts). Every paid spin of the Vendor's
 * players adds its bet × the game's RTP % to `payable`; every win takes from it. A player can never
 * win more than `payable` (the server caps the credited win, the games re-roll outcomes that would
 * pay more), so each Vendor's games pay only out of what that Vendor's own players put in, and the
 * house always keeps its (100 − RTP) % cut. Player Rewards (the admin's gifts) don't touch it.
 *
 * vendorKey is the Vendor's id, or "none" for players without a Vendor.
 */
export interface IVendorGameHold extends Document {
  vendorKey: string;
  gameId: string;
  /** What players may still win (can go below 0 after an RTP change; then nothing pays until it's back). */
  payable: number;
  /** Totals since the hold started (non-reward spins). */
  wagered: number;
  won: number;
  /** Game Hold mode (models/GameHoldSetting.ts): collecting up to the max, or paying back down to the min. */
  phase: "collect" | "pay";
  createdAt: Date;
  updatedAt: Date;
}

const vendorGameHoldSchema = new Schema<IVendorGameHold>(
  {
    vendorKey: { type: String, required: true },
    gameId: { type: String, required: true },
    payable: { type: Number, required: true, default: 0 },
    wagered: { type: Number, required: true, default: 0 },
    won: { type: Number, required: true, default: 0 },
    phase: { type: String, enum: ["collect", "pay"], default: "collect" },
  },
  { timestamps: true }
);

vendorGameHoldSchema.index({ vendorKey: 1, gameId: 1 }, { unique: true });

export const VendorGameHold = model<IVendorGameHold>("VendorGameHold", vendorGameHoldSchema);

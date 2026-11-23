import { Schema, model, Document } from "mongoose";

/**
 * The Super Admin's "Game Hold" setting for one game (dashboard → Game Hold), the same for every
 * Vendor — each Vendor's own house hold for the game follows it (services/houseHold.ts).
 *
 *  - normal (enabled = false): the game plays its own RTP; wins are only capped at the Vendor's hold.
 *  - hold (enabled = true): the Vendor's hold for the game is its players' bets − wins. The game
 *    *collects* (plays near rtpMin %) until the hold reaches maxAmount, then *pays back* (plays near
 *    rtpMax %, a spin never winning more than PAY_SPIN_CAP_PERCENT of the hold) until the hold is
 *    down to minAmount, then collects again. rtpMin must be below 100 and rtpMax above 100, or the
 *    hold could never go up / come down.
 */
export interface IGameHoldSetting extends Document {
  gameId: string;
  enabled: boolean;
  minAmount: number;
  maxAmount: number;
  rtpMin: number;
  rtpMax: number;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const gameHoldSettingSchema = new Schema<IGameHoldSetting>(
  {
    gameId: { type: String, required: true, unique: true },
    enabled: { type: Boolean, required: true, default: false },
    minAmount: { type: Number, required: true, default: 20 },
    maxAmount: { type: Number, required: true, default: 1000 },
    rtpMin: { type: Number, required: true, default: 40 },
    rtpMax: { type: Number, required: true, default: 120 },
    updatedBy: { type: String, default: null },
  },
  { timestamps: true }
);

export const GameHoldSetting = model<IGameHoldSetting>("GameHoldSetting", gameHoldSettingSchema);

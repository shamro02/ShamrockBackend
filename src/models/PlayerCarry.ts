import { Schema, model } from "mongoose";

/**
 * What a player's last round of a game left for their next one (Ultimate Keno: the bonus each
 * card has waiting). Written by services/gameRounds.ts with the round that leaves it.
 */
export interface IPlayerCarry {
  /** `${userId}:${gameId}` */
  _id: string;
  /** null: nothing waiting. */
  data: unknown;
  /** When the round that left it was played: an older round finished late never replaces a newer one's. */
  at: Date;
}

const playerCarrySchema = new Schema<IPlayerCarry>(
  {
    _id: { type: String, required: true },
    data: { type: Schema.Types.Mixed, default: null },
    at: { type: Date, required: true },
  },
  { minimize: false }
);

export const PlayerCarry = model<IPlayerCarry>("PlayerCarry", playerCarrySchema);

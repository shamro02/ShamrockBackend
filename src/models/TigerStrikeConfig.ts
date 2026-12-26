import { Schema, model, Document } from "mongoose";

export interface ITigerStrikeConfig extends Document {
  gameId: string;
  rtpPercent: number;
  /** speciesId -> admin-set multiplier. Species missing here fall back to TIGER_STRIKE_SPECIES defaults. */
  speciesMultipliers: Map<string, number>;
  createdAt: Date;
  updatedAt: Date;
}

const tigerStrikeConfigSchema = new Schema<ITigerStrikeConfig>(
  {
    gameId: { type: String, required: true, unique: true },
    rtpPercent: { type: Number, required: true },
    speciesMultipliers: { type: Map, of: Number, default: {} },
  },
  { timestamps: true }
);

export const TigerStrikeConfig = model<ITigerStrikeConfig>("TigerStrikeConfig", tigerStrikeConfigSchema);

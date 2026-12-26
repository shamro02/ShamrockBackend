import { Schema, model, Document, Types } from "mongoose";

/**
 * A Vendor's own RTP settings for one game — the admin's per-Vendor override of the game's shared
 * config (models/ClientRtpConfig.ts). Same shape as the shared one: table 1, table 2 and the toggle
 * that picks which one this Vendor's players get. A Vendor with no document for a game plays the
 * shared settings; "Back to default" deletes the document.
 *
 * gameId is the same id as ClientRtpConfig's ("crazy-7", "keno", ...) plus "tiger-strike", whose
 * `config` is { rtpPercent, speciesMultipliers } (Tiger Strike has no table 2).
 */
export interface IVendorRtpConfig extends Document {
  vendorId: Types.ObjectId;
  gameId: string;
  config: Record<string, unknown> | null;
  altConfig: Record<string, unknown> | null;
  useAlt: boolean;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const vendorRtpConfigSchema = new Schema<IVendorRtpConfig>(
  {
    vendorId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    gameId: { type: String, required: true },
    config: { type: Schema.Types.Mixed, default: null },
    altConfig: { type: Schema.Types.Mixed, default: null },
    useAlt: { type: Boolean, default: false },
    updatedBy: { type: String, default: null },
  },
  { timestamps: true, minimize: false }
);

vendorRtpConfigSchema.index({ vendorId: 1, gameId: 1 }, { unique: true });

export const VendorRtpConfig = model<IVendorRtpConfig>("VendorRtpConfig", vendorRtpConfigSchema);

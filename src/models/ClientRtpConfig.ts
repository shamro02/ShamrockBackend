import { Schema, model, Document } from "mongoose";

/**
 * The admin-saved RTP config for a game whose spins resolve in the browser. The server never
 * reads or interprets `config` — it only stores what the admin page saved and hands it back to
 * the game when it loads, which validates it and applies its own house rules (see the frontEnd's
 * games/<Game>/api.ts). One document per game.
 */
export interface IClientRtpConfig extends Document {
  gameId: string;
  /** Table 1 — the standard odds. Null if only table 2 has been saved so far. */
  config: Record<string, unknown> | null;
  /** Table 2 — the alternate odds (more wins, fewer losses, more free spins; same target RTP). */
  altConfig: Record<string, unknown> | null;
  /** The admin's toggle: true = every player's game plays table 2, false = table 1. */
  useAlt: boolean;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const clientRtpConfigSchema = new Schema<IClientRtpConfig>(
  {
    gameId: { type: String, required: true, unique: true },
    config: { type: Schema.Types.Mixed, default: null },
    altConfig: { type: Schema.Types.Mixed, default: null },
    useAlt: { type: Boolean, default: false },
    updatedBy: { type: String, default: null },
  },
  { timestamps: true, minimize: false }
);

export const ClientRtpConfig = model<IClientRtpConfig>("ClientRtpConfig", clientRtpConfigSchema);

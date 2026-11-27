import { Schema, model, Document } from "mongoose";

/**
 * The admin's "General RTP" page settings (one document, key "general"): the overall RTP target
 * for the whole casino, the window of real betting used to weight each game, and the games the
 * admin pinned by hand (the Balance button leaves those alone). Each game's own target still lives
 * in its ClientRtpConfig — this only remembers the page's own choices.
 */
export interface IGeneralRtpSetting extends Document {
  key: string;
  targetRtpPercent: number;
  windowDays: number;
  locked: string[];
  /** True: the overall target is fixed (Balance moves games to it). False: it follows the games. */
  generalLocked: boolean;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const generalRtpSettingSchema = new Schema<IGeneralRtpSetting>(
  {
    key: { type: String, required: true, unique: true, default: "general" },
    targetRtpPercent: { type: Number, default: 75 },
    windowDays: { type: Number, default: 30 },
    locked: { type: [String], default: [] },
    generalLocked: { type: Boolean, default: true },
    updatedBy: { type: String, default: null },
  },
  { timestamps: true }
);

export const GeneralRtpSetting = model<IGeneralRtpSetting>("GeneralRtpSetting", generalRtpSettingSchema);

import { Schema, model, Document } from "mongoose";

/**
 * The home page's background picture, uploaded by the Super Admin (dashboard → Overview → "Home page
 * background"). One document (key "home"); none = the frontend's built-in picture. Kept in its own
 * collection so the frequent site-switch reads (SiteProtection) never load the image bytes.
 */
export interface IHomeBackground extends Document {
  key: string;
  /** the WebP file itself */
  data: Buffer;
  width: number;
  height: number;
  /** bytes */
  size: number;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const homeBackgroundSchema = new Schema<IHomeBackground>(
  {
    key: { type: String, required: true, unique: true, default: "home" },
    data: { type: Buffer, required: true },
    width: { type: Number, required: true },
    height: { type: Number, required: true },
    size: { type: Number, required: true },
    updatedBy: { type: String, default: null },
  },
  { timestamps: true }
);

export const HomeBackground = model<IHomeBackground>("HomeBackground", homeBackgroundSchema);

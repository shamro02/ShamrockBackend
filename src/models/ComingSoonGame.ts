import { Schema, model, Document } from "mongoose";

export const COMING_SOON_CATEGORIES = ["slots", "keno", "fishing"] as const;
export type ComingSoonCategory = (typeof COMING_SOON_CATEGORIES)[number];

/**
 * A "Coming soon" lobby card the Super Admin added on Games On/Off (name + picture) — shown after the
 * built-in cards. The picture is the finished tall card (made in the dashboard), stored here and
 * served by GET /api/lobby/coming-soon/:slug/image. Deleting it removes the card everywhere.
 */
export interface IComingSoonGame extends Document {
  /** "cs-<name>-<random>": never the same as a built-in game's slug. */
  slug: string;
  name: string;
  category: ComingSoonCategory;
  /** the card picture itself */
  data: Buffer;
  /** "image/webp" or "image/jpeg" */
  mime: string;
  size: number;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const comingSoonGameSchema = new Schema<IComingSoonGame>(
  {
    slug: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    category: { type: String, enum: COMING_SOON_CATEGORIES, required: true },
    data: { type: Buffer, required: true },
    mime: { type: String, required: true },
    size: { type: Number, required: true },
    createdBy: { type: String, default: null },
  },
  { timestamps: true }
);

export const ComingSoonGame = model<IComingSoonGame>("ComingSoonGame", comingSoonGameSchema);

import { Schema, model, Document } from "mongoose";

/**
 * Site-wide page protection (one document, key "site"), switched by the Super Admin on the
 * dashboard's Overview page.
 *
 * inspectLock: on the home page and every game, block the right-click menu and the browser's
 * developer-tools / view-source / save-page shortcuts. It only deters casual visitors (the browser
 * menu can still open the tools) — the games' results and money are decided on the server anyway.
 */
export interface ISiteProtection extends Document {
  key: string;
  inspectLock: boolean;
  /** Maintenance mode: players see a "we'll be back soon" page and can't play or log in. */
  maintenance: boolean;
  /** Optional text shown on the maintenance page (empty = the default text). */
  maintenanceMessage: string;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const siteProtectionSchema = new Schema<ISiteProtection>(
  {
    key: { type: String, required: true, unique: true, default: "site" },
    // off until the Super Admin switches it on
    inspectLock: { type: Boolean, default: false },
    maintenance: { type: Boolean, default: false },
    maintenanceMessage: { type: String, default: "", maxlength: 300 },
    updatedBy: { type: String, default: null },
  },
  { timestamps: true }
);

export const SiteProtection = model<ISiteProtection>("SiteProtection", siteProtectionSchema);

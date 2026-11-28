import { Schema, model, Document, Types } from "mongoose";

/**
 * A Vendor's message to its own players — shown in the home page's megaphone popup. Only the
 * players of `vendorId` ever receive it (controllers/announcementsController.ts).
 *
 * `contentAt` is when it was posted or its text last edited: a player who read it before that sees
 * it as unread again ("Updated"). `editedAt` is set once it has been edited at least once.
 */
export interface IAnnouncement extends Document {
  vendorId: Types.ObjectId;
  title: string;
  message: string;
  createdBy: Types.ObjectId;
  contentAt: Date;
  editedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export const ANNOUNCEMENT_TITLE_MAX = 100;
export const ANNOUNCEMENT_MESSAGE_MAX = 2000;

const announcementSchema = new Schema<IAnnouncement>(
  {
    vendorId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: ANNOUNCEMENT_TITLE_MAX },
    message: { type: String, required: true, trim: true, maxlength: ANNOUNCEMENT_MESSAGE_MAX },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    contentAt: { type: Date, required: true, default: () => new Date() },
    editedAt: { type: Date, default: null },
  },
  { timestamps: true }
);
announcementSchema.index({ vendorId: 1, createdAt: -1 });

export const Announcement = model<IAnnouncement>("Announcement", announcementSchema);

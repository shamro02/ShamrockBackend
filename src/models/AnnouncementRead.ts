import { Schema, model, Document, Types } from "mongoose";

/**
 * A player has read an announcement, at `readAt`. Unread = no record, or `readAt` older than the
 * announcement's `contentAt` (it was edited since). One record per player per announcement.
 */
export interface IAnnouncementRead extends Document {
  userId: Types.ObjectId;
  announcementId: Types.ObjectId;
  readAt: Date;
  /** the player pressed "Clear": never shown to this player again (even if later edited) */
  cleared: boolean;
}

const announcementReadSchema = new Schema<IAnnouncementRead>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  announcementId: { type: Schema.Types.ObjectId, ref: "Announcement", required: true, index: true },
  readAt: { type: Date, required: true },
  cleared: { type: Boolean, default: false },
});
announcementReadSchema.index({ userId: 1, announcementId: 1 }, { unique: true });

export const AnnouncementRead = model<IAnnouncementRead>("AnnouncementRead", announcementReadSchema);

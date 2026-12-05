import { Schema, model } from "mongoose";

/**
 * Usernames of accounts that were purged (removed from the database for good). A username is never
 * given out again — not to a new player, vendor, distributor or anyone — so it always means one
 * person, in reports and on the dashboard. Stored lower-case (usernames are unique in any letter case).
 */
const retiredUsernameSchema = new Schema({
  username: { type: String, required: true, unique: true },
  retiredAt: { type: Date, default: () => new Date() },
});

export const RetiredUsername = model("RetiredUsername", retiredUsernameSchema);

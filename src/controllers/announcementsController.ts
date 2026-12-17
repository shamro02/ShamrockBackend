import { Request, Response } from "express";
import { Types } from "mongoose";
import { Announcement, ANNOUNCEMENT_MESSAGE_MAX, ANNOUNCEMENT_TITLE_MAX } from "../models/Announcement";
import { AnnouncementRead } from "../models/AnnouncementRead";
import { User } from "../models/User";
import { emitAnnouncementsEvent } from "../realtime/eventBus";

/**
 * Announcements: a Vendor's messages to ITS OWN players (home page → megaphone).
 *
 *   Dashboard (routes/adminRoutes.ts):
 *     - a Vendor lists / creates / edits / deletes only its own (vendorId = itself);
 *     - the Super Admin sees every Vendor's, read-only (players are their Vendor's to manage).
 *   Player (routes/userRoutes.ts):
 *     - only announcements of the player's own Vendor — never another Vendor's; none without one;
 *     - unread = never read, or read before its last edit (contentAt).
 */

const isId = (v: unknown): v is string => typeof v === "string" && Types.ObjectId.isValid(v);

/** Trimmed title + message, or an error message. */
function readBody(body: unknown): { title: string; message: string } | { error: string } {
  const b = (body ?? {}) as { title?: unknown; message?: unknown };
  const title = typeof b.title === "string" ? b.title.trim() : "";
  const message = typeof b.message === "string" ? b.message.trim() : "";
  if (!title) return { error: "Enter a title" };
  if (!message) return { error: "Enter a message" };
  if (title.length > ANNOUNCEMENT_TITLE_MAX) return { error: `Title is too long (max ${ANNOUNCEMENT_TITLE_MAX} characters)` };
  if (message.length > ANNOUNCEMENT_MESSAGE_MAX) return { error: `Message is too long (max ${ANNOUNCEMENT_MESSAGE_MAX} characters)` };
  return { title, message };
}

type Doc = { _id: unknown; vendorId: unknown; title: string; message: string; createdAt: Date; editedAt: Date | null; contentAt: Date };

const publicItem = (a: Doc) => ({
  id: String(a._id),
  title: a.title,
  message: a.message,
  createdAt: a.createdAt.toISOString(),
  editedAt: a.editedAt ? a.editedAt.toISOString() : null,
});

/* ------------------------------- dashboard ------------------------------- */

/** GET /api/admin/announcements — a Vendor: its own; the Super Admin: everyone's (with the Vendor). */
export async function listAnnouncements(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  // a vendor: its own · a distributor / sub-distributor: those of the vendors under it · admin: all
  const filter =
    staff.role === "vendor"
      ? { vendorId: new Types.ObjectId(staff.userId) }
      : staff.role === "admin"
        ? {}
        : { vendorId: { $in: staff.vendorIds ?? [] } };
  const docs = await Announcement.find(filter).sort({ createdAt: -1 }).limit(500).lean();
  let vendorNames = new Map<string, string>();
  if (staff.role !== "vendor" && docs.length) {
    const vendors = await User.find({ _id: { $in: [...new Set(docs.map((d) => String(d.vendorId)))] } }).select("username").lean();
    vendorNames = new Map(vendors.map((v) => [String(v._id), v.username]));
  }
  // how many of the Vendor's players have read each one (since its last edit)
  const ids = docs.map((d) => d._id);
  const reads = ids.length
    ? await AnnouncementRead.aggregate<{ _id: Types.ObjectId; readAt: Date[] }>([
        { $match: { announcementId: { $in: ids } } },
        { $group: { _id: "$announcementId", readAt: { $push: "$readAt" } } },
      ])
    : [];
  const readMap = new Map(reads.map((r) => [String(r._id), r.readAt]));
  res.json({
    readOnly: staff.role !== "vendor",
    announcements: docs.map((d) => ({
      ...publicItem(d),
      vendorUsername: staff.role !== "vendor" ? vendorNames.get(String(d.vendorId)) ?? "(deleted vendor)" : undefined,
      readCount: (readMap.get(String(d._id)) ?? []).filter((t) => t >= d.contentAt).length,
    })),
  });
}

/** POST /api/admin/announcements — Vendor only (requireVendorAccess). */
export async function createAnnouncement(req: Request, res: Response): Promise<void> {
  const body = readBody(req.body);
  if ("error" in body) {
    res.status(400).json({ error: body.error });
    return;
  }
  const now = new Date();
  const doc = await Announcement.create({
    vendorId: new Types.ObjectId(req.staff!.userId),
    createdBy: new Types.ObjectId(req.staff!.userId),
    title: body.title,
    message: body.message,
    contentAt: now,
  });
  res.status(201).json({ announcement: { ...publicItem(doc.toObject()), readCount: 0 } });
  emitAnnouncementsEvent(req.staff!.userId);
}

/** PUT /api/admin/announcements/:id — Vendor only, its own. Editing makes it unread again. */
export async function updateAnnouncement(req: Request, res: Response): Promise<void> {
  if (!isId(req.params.id)) {
    res.status(400).json({ error: "Invalid announcement" });
    return;
  }
  const body = readBody(req.body);
  if ("error" in body) {
    res.status(400).json({ error: body.error });
    return;
  }
  const now = new Date();
  const doc = await Announcement.findOneAndUpdate(
    { _id: req.params.id, vendorId: new Types.ObjectId(req.staff!.userId) },
    { $set: { title: body.title, message: body.message, contentAt: now, editedAt: now } },
    { new: true }
  ).lean();
  if (!doc) {
    res.status(404).json({ error: "Announcement not found" });
    return;
  }
  res.json({ announcement: { ...publicItem(doc), readCount: 0 } });
  emitAnnouncementsEvent(req.staff!.userId);
}

/** DELETE /api/admin/announcements/:id — Vendor only, its own. Gone from players' popups at once. */
export async function deleteAnnouncement(req: Request, res: Response): Promise<void> {
  if (!isId(req.params.id)) {
    res.status(400).json({ error: "Invalid announcement" });
    return;
  }
  const doc = await Announcement.findOneAndDelete({ _id: req.params.id, vendorId: new Types.ObjectId(req.staff!.userId) }).lean();
  if (!doc) {
    res.status(404).json({ error: "Announcement not found" });
    return;
  }
  await AnnouncementRead.deleteMany({ announcementId: doc._id });
  res.json({ ok: true });
  emitAnnouncementsEvent(req.staff!.userId);
}

/* --------------------------------- player -------------------------------- */

/** The player's Vendor, or null (no Vendor / not a player → no announcements). */
async function playerVendor(userId: string): Promise<Types.ObjectId | null> {
  const user = await User.findById(userId).select("role vendorId").lean();
  if (!user || user.role !== "user" || !user.vendorId) return null;
  return user.vendorId as Types.ObjectId;
}

/** GET /api/users/announcements — the player's own Vendor's announcements, newest first. */
export async function getMyAnnouncements(req: Request, res: Response): Promise<void> {
  const vendorId = await playerVendor(req.userId!);
  if (!vendorId) {
    res.json({ announcements: [], unreadCount: 0 });
    return;
  }
  const docs = await Announcement.find({ vendorId }).sort({ createdAt: -1 }).limit(100).lean();
  const reads = docs.length
    ? await AnnouncementRead.find({ userId: new Types.ObjectId(req.userId!), announcementId: { $in: docs.map((d) => d._id) } }).lean()
    : [];
  const readAt = new Map(reads.map((r) => [String(r.announcementId), r.readAt]));
  // the player cleared these ("Clear" in the popup) — never shown to them again
  const cleared = new Set(reads.filter((r) => r.cleared).map((r) => String(r.announcementId)));
  const announcements = docs
    .filter((d) => !cleared.has(String(d._id)))
    .map((d) => {
      const r = readAt.get(String(d._id));
      return { ...publicItem(d), unread: !r || r < d.contentAt };
    });
  res.json({ announcements, unreadCount: announcements.filter((a) => a.unread).length });
}

/** POST /api/users/announcements/clear { ids } — the player's "Clear": hides these announcements
 * (of the player's own Vendor only — anything else is ignored) from this player for good. Only that
 * player's view changes: the Vendor's announcements stay, other players still see them, and new
 * ones posted later show as usual. */
export async function clearAnnouncements(req: Request, res: Response): Promise<void> {
  const vendorId = await playerVendor(req.userId!);
  const wanted = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).filter(isId) : [];
  if (!vendorId || !wanted.length) {
    res.json({ ok: true, cleared: 0 });
    return;
  }
  const docs = await Announcement.find({ vendorId, _id: { $in: wanted.map((id) => new Types.ObjectId(id)) } })
    .select("_id")
    .lean();
  const now = new Date();
  const userId = new Types.ObjectId(req.userId!);
  if (docs.length) {
    await AnnouncementRead.bulkWrite(
      docs.map((d) => ({
        updateOne: { filter: { userId, announcementId: d._id }, update: { $set: { readAt: now, cleared: true } }, upsert: true },
      }))
    );
  }
  res.json({ ok: true, cleared: docs.length });
}

/** POST /api/users/announcements/read — marks the player's own Vendor's announcements as read
 * (all of them, or just `ids`). */
export async function markAnnouncementsRead(req: Request, res: Response): Promise<void> {
  const vendorId = await playerVendor(req.userId!);
  if (!vendorId) {
    res.json({ ok: true, unreadCount: 0 });
    return;
  }
  const wanted = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).filter(isId) : null;
  const filter: Record<string, unknown> = { vendorId };
  if (wanted) filter._id = { $in: wanted.map((id) => new Types.ObjectId(id)) };
  // only this Vendor's announcements can be marked — anything else is ignored
  const docs = await Announcement.find(filter).select("_id").lean();
  const now = new Date();
  const userId = new Types.ObjectId(req.userId!);
  if (docs.length) {
    await AnnouncementRead.bulkWrite(
      docs.map((d) => ({
        updateOne: { filter: { userId, announcementId: d._id }, update: { $set: { readAt: now } }, upsert: true },
      }))
    );
  }
  res.json({ ok: true });
}

import { Request, Response } from "express";
import { Types } from "mongoose";
import { User } from "../models/User";
import { invalidateVendorAccessCache } from "../services/vendorAccess";

/**
 * Lobby Games → "Choose vendors" (Super Admin only): hide a game for chosen Vendors.
 *
 * Not a new setting: it edits each Vendor's own `blockedGames` list — the very list Vendors → Games
 * edits, which already hides those games from that Vendor's players and stops them opening them
 * (services/vendorAccess.ts). This is just the same list seen game by game instead of vendor by vendor.
 */

const SLUG_PATTERN = /^[a-z0-9-]{1,64}$/;
/** a Vendor that can still have players: not deleted */
const LIVE_VENDOR = { role: "vendor", deletedAt: null } as const;

export interface LobbyVendor {
  id: string;
  username: string;
  fullName: string | null;
  /** its dashboard login is switched off (its players still play) */
  disabled: boolean;
}

/** GET /api/admin/lobby/vendor-visibility — every Vendor, and for each game the Vendors it's hidden for. */
export async function getVendorVisibility(_req: Request, res: Response): Promise<void> {
  const docs = await User.find(LIVE_VENDOR).select("username fullName disabled blockedGames").lean();
  const vendors: LobbyVendor[] = docs
    .map((v) => ({ id: String(v._id), username: v.username, fullName: v.fullName ?? null, disabled: !!v.disabled }))
    .sort((a, b) => (a.fullName || a.username).localeCompare(b.fullName || b.username, undefined, { sensitivity: "base" }));
  const hiddenFor: Record<string, string[]> = {};
  for (const v of docs) {
    for (const slug of v.blockedGames ?? []) (hiddenFor[slug] ??= []).push(String(v._id));
  }
  res.json({ vendors, hiddenFor });
}

/**
 * PUT /api/admin/lobby/:slug/hidden-for — body { vendorIds: string[] }: the game is hidden for exactly
 * these Vendors (added to their lists) and shown again for every other Vendor (taken off theirs).
 */
export async function setGameHiddenForVendors(req: Request, res: Response): Promise<void> {
  const { slug } = req.params;
  const ids = req.body?.vendorIds;
  if (!SLUG_PATTERN.test(slug)) {
    res.status(400).json({ error: "Invalid game slug" });
    return;
  }
  if (!Array.isArray(ids) || ids.length > 5000 || !ids.every((id) => typeof id === "string" && Types.ObjectId.isValid(id))) {
    res.status(400).json({ error: "vendorIds must be a list of vendor ids" });
    return;
  }
  const objectIds = [...new Set(ids as string[])].map((id) => new Types.ObjectId(id));

  await User.updateMany({ ...LIVE_VENDOR, _id: { $in: objectIds } }, { $addToSet: { blockedGames: slug } });
  await User.updateMany({ ...LIVE_VENDOR, _id: { $nin: objectIds }, blockedGames: slug }, { $pull: { blockedGames: slug } });
  // the players' "which games are switched off for me" answers are cached per Vendor
  invalidateVendorAccessCache();

  const now = await User.find({ ...LIVE_VENDOR, blockedGames: slug }).select("_id").lean();
  res.json({ slug, vendorIds: now.map((v) => String(v._id)) });
}

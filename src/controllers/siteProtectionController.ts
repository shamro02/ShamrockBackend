import { Request, Response } from "express";
import { SiteProtection } from "../models/SiteProtection";

/** Reads are frequent (every page load of the home page / a game) — cache the switch briefly. */
const CACHE_MS = 15_000;
let cached: { inspectLock: boolean; at: number } | null = null;

async function readInspectLock(): Promise<boolean> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.inspectLock;
  const doc = await SiteProtection.findOne({ key: "site" }).select("inspectLock").lean();
  const inspectLock = !!doc?.inspectLock;
  cached = { inspectLock, at: Date.now() };
  return inspectLock;
}

/** GET /api/site-protection — public: whether the home page and games lock "Inspect". Nothing else. */
export async function getSiteProtection(_req: Request, res: Response): Promise<void> {
  res.json({ inspectLock: await readInspectLock() });
}

/** GET /api/admin/site-protection — Super Admin: the switch (and when it was last changed). */
export async function getAdminSiteProtection(_req: Request, res: Response): Promise<void> {
  const doc = await SiteProtection.findOne({ key: "site" }).lean();
  res.json({ inspectLock: !!doc?.inspectLock, updatedAt: doc?.updatedAt ?? null });
}

/** PUT /api/admin/site-protection { inspectLock: boolean } — Super Admin only (adminRoutes). */
export async function updateSiteProtection(req: Request, res: Response): Promise<void> {
  const value = req.body?.inspectLock;
  if (typeof value !== "boolean") {
    res.status(400).json({ error: "inspectLock must be true or false" });
    return;
  }
  const doc = await SiteProtection.findOneAndUpdate(
    { key: "site" },
    { $set: { inspectLock: value, updatedBy: String(req.userId ?? "") || null } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();
  cached = { inspectLock: value, at: Date.now() };
  res.json({ inspectLock: !!doc?.inspectLock, updatedAt: doc?.updatedAt ?? null });
}

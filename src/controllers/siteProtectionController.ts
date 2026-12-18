import { Request, Response } from "express";
import { SiteProtection } from "../models/SiteProtection";
import { emitSiteEvent, type SiteEvent } from "../realtime/eventBus";

/** Reads are frequent (every page load, every player request) — cache the switches briefly. */
const CACHE_MS = 15_000;
/** Older than CACHE_MS (up to this): still used while it's read again in the background. Saving the
 * switches here drops it at once (saveSiteProtection). */
const STALE_MS = 30 * 60_000;
const MESSAGE_MAX = 300;

interface SiteSwitches {
  inspectLock: boolean;
  maintenance: boolean;
  maintenanceMessage: string;
}
let cached: (SiteSwitches & { at: number }) | null = null;

let rereading = false;

async function readSwitches(): Promise<SiteSwitches> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached;
  // a little older: still used while it's read again in the background (players' requests don't wait;
  // switching maintenance on still reaches them within a request or two)
  if (cached && Date.now() - cached.at < STALE_MS) {
    if (!rereading) {
      rereading = true;
      readSwitchesNow()
        .catch((err) => console.error("[site protection] couldn't read the switches", err))
        .finally(() => (rereading = false));
    }
    return cached;
  }
  return readSwitchesNow();
}

async function readSwitchesNow(): Promise<SiteSwitches> {
  const doc = await SiteProtection.findOne({ key: "site" }).select("inspectLock maintenance maintenanceMessage").lean();
  const value: SiteSwitches = {
    inspectLock: !!doc?.inspectLock,
    maintenance: !!doc?.maintenance,
    maintenanceMessage: doc?.maintenanceMessage ?? "",
  };
  cached = { ...value, at: Date.now() };
  return value;
}

/** Whether maintenance mode is on (players can't log in or play — middleware/requireAuth.ts, login). */
export async function isMaintenanceOn(): Promise<boolean> {
  return (await readSwitches()).maintenance;
}

/** 503 code: the site is under maintenance (the frontend shows its maintenance page). */
export const MAINTENANCE_CODE = "MAINTENANCE";

/**
 * GET /api/site-protection — public: whether the home page and games lock "Inspect", and whether the
 * site is under maintenance (with its message). Nothing else.
 */
export async function getSiteProtection(_req: Request, res: Response): Promise<void> {
  res.json(await publicSiteSwitches());
}

/** What every visitor may see: the message only while maintenance is on. Also sent over the socket. */
export async function publicSiteSwitches(): Promise<SiteEvent> {
  const { inspectLock, maintenance, maintenanceMessage } = await readSwitches();
  return { inspectLock, maintenance, maintenanceMessage: maintenance ? maintenanceMessage : "" };
}

const adminView = (doc: { inspectLock?: boolean; maintenance?: boolean; maintenanceMessage?: string; updatedAt?: Date } | null) => ({
  inspectLock: !!doc?.inspectLock,
  maintenance: !!doc?.maintenance,
  maintenanceMessage: doc?.maintenanceMessage ?? "",
  updatedAt: doc?.updatedAt ?? null,
});

/** GET /api/admin/site-protection — Super Admin: the switches (and when they were last changed). */
export async function getAdminSiteProtection(_req: Request, res: Response): Promise<void> {
  const doc = await SiteProtection.findOne({ key: "site" }).lean();
  res.json(adminView(doc));
}

/**
 * PUT /api/admin/site-protection { inspectLock?, maintenance?, maintenanceMessage? } — Super Admin
 * only (adminRoutes). Only the fields sent change.
 */
export async function updateSiteProtection(req: Request, res: Response): Promise<void> {
  const body = req.body ?? {};
  const set: Record<string, unknown> = {};
  for (const key of ["inspectLock", "maintenance"] as const) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== "boolean") {
      res.status(400).json({ error: `${key} must be true or false` });
      return;
    }
    set[key] = body[key];
  }
  if (body.maintenanceMessage !== undefined) {
    if (typeof body.maintenanceMessage !== "string") {
      res.status(400).json({ error: "maintenanceMessage must be text" });
      return;
    }
    set.maintenanceMessage = body.maintenanceMessage.trim().slice(0, MESSAGE_MAX);
  }
  if (Object.keys(set).length === 0) {
    res.status(400).json({ error: "Nothing to change" });
    return;
  }
  set.updatedBy = String(req.userId ?? "") || null;
  const doc = await SiteProtection.findOneAndUpdate(
    { key: "site" },
    { $set: set },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();
  cached = null; // the new values apply on the next request
  res.json(adminView(doc));
  // every open page follows at once (players get / leave the maintenance page, the lock switches)
  emitSiteEvent(await publicSiteSwitches());
}

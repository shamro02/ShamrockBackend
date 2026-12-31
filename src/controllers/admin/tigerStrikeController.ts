import { Request, Response } from "express";
import { TigerStrikeConfig } from "../../models/TigerStrikeConfig";
import { TigerStrikeSession } from "../../models/TigerStrikeSession";
import { userIdScope } from "../../middleware/requireStaff";
import { loadTigerStrikeConfig, getVendorOwnTigerStrikeSettings, invalidateTigerStrikeConfigCache } from "../../games/TigerStrike/engine";
import { VendorRtpConfig } from "../../models/VendorRtpConfig";
import { vendorParam } from "../../routes/admin/rtpConfig";
import { tigerStrikeMeta } from "../../games/TigerStrike/meta";
import {
  LASER_SHARE,
  TIGER_STRIKE_SPECIES,
  MAX_MULTIPLIER,
  MAX_RTP_PERCENT,
  MIN_MULTIPLIER,
  MIN_RTP_PERCENT,
} from "../../games/TigerStrike/config";

function limits() {
  return {
    minRtpPercent: MIN_RTP_PERCENT,
    maxRtpPercent: MAX_RTP_PERCENT,
    minMultiplier: MIN_MULTIPLIER,
    maxMultiplier: MAX_MULTIPLIER,
  };
}

/** `?vendorId=` (Super Admin only): that Vendor's own Tiger Strike settings — or, when it has none yet, the
 * shared ones (custom: false). */
export async function getTigerStrikeConfig(req: Request, res: Response): Promise<void> {
  const vendorId = await vendorParam(req, res);
  if (vendorId === false) return;
  const custom = vendorId ? Boolean(await getVendorOwnTigerStrikeSettings(vendorId)) : false;
  res.json({ ...(await loadTigerStrikeConfig(vendorId)), custom, laserShare: LASER_SHARE, limits: limits() });
}

/** "Back to default" for a Vendor (?vendorId required): deletes its own Tiger Strike settings. */
export async function resetVendorTigerStrikeConfig(req: Request, res: Response): Promise<void> {
  const vendorId = await vendorParam(req, res);
  if (vendorId === false) return;
  if (!vendorId) {
    res.status(400).json({ error: "vendorId is required" });
    return;
  }
  await VendorRtpConfig.deleteOne({ vendorId, gameId: tigerStrikeMeta.id });
  invalidateTigerStrikeConfigCache();
  res.json({ ...(await loadTigerStrikeConfig(null)), custom: false, laserShare: LASER_SHARE, limits: limits() });
}

export async function updateTigerStrikeConfig(req: Request, res: Response): Promise<void> {
  const vendorId = await vendorParam(req, res);
  if (vendorId === false) return;
  const rtpPercent = Number(req.body?.rtpPercent);
  if (!Number.isFinite(rtpPercent) || rtpPercent < MIN_RTP_PERCENT || rtpPercent > MAX_RTP_PERCENT) {
    res.status(400).json({ error: `rtpPercent must be between ${MIN_RTP_PERCENT} and ${MAX_RTP_PERCENT}` });
    return;
  }

  const body = req.body?.speciesMultipliers;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    res.status(400).json({ error: "speciesMultipliers must be an object of speciesId -> multiplier" });
    return;
  }

  const speciesMultipliers: Record<string, number> = {};
  for (const [id, raw] of Object.entries(body as Record<string, unknown>)) {
    if (!TIGER_STRIKE_SPECIES.some((s) => s.id === id)) {
      res.status(400).json({ error: `Unknown species "${id}"` });
      return;
    }
    const multiplier = Number(raw);
    if (!Number.isFinite(multiplier) || multiplier < MIN_MULTIPLIER || multiplier > MAX_MULTIPLIER) {
      res.status(400).json({ error: `Multiplier for "${id}" must be between ${MIN_MULTIPLIER} and ${MAX_MULTIPLIER}` });
      return;
    }
    speciesMultipliers[id] = multiplier;
  }

  if (vendorId) {
    await VendorRtpConfig.findOneAndUpdate(
      { vendorId, gameId: tigerStrikeMeta.id },
      { $set: { config: { rtpPercent, speciesMultipliers }, updatedBy: req.userId ? String(req.userId) : null } },
      { upsert: true, setDefaultsOnInsert: true }
    );
  } else {
    await TigerStrikeConfig.findOneAndUpdate(
      { gameId: tigerStrikeMeta.id },
      { $set: { rtpPercent, speciesMultipliers } },
      { upsert: true }
    );
  }
  invalidateTigerStrikeConfigCache();

  res.json({ ...(await loadTigerStrikeConfig(vendorId)), custom: Boolean(vendorId), laserShare: LASER_SHARE, limits: limits() });
}

type Range = "today" | "week" | "month" | "all";

function rangeStart(range: Range): Date | null {
  const now = new Date();
  switch (range) {
    case "today":
      return new Date(now.getFullYear(), now.getMonth(), now.getDate());
    case "week":
      return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    case "month":
      return new Date(now.getFullYear(), now.getMonth() - 1, now.getDate());
    case "all":
      return null;
  }
}


function parseRange(value: unknown): Range {
  return (["today", "week", "month", "all"].includes(String(value)) ? value : "today") as Range;
}

/** "YYYY-MM-DD" → that day's local midnight, or null when it isn't a real date. */
function parseDay(v: unknown): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ""));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null;
}

/** ?from=YYYY-MM-DD&to=YYYY-MM-DD (both days included) → [start, end) — or null when not given / not valid. */
function customRange(q: Record<string, unknown>): { start: Date; end: Date } | null {
  const from = parseDay(q.from);
  const to = parseDay(q.to);
  if (!from || !to || from > to) return null;
  return { start: from, end: new Date(to.getFullYear(), to.getMonth(), to.getDate() + 1) };
}

/** The sessions started in the range — or in ?from / ?to (both days included), which override it. */
function sessionMatch(range: Range, query: Record<string, unknown> = {}): Record<string, unknown> {
  const custom = customRange(query);
  const start = custom ? custom.start : rangeStart(range);
  const match: Record<string, unknown> = { gameId: tigerStrikeMeta.id };
  if (custom) match.startedAt = { $gte: custom.start, $lt: custom.end };
  else if (start) match.startedAt = { $gte: start };
  return match;
}

/** Actual (observed) results per species, summed over the sessions started in the range, so
 * admins can compare real payout against the configured RTP — with small sample sizes these
 * will swing well away from the target. */
export async function getTigerStrikeStats(req: Request, res: Response): Promise<void> {
  const range = parseRange(req.query.range);
  const match = sessionMatch(range, req.query as Record<string, unknown>);

  const [rows, sessionCounts]: [
    { _id: string; hits: number; kills: number; wagered: number; paidOut: number }[],
    { _id: null; sessions: number; active: number }[],
  ] = await Promise.all([
    TigerStrikeSession.aggregate([
      { $match: match },
      { $project: { entry: { $objectToArray: "$species" } } },
      { $unwind: "$entry" },
      {
        $group: {
          _id: "$entry.k",
          hits: { $sum: "$entry.v.hits" },
          kills: { $sum: "$entry.v.kills" },
          wagered: { $sum: "$entry.v.wagered" },
          paidOut: { $sum: "$entry.v.won" },
        },
      },
    ]),
    TigerStrikeSession.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          sessions: { $sum: 1 },
          active: { $sum: { $cond: [{ $eq: ["$status", "active"] }, 1, 0] } },
        },
      },
    ]),
  ]);

  const totals = rows.reduce(
    (acc, r) => ({
      hits: acc.hits + r.hits,
      kills: acc.kills + r.kills,
      wagered: acc.wagered + r.wagered,
      paidOut: acc.paidOut + r.paidOut,
    }),
    { hits: 0, kills: 0, wagered: 0, paidOut: 0 }
  );

  res.json({
    range,
    totals: {
      ...totals,
      net: totals.wagered - totals.paidOut,
      rtpActual: totals.wagered > 0 ? (totals.paidOut / totals.wagered) * 100 : 0,
      sessions: sessionCounts[0]?.sessions ?? 0,
      activeSessions: sessionCounts[0]?.active ?? 0,
    },
    species: rows.map((r) => ({
      speciesId: r._id,
      hits: r.hits,
      kills: r.kills,
      wagered: r.wagered,
      paidOut: r.paidOut,
      rtpActual: r.wagered > 0 ? (r.paidOut / r.wagered) * 100 : 0,
    })),
  });
}

const DEFAULT_SESSION_LIMIT = 50;
const MAX_SESSION_LIMIT = 200;

/** One row per visit: who played, start/end balance, and what they won or lost. */
export async function listTigerStrikeSessions(req: Request, res: Response): Promise<void> {
  const range = parseRange(req.query.range);
  const limit = Math.min(MAX_SESSION_LIMIT, Math.max(1, Number(req.query.limit) || DEFAULT_SESSION_LIMIT));

  // a Vendor sees only its own players' visits
  const sessions = await TigerStrikeSession.find({ ...sessionMatch(range, req.query as Record<string, unknown>), ...(await userIdScope(req.staff!)) })
    .sort({ startedAt: -1 })
    .limit(limit)
    .populate<{ userId: { _id: unknown; username: string } | null }>("userId", "username")
    .select("-species")
    .lean();

  res.json({
    sessions: sessions.map((s) => ({
      id: String(s._id),
      userId: s.userId ? String(s.userId._id) : null,
      username: s.userId?.username ?? "(deleted user)",
      status: s.status,
      closeReason: s.closeReason,
      startBalance: s.startBalance,
      endBalance: s.endBalance,
      hits: s.hits,
      kills: s.kills,
      wagered: s.wagered,
      won: s.won,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      lastActivityAt: s.lastActivityAt,
    })),
  });
}

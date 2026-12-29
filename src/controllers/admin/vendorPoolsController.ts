import { Request, Response } from "express";
import { Types } from "mongoose";
import { User } from "../../models/User";
import { SpinHistory } from "../../models/SpinHistory";
import { TigerStrikeSession } from "../../models/TigerStrikeSession";
import { ClientRtpConfig } from "../../models/ClientRtpConfig";
import { VendorRtpConfig } from "../../models/VendorRtpConfig";
import { TigerStrikeConfig } from "../../models/TigerStrikeConfig";
import { DEFAULT_RTP_PERCENT } from "../../games/TigerStrike/config";
import { invalidateVendorAccessCache } from "../../services/vendorAccess";
import { defaultTargetOf, isKenoGame, kenoTargetOf, rtpConfigIdOf } from "../../services/kenoRtp";

/**
 * Vendor → Vendor Pools (Super Admin only): each Vendor's own pool — what its players bet and won,
 * the house's net and the real RTP so far — overall and per game, for a date range, next to the
 * RTP the Vendor is set to for each game (its own settings, or the shared ones). Spins carry the
 * Vendor the player was under when they played (SpinHistory.vendorId, TigerStrikeSession.vendorId).
 */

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

const round = (n: number) => Math.round(n * 100) / 100;

interface Sums {
  wagered: number;
  /** Game wins (Player Rewards not included — see `rewards`). */
  won: number;
  /** Paid as Player Rewards (the admin's gifts, paid through free spins). */
  rewards: number;
  spins: number;
  players: number;
}

function finish(s: Sums) {
  return {
    wagered: round(s.wagered),
    won: round(s.won),
    rewards: round(s.rewards),
    // The house's net after rewards; the real RTP is the game's own (rewards left out).
    net: round(s.wagered - s.won - s.rewards),
    rtpActual: s.wagered > 0 ? round((s.won / s.wagered) * 100) : null,
    spins: s.spins,
    players: s.players,
  };
}

type ActiveDoc = { config?: unknown; altConfig?: unknown; useAlt?: boolean } | null | undefined;
function targetOf(doc: ActiveDoc): number | null {
  if (!doc) return null;
  const active = (doc.useAlt && doc.altConfig ? doc.altConfig : doc.config) as Record<string, unknown> | null;
  const t = active?.targetRtpPercent ?? active?.rtpPercent;
  return typeof t === "number" ? t : null;
}

/** "YYYY-MM-DD" → that day's local midnight, or null when it isn't a real date. */
function parseDay(v: unknown): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ""));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null;
}

/**
 * GET /api/admin/vendors/pools?range=today|week|month|all
 * or ?from=YYYY-MM-DD&to=YYYY-MM-DD (a custom date range, both days included; overrides range).
 */
export async function getVendorPools(req: Request, res: Response): Promise<void> {
  const range = (["today", "week", "month", "all"].includes(String(req.query.range)) ? req.query.range : "today") as Range;
  const from = parseDay(req.query.from);
  const toDay = parseDay(req.query.to);
  const custom = from !== null && toDay !== null && from <= toDay;
  const start = custom ? from : rangeStart(range);
  // end is exclusive: the day after "to"
  const end = custom ? new Date(toDay.getFullYear(), toDay.getMonth(), toDay.getDate() + 1) : null;
  const between = (field: string): Record<string, unknown> =>
    start || end ? { [field]: { ...(start ? { $gte: start } : {}), ...(end ? { $lt: end } : {}) } } : {};
  const spinMatch = between("createdAt");
  const tigerStrikeMatch = between("startedAt");

  const [vendors, spinRows, spinPlayers, tigerStrikeRows, tigerStrikePlayers, shared, own, tigerStrikeShared] = await Promise.all([
    User.find({ role: "vendor" }).select("username fullName disabled deletedAt blockedGames").sort({ createdAt: -1 }).lean(),
    SpinHistory.aggregate<{ _id: { v: Types.ObjectId | null; g: string }; wagered: number; won: number; rewards: number; spins: number; players: Types.ObjectId[] }>([
      { $match: spinMatch },
      {
        $group: {
          _id: { v: { $ifNull: ["$vendorId", null] }, g: "$gameId" },
          wagered: { $sum: "$betAmount" },
          won: { $sum: { $cond: [{ $ifNull: ["$rewardId", false] }, 0, "$winAmount"] } },
          rewards: { $sum: { $cond: [{ $ifNull: ["$rewardId", false] }, "$winAmount", 0] } },
          spins: { $sum: 1 },
          players: { $addToSet: "$userId" },
        },
      },
    ]).allowDiskUse(true),
    SpinHistory.aggregate<{ _id: Types.ObjectId | null; players: Types.ObjectId[] }>([
      { $match: spinMatch },
      { $group: { _id: { $ifNull: ["$vendorId", null] }, players: { $addToSet: "$userId" } } },
    ]).allowDiskUse(true),
    TigerStrikeSession.aggregate<{ _id: Types.ObjectId | null; wagered: number; won: number; spins: number; players: Types.ObjectId[] }>([
      { $match: tigerStrikeMatch },
      {
        $group: {
          _id: { $ifNull: ["$vendorId", null] },
          wagered: { $sum: "$wagered" },
          won: { $sum: "$won" },
          spins: { $sum: "$hits" },
          players: { $addToSet: "$userId" },
        },
      },
    ]),
    TigerStrikeSession.aggregate<{ _id: Types.ObjectId | null; players: Types.ObjectId[] }>([
      { $match: tigerStrikeMatch },
      { $group: { _id: { $ifNull: ["$vendorId", null] }, players: { $addToSet: "$userId" } } },
    ]),
    ClientRtpConfig.find().select("gameId config altConfig useAlt").lean(),
    VendorRtpConfig.find().select("vendorId gameId config altConfig useAlt").lean(),
    TigerStrikeConfig.findOne({ gameId: "tiger-strike" }).select("rtpPercent").lean(),
  ]);

  const sharedTarget = new Map(shared.map((d) => [d.gameId, targetOf(d)]));
  sharedTarget.set("tiger-strike", tigerStrikeShared?.rtpPercent ?? DEFAULT_RTP_PERCENT);
  const ownTarget = new Map(own.map((d) => [`${d.vendorId}|${d.gameId}`, targetOf(d)]));
  /** The game's target RTP for a Vendor ("" = none) — each Keno game has its own in the config they share. */
  const targetFor = (key: string, gameId: string, custom: boolean): number | null => {
    if (isKenoGame(gameId)) {
      const doc = custom ? own.find((d) => d.gameId === "keno" && String(d.vendorId) === key) : shared.find((d) => d.gameId === "keno");
      return kenoTargetOf(doc, gameId);
    }
    return (custom ? ownTarget.get(`${key}|${gameId}`) : sharedTarget.get(gameId)) ?? defaultTargetOf(gameId) ?? null;
  };

  type GameRow = Sums & { gameId: string };
  const games = new Map<string, Map<string, GameRow>>(); // vendor key ("" = none) → game → sums
  const playerSets = new Map<string, Set<string>>();
  const keyOf = (v: Types.ObjectId | null) => (v ? String(v) : "");
  const gamesOf = (key: string) => {
    let m = games.get(key);
    if (!m) games.set(key, (m = new Map()));
    return m;
  };
  const playersOf = (key: string) => {
    let s = playerSets.get(key);
    if (!s) playerSets.set(key, (s = new Set()));
    return s;
  };

  for (const r of spinRows) {
    gamesOf(keyOf(r._id.v)).set(r._id.g, { gameId: r._id.g, wagered: r.wagered, won: r.won, rewards: r.rewards, spins: r.spins, players: r.players.length });
  }
  for (const r of tigerStrikeRows) {
    gamesOf(keyOf(r._id)).set("tiger-strike", { gameId: "tiger-strike", wagered: r.wagered, won: r.won, rewards: 0, spins: r.spins, players: r.players.length });
  }
  for (const r of [...spinPlayers, ...tigerStrikePlayers]) {
    const set = playersOf(keyOf(r._id));
    r.players.forEach((p) => set.add(String(p)));
  }

  const pool = (key: string) => {
    const rows = [...(games.get(key)?.values() ?? [])];
    const totals = rows.reduce<Sums>(
      (a, g) => ({ wagered: a.wagered + g.wagered, won: a.won + g.won, rewards: a.rewards + g.rewards, spins: a.spins + g.spins, players: 0 }),
      { wagered: 0, won: 0, rewards: 0, spins: 0, players: 0 }
    );
    totals.players = playerSets.get(key)?.size ?? 0;
    return {
      totals: finish(totals),
      games: rows
        .sort((a, b) => b.wagered - a.wagered)
        .map((g) => {
          const configId = rtpConfigIdOf(g.gameId);
          const custom = key ? ownTarget.has(`${key}|${configId}`) : false;
          return {
            gameId: g.gameId,
            ...finish(g),
            custom,
            targetRtpPercent: targetFor(key, g.gameId, custom),
          };
        }),
    };
  };

  const vendorRows = vendors
    // a deleted Vendor only shows if its players played in the range
    .filter((v) => !v.deletedAt || games.has(String(v._id)))
    .map((v) => ({
      vendorId: String(v._id),
      username: v.username,
      fullName: v.fullName ?? null,
      disabled: Boolean(v.disabled),
      deleted: Boolean(v.deletedAt),
      blockedGames: v.blockedGames ?? [],
      customRtpGames: own.filter((d) => String(d.vendorId) === String(v._id)).map((d) => d.gameId),
      ...pool(String(v._id)),
    }));

  const all = [...games.keys()].reduce<Sums>(
    (a, key) => {
      for (const g of games.get(key)!.values()) {
        a.wagered += g.wagered;
        a.won += g.won;
        a.rewards += g.rewards;
        a.spins += g.spins;
      }
      return a;
    },
    { wagered: 0, won: 0, rewards: 0, spins: 0, players: 0 }
  );
  all.players = new Set([...playerSets.values()].flatMap((s) => [...s])).size;

  res.json({
    range,
    ...(custom ? { from: req.query.from, to: req.query.to } : {}),
    vendors: vendorRows,
    unassigned: games.has("") ? pool("") : null,
    totals: finish(all),
  });
}

/** The games switched off for a Vendor's players (empty = all allowed). */
export async function getVendorGames(req: Request, res: Response): Promise<void> {
  if (!Types.ObjectId.isValid(req.params.id)) {
    res.status(400).json({ error: "Invalid vendor id" });
    return;
  }
  const vendor = await User.findOne({ _id: req.params.id, role: "vendor" }).select("blockedGames").lean();
  if (!vendor) {
    res.status(404).json({ error: "Vendor not found" });
    return;
  }
  res.json({ blockedGames: vendor.blockedGames ?? [] });
}

const GAME_ID = /^[a-z0-9-]{1,64}$/;

/** Body: { blockedGames: string[] } — replaces the Vendor's list. */
export async function updateVendorGames(req: Request, res: Response): Promise<void> {
  if (!Types.ObjectId.isValid(req.params.id)) {
    res.status(400).json({ error: "Invalid vendor id" });
    return;
  }
  const list = req.body?.blockedGames;
  if (!Array.isArray(list) || list.length > 200 || !list.every((g) => typeof g === "string" && GAME_ID.test(g))) {
    res.status(400).json({ error: "blockedGames must be a list of game ids" });
    return;
  }
  const vendor = await User.findOneAndUpdate(
    { _id: req.params.id, role: "vendor", deletedAt: null },
    { $set: { blockedGames: [...new Set(list as string[])] } },
    { new: true }
  )
    .select("blockedGames")
    .lean();
  if (!vendor) {
    res.status(404).json({ error: "Vendor not found" });
    return;
  }
  invalidateVendorAccessCache(String(vendor._id));
  res.json({ blockedGames: vendor.blockedGames ?? [] });
}

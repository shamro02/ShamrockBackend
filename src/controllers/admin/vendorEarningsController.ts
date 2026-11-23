import { Request, Response } from "express";
import { Types } from "mongoose";
import { User } from "../../models/User";
import { SpinHistory } from "../../models/SpinHistory";
import { FishSession } from "../../models/FishSession";
import { VendorGameHold } from "../../models/VendorGameHold";
import { gameHoldRules } from "../../services/houseHold";

/**
 * Dashboard → Vendor Earnings (Super Admin only): what the house earned through each Vendor — its
 * players' bets, wins (game wins and the admin's Player Rewards apart) and the net (bets − wins −
 * rewards; positive = the house earned, negative = the Vendor's players are up) — for a date range,
 * with a per-game breakdown, next to each Vendor's house hold per game (services/houseHold.ts):
 * what its players can still win there. Spins carry the Vendor the player was under when they
 * played (SpinHistory.vendorId / FishSession.vendorId); players without a Vendor are one row too.
 */

type Range = "today" | "week" | "month" | "year" | "all";

function rangeStart(range: Range): Date | null {
  const now = new Date();
  switch (range) {
    case "today":
      return new Date(now.getFullYear(), now.getMonth(), now.getDate());
    case "week":
      return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    case "month":
      return new Date(now.getFullYear(), now.getMonth() - 1, now.getDate());
    case "year":
      return new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
    case "all":
      return null;
  }
}

const round = (n: number) => Math.round(n * 100) / 100;
const NONE = "none";

interface Sums {
  wagered: number;
  won: number;
  rewards: number;
  spins: number;
}
const empty = (): Sums => ({ wagered: 0, won: 0, rewards: 0, spins: 0 });

/** GET /api/admin/earnings/vendors?range=today|week|month|year|all */
export async function getVendorEarnings(req: Request, res: Response): Promise<void> {
  if (req.staff?.role !== "admin") return void res.status(403).json({ error: "Admin access required" });
  const range = (["today", "week", "month", "year", "all"].includes(String(req.query.range)) ? req.query.range : "month") as Range;
  const start = rangeStart(range);
  const spinMatch: Record<string, unknown> = start ? { createdAt: { $gte: start } } : {};
  const fishMatch: Record<string, unknown> = start ? { startedAt: { $gte: start } } : {};

  const [vendors, playerCounts, spinRows, spinPlayers, fishRows, holds] = await Promise.all([
    User.find({ role: "vendor", deletedAt: null }).select("username fullName vendorBalance disabled").sort({ createdAt: -1 }).lean(),
    User.aggregate<{ _id: Types.ObjectId | null; count: number }>([
      { $match: { role: "user", deletedAt: null } },
      { $group: { _id: { $ifNull: ["$vendorId", null] }, count: { $sum: 1 } } },
    ]),
    SpinHistory.aggregate<{ _id: { v: Types.ObjectId | null; g: string }; wagered: number; won: number; rewards: number; spins: number }>([
      { $match: spinMatch },
      {
        $group: {
          _id: { v: { $ifNull: ["$vendorId", null] }, g: "$gameId" },
          wagered: { $sum: "$betAmount" },
          won: { $sum: { $cond: [{ $ifNull: ["$rewardId", false] }, 0, "$winAmount"] } },
          rewards: { $sum: { $cond: [{ $ifNull: ["$rewardId", false] }, "$winAmount", 0] } },
          spins: { $sum: 1 },
        },
      },
    ]).allowDiskUse(true),
    // players who played in the range, per Vendor
    SpinHistory.aggregate<{ _id: Types.ObjectId | null; players: Types.ObjectId[] }>([
      { $match: spinMatch },
      { $group: { _id: { $ifNull: ["$vendorId", null] }, players: { $addToSet: "$userId" } } },
    ]).allowDiskUse(true),
    FishSession.aggregate<{ _id: Types.ObjectId | null; wagered: number; won: number; spins: number; players: Types.ObjectId[] }>([
      { $match: fishMatch },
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
    VendorGameHold.find().select("vendorKey gameId payable wagered won").lean(),
  ]);

  const keyOf = (v: Types.ObjectId | null | undefined) => (v ? String(v) : NONE);
  const totals = new Map<string, Sums>();
  const games = new Map<string, Map<string, Sums>>();
  const active = new Map<string, Set<string>>();
  const add = (key: string, gameId: string, s: Sums) => {
    const t = totals.get(key) ?? empty();
    t.wagered += s.wagered;
    t.won += s.won;
    t.rewards += s.rewards;
    t.spins += s.spins;
    totals.set(key, t);
    let m = games.get(key);
    if (!m) games.set(key, (m = new Map()));
    const g = m.get(gameId) ?? empty();
    g.wagered += s.wagered;
    g.won += s.won;
    g.rewards += s.rewards;
    g.spins += s.spins;
    m.set(gameId, g);
  };
  const activeOf = (key: string) => {
    let s = active.get(key);
    if (!s) active.set(key, (s = new Set()));
    return s;
  };
  for (const r of spinRows) add(keyOf(r._id.v), r._id.g, r);
  for (const r of spinPlayers) for (const p of r.players) activeOf(keyOf(r._id)).add(String(p));
  for (const f of fishRows) {
    add(keyOf(f._id), "fish-game", { wagered: f.wagered, won: f.won, rewards: 0, spins: f.spins });
    for (const p of f.players) activeOf(keyOf(f._id)).add(String(p));
  }
  // a game in Game Hold mode works with bets − wins; a normal game with what's still payable
  const holdGames = new Set<string>();
  for (const gameId of new Set(holds.map((h) => h.gameId))) if (await gameHoldRules(gameId)) holdGames.add(gameId);
  const holdOf = new Map<string, Map<string, number>>();
  for (const h of holds) {
    let m = holdOf.get(h.vendorKey);
    if (!m) holdOf.set(h.vendorKey, (m = new Map()));
    m.set(h.gameId, Math.max(holdGames.has(h.gameId) ? h.wagered - h.won : h.payable, 0));
  }
  const playersOf = new Map(playerCounts.map((p) => [keyOf(p._id), p.count]));

  const rowFor = (key: string, info: { username: string; fullName: string | null; vendorBalance: number | null; disabled: boolean }) => {
    const t = totals.get(key) ?? empty();
    const vendorHolds = holdOf.get(key) ?? new Map<string, number>();
    const gameIds = new Set([...(games.get(key)?.keys() ?? []), ...vendorHolds.keys()]);
    return {
      vendorId: key === NONE ? null : key,
      ...info,
      players: playersOf.get(key) ?? 0,
      activePlayers: active.get(key)?.size ?? 0,
      wagered: round(t.wagered),
      won: round(t.won),
      rewards: round(t.rewards),
      /** The house's earning through this Vendor (negative = its players are up). */
      net: round(t.wagered - t.won - t.rewards),
      rtpActual: t.wagered > 0 ? round((t.won / t.wagered) * 100) : null,
      spins: t.spins,
      /** What its players can still win, all games together. */
      holdTotal: round([...vendorHolds.values()].reduce((s, v) => s + v, 0)),
      games: [...gameIds]
        .map((gameId) => {
          const g = games.get(key)?.get(gameId) ?? empty();
          return {
            gameId,
            wagered: round(g.wagered),
            won: round(g.won),
            rewards: round(g.rewards),
            net: round(g.wagered - g.won - g.rewards),
            spins: g.spins,
            hold: round(vendorHolds.get(gameId) ?? 0),
          };
        })
        .sort((a, b) => b.wagered - a.wagered || a.gameId.localeCompare(b.gameId)),
    };
  };

  const rows = vendors.map((v) =>
    rowFor(String(v._id), { username: v.username, fullName: v.fullName ?? null, vendorBalance: v.vendorBalance ?? 0, disabled: v.disabled })
  );
  // players without a Vendor — only when there are any (or they played)
  if ((playersOf.get(NONE) ?? 0) > 0 || totals.has(NONE)) {
    rows.push(rowFor(NONE, { username: "No vendor", fullName: null, vendorBalance: null, disabled: false }));
  }
  rows.sort((a, b) => b.wagered - a.wagered || a.username.localeCompare(b.username));

  const sum = rows.reduce(
    (t, r) => ({ wagered: t.wagered + r.wagered, won: t.won + r.won, rewards: t.rewards + r.rewards, net: t.net + r.net }),
    { wagered: 0, won: 0, rewards: 0, net: 0 }
  );
  res.json({
    range,
    totals: { wagered: round(sum.wagered), won: round(sum.won), rewards: round(sum.rewards), net: round(sum.net) },
    vendors: rows,
  });
}

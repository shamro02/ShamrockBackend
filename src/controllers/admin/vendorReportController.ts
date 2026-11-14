import { Request, Response } from "express";
import { Types } from "mongoose";
import { User } from "../../models/User";
import { SpinHistory } from "../../models/SpinHistory";
import { BalanceAdjustment } from "../../models/BalanceAdjustment";
import { isOnline } from "../../realtime/presence";

/**
 * GET /api/admin/vendors/report — the Super Admin's view of every Vendor and the players under it
 * (Vendor → Vendor Report). Admin only (routes/admin/vendors.ts). Per Vendor: players (total,
 * active, online), balance in circulation, money added / removed, and amounts wagered / won —
 * all-time and today. Players without a Vendor are reported on their own row.
 */

interface Totals {
  players: number;
  activePlayers: number;
  onlinePlayers: number;
  balance: number;
  moneyAdded: number;
  moneyRemoved: number;
  wagered: number;
  won: number;
  wageredToday: number;
  wonToday: number;
}

const empty = (): Totals => ({
  players: 0,
  activePlayers: 0,
  onlinePlayers: 0,
  balance: 0,
  moneyAdded: 0,
  moneyRemoved: 0,
  wagered: 0,
  won: 0,
  wageredToday: 0,
  wonToday: 0,
});

const round = (n: number) => Math.round(n * 100) / 100;

function add(into: Totals, from: Totals): void {
  for (const k of Object.keys(into) as (keyof Totals)[]) into[k] += from[k];
}

export async function getVendorReport(_req: Request, res: Response): Promise<void> {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const [vendors, players] = await Promise.all([
    User.find({ role: "vendor", deletedAt: null }).select("username fullName disabled createdAt").sort({ createdAt: -1 }).lean(),
    User.find({ role: "user" }).select("vendorId balance disabled deletedAt").lean(),
  ]);
  const playerIds = players.map((p) => p._id as Types.ObjectId);

  const [spinsAll, spinsToday, money] = await Promise.all([
    SpinHistory.aggregate<{ _id: Types.ObjectId; wagered: number; won: number }>([
      { $match: { userId: { $in: playerIds } } },
      { $group: { _id: "$userId", wagered: { $sum: "$betAmount" }, won: { $sum: "$winAmount" } } },
    ]),
    SpinHistory.aggregate<{ _id: Types.ObjectId; wagered: number; won: number }>([
      { $match: { userId: { $in: playerIds }, createdAt: { $gte: startOfToday } } },
      { $group: { _id: "$userId", wagered: { $sum: "$betAmount" }, won: { $sum: "$winAmount" } } },
    ]),
    BalanceAdjustment.aggregate<{ _id: Types.ObjectId; added: number; removed: number }>([
      { $match: { userId: { $in: playerIds } } },
      {
        $group: {
          _id: "$userId",
          added: { $sum: { $cond: [{ $gt: ["$delta", 0] }, "$delta", 0] } },
          removed: { $sum: { $cond: [{ $lt: ["$delta", 0] }, { $abs: "$delta" }, 0] } },
        },
      },
    ]),
  ]);
  const all = new Map(spinsAll.map((s) => [String(s._id), s]));
  const today = new Map(spinsToday.map((s) => [String(s._id), s]));
  const moneyBy = new Map(money.map((m) => [String(m._id), m]));

  // Fold every player into its Vendor's totals ("" = no Vendor).
  const byVendor = new Map<string, Totals>();
  for (const p of players) {
    const key = p.vendorId ? String(p.vendorId) : "";
    const t = byVendor.get(key) ?? empty();
    const id = String(p._id);
    const s = all.get(id);
    const d = today.get(id);
    const m = moneyBy.get(id);
    if (!p.deletedAt) {
      t.players += 1;
      if (!p.disabled) t.activePlayers += 1;
      if (isOnline(id)) t.onlinePlayers += 1;
      t.balance += p.balance;
    }
    // history counts even for deleted players
    t.wagered += s?.wagered ?? 0;
    t.won += s?.won ?? 0;
    t.wageredToday += d?.wagered ?? 0;
    t.wonToday += d?.won ?? 0;
    t.moneyAdded += m?.added ?? 0;
    t.moneyRemoved += m?.removed ?? 0;
    byVendor.set(key, t);
  }

  const finish = (t: Totals) => {
    const out = { ...t } as Record<string, number>;
    for (const k of ["balance", "moneyAdded", "moneyRemoved", "wagered", "won", "wageredToday", "wonToday"]) out[k] = round(out[k]);
    out.profit = round(t.wagered - t.won);
    out.profitToday = round(t.wageredToday - t.wonToday);
    return out;
  };

  const grand = empty();
  const rows = vendors.map((v) => {
    const t = byVendor.get(String(v._id)) ?? empty();
    add(grand, t);
    return {
      vendorId: String(v._id),
      username: v.username,
      fullName: v.fullName ?? null,
      disabled: Boolean(v.disabled),
      createdAt: v.createdAt,
      ...finish(t),
    };
  });
  const unassigned = byVendor.get("") ?? empty();
  // players whose Vendor was deleted also count as "without an active vendor"
  for (const [key, t] of byVendor) {
    if (key && !vendors.some((v) => String(v._id) === key)) add(unassigned, t);
  }
  add(grand, unassigned);

  res.json({
    vendors: rows,
    unassigned: unassigned.players || unassigned.wagered ? finish(unassigned) : null,
    totals: finish(grand),
  });
}

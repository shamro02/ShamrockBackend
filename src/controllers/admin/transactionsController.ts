import { Request, Response } from "express";
import { Types } from "mongoose";
import { Transaction } from "../../models/Transaction";
import { User } from "../../models/User";
import { Staff } from "../../middleware/requireStaff";

/**
 * Dashboard → Transactions Report: every Add balance / Redeem, one row each with the player's and
 * the Vendor's balances before / after and the date and time (models/Transaction.ts).
 * Who sees what: a Vendor ONLY its own transactions; a distributor / sub-distributor those of the
 * vendors under it; the Super Admin all of them (and can pick one vendor).
 */

const PAGE_SIZE = 50;
const MAX_EXPORT_ROWS = 50_000;
const round = (n: number) => Math.round(n * 100) / 100;
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function parseDate(value: unknown): Date | null | undefined {
  if (typeof value !== "string" || !value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The match for the query's filters (always inside the caller's scope), or null if a filter is invalid. */
async function buildMatch(query: Request["query"], staff: Staff): Promise<Record<string, unknown> | null> {
  const conditions: Record<string, unknown>[] = [];

  // scope first: a Vendor sees its own transactions only, whatever the query says
  if (staff.role === "vendor") conditions.push({ vendorId: new Types.ObjectId(staff.userId) });
  else if (staff.role !== "admin") conditions.push({ vendorId: { $in: staff.vendorIds ?? [] } });

  // the admin / a distributor: one vendor (within its scope — checked by the condition above)
  if (staff.role !== "vendor" && typeof query.vendorId === "string" && query.vendorId) {
    if (query.vendorId === "none") conditions.push({ vendorId: null });
    else if (!Types.ObjectId.isValid(query.vendorId)) return null;
    else conditions.push({ vendorId: new Types.ObjectId(query.vendorId) });
  }

  if (query.type === "add" || query.type === "redeem" || query.type === "starting") conditions.push({ type: query.type });

  const from = parseDate(query.from);
  const to = parseDate(query.to);
  if (from === null || to === null) return null;
  if (from || to) conditions.push({ createdAt: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } });

  const player = typeof query.player === "string" ? query.player.trim() : "";
  if (player) {
    const pattern = new RegExp(escapeRegex(player), "i");
    const users = await User.find({ role: "user", $or: [{ username: pattern }, { fullName: pattern }] }).select("_id").lean();
    // the stored name also finds players whose account has since been purged
    conditions.push({ $or: [{ playerId: { $in: users.map((u) => u._id) } }, { playerUsername: pattern }] });
  }

  return conditions.length ? { $and: conditions } : {};
}

function findRows(match: Record<string, unknown>, skip: number, limit: number) {
  return Transaction.find(match).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean();
}

/** Each row with the live names (falling back to the ones stored at the time). */
async function toRows(docs: Awaited<ReturnType<typeof findRows>>) {
  const ids = [...new Set(docs.flatMap((d) => [String(d.playerId), d.vendorId ? String(d.vendorId) : "", String(d.createdBy)]).filter(Boolean))];
  const users = await User.find({ _id: { $in: ids } }).select("username fullName").lean();
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return docs.map((d) => {
    const player = byId.get(String(d.playerId));
    return {
      _id: String(d._id),
      type: d.type,
      amount: d.amount,
      playerId: String(d.playerId),
      playerExists: Boolean(player),
      player: player?.username ?? d.playerUsername ?? "(deleted player)",
      playerFullName: player?.fullName ?? null,
      vendor: d.vendorId ? (byId.get(String(d.vendorId))?.username ?? d.vendorUsername ?? "(deleted vendor)") : null,
      playerBalanceBefore: d.playerBalanceBefore,
      playerBalanceAfter: d.playerBalanceAfter,
      vendorBalanceBefore: d.vendorBalanceBefore,
      vendorBalanceAfter: d.vendorBalanceAfter,
      by: byId.get(String(d.createdBy))?.username ?? d.createdByUsername ?? "(deleted)",
      createdAt: d.createdAt,
    };
  });
}

/** GET /api/admin/transactions?type=&player=&vendorId=&from=&to=&page= */
export async function getTransactions(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const match = await buildMatch(req.query, staff);
  if (!match) return void res.status(400).json({ error: "Invalid filter" });
  const page = Math.max(parseInt(String(req.query.page ?? "1"), 10) || 1, 1);

  const [docs, total, totalsAgg, vendors] = await Promise.all([
    findRows(match, (page - 1) * PAGE_SIZE, PAGE_SIZE),
    Transaction.countDocuments(match),
    Transaction.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          // a starting balance is money added too
          added: { $sum: { $cond: [{ $in: ["$type", ["add", "starting"]] }, "$amount", 0] } },
          redeemed: { $sum: { $cond: [{ $eq: ["$type", "redeem"] }, "$amount", 0] } },
        },
      },
    ]),
    // the vendor filter: the admin all vendors, a distributor those under it, a vendor none
    staff.role === "vendor"
      ? Promise.resolve([])
      : User.find({ role: "vendor", ...(staff.role === "admin" ? {} : { _id: { $in: staff.vendorIds ?? [] } }) })
          .select("username")
          .sort({ username: 1 })
          .lean(),
  ]);
  const added = totalsAgg[0]?.added ?? 0;
  const redeemed = totalsAgg[0]?.redeemed ?? 0;
  res.json({
    rows: await toRows(docs),
    page,
    pageSize: PAGE_SIZE,
    total,
    totals: { added: round(added), redeemed: round(redeemed), net: round(added - redeemed) },
    vendors: vendors.map((v) => ({ _id: String(v._id), username: v.username })),
  });
}

/** Quotes a text cell; a leading = + - @ would run as a formula in Excel, so it's forced to text. */
function csvText(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}
const money = (n: number | null) => (n === null ? "" : n.toFixed(2));

/** GET /api/admin/transactions/export — the same filters, as CSV. */
export async function exportTransactions(req: Request, res: Response): Promise<void> {
  const match = await buildMatch(req.query, req.staff!);
  if (!match) return void res.status(400).json({ error: "Invalid filter" });
  const total = await Transaction.countDocuments(match);
  if (total > MAX_EXPORT_ROWS) {
    return void res.status(400).json({ error: `Too many rows to export (${total}). Narrow the dates and try again.` });
  }
  const rows = await toRows(await findRows(match, 0, MAX_EXPORT_ROWS));
  const header = "Date (UTC),Vendor,Player,Full name,Type,Amount,Player before,Player after,Vendor before,Vendor after,By";
  const lines = rows.map((r) =>
    [
      new Date(r.createdAt).toISOString(),
      csvText(r.vendor ?? ""),
      csvText(r.player),
      csvText(r.playerFullName ?? ""),
      r.type === "add" ? "Add" : r.type === "starting" ? "Starting balance" : "Redeem",
      r.amount.toFixed(2),
      money(r.playerBalanceBefore),
      money(r.playerBalanceAfter),
      money(r.vendorBalanceBefore),
      money(r.vendorBalanceAfter),
      csvText(r.by),
    ].join(",")
  );
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="transactions-report.csv"');
  // the leading BOM makes Excel read the file as UTF-8
  res.send(`﻿${[header, ...lines].join("\r\n")}\r\n`);
}

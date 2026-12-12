import { Request, Response } from "express";
import { Types } from "mongoose";
import { JackpotHit } from "../../models/JackpotHit";
import { JACKPOT_TIER_LABELS } from "../../models/JackpotState";
import { User } from "../../models/User";
import { playerScope, scopedPlayerIds } from "../../middleware/requireStaff";

/** Rows per page on the Jackpot Record page. */
const PAGE_SIZE = 10;

/**
 * GET /api/admin/jackpot-records?page=&q= — Jackpot Record: every jackpot paid to a player under the
 * caller (a Vendor: its own players · a distributor / sub-distributor: the players under it · the
 * Super Admin: everyone), newest first, one page at a time, with who won what and in which game.
 * View only — the "Jackpot Record" permission (jackpot_records.view), not the Jackpot settings.
 */
export async function listJackpotRecords(req: Request, res: Response): Promise<void> {
  // ?q= — part of the winner's username (case ignored): only the caller's own players who match
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 64) : "";
  let players: Types.ObjectId[] | null;
  if (q) {
    const pattern = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const found = await User.find({ ...playerScope(req.staff!), username: { $regex: pattern, $options: "i" } }).select("_id").lean();
    players = found.map((p) => p._id);
  } else {
    players = await scopedPlayerIds(req.staff!);
  }
  const filter: Record<string, unknown> = { status: "paid", userId: players ? { $in: players } : { $ne: null } };

  const [total, sums] = await Promise.all([
    JackpotHit.countDocuments(filter),
    JackpotHit.aggregate<{ _id: null; amount: number }>([{ $match: filter }, { $group: { _id: null, amount: { $sum: "$amount" } } }]),
  ]);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(req.query.page)) || 1));

  const hits = await JackpotHit.find(filter)
    .sort({ paidAt: -1, _id: -1 })
    .skip((page - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE)
    .lean();

  // the winners, and the vendor each belongs to
  const playerIds = [...new Set(hits.map((h) => String(h.userId)))].map((id) => new Types.ObjectId(id));
  const winners = await User.find({ _id: { $in: playerIds } }).select("username fullName vendorId deletedAt").lean();
  const vendorIds = [...new Set(winners.map((p) => (p.vendorId ? String(p.vendorId) : "")).filter(Boolean))];
  const vendors = await User.find({ _id: { $in: vendorIds } }).select("username").lean();
  const playerById = new Map(winners.map((p) => [String(p._id), p]));
  const vendorName = new Map(vendors.map((v) => [String(v._id), v.username]));

  res.json({
    records: hits.map((h) => {
      const p = playerById.get(String(h.userId));
      return {
        _id: String(h._id),
        paidAt: h.paidAt,
        tier: h.tier,
        tierLabel: JACKPOT_TIER_LABELS[h.tier] ?? h.tier,
        amount: h.amount,
        gameId: h.gameId,
        playerId: String(h.userId),
        username: p?.username ?? "(removed player)",
        nickname: p?.fullName ?? null,
        playerDeleted: Boolean(p?.deletedAt) || !p,
        vendorUsername: p?.vendorId ? vendorName.get(String(p.vendorId)) ?? null : null,
      };
    }),
    total,
    totalAmount: Math.round((sums[0]?.amount ?? 0) * 100) / 100,
    page,
    pages,
    pageSize: PAGE_SIZE,
  });
}

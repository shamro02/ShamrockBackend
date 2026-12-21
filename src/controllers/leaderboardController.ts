import { Request, Response } from "express";
import { Types } from "mongoose";
import { SpinHistory } from "../models/SpinHistory";
import { User } from "../models/User";
import { maskUsername } from "../utils/usernames";
import { RANK_TIERS, monthStart, nextMonthStart, nextWeekStart, sumRankPoints, tierFor, weekStart } from "../services/rankPoints";

/**
 * GET /api/users/leaderboard?board=weekly|monthly|alltime|bigwins — the home page trophy.
 *
 * EVERY board only ranks the players of the SAME Vendor as the player asking (a player counts
 * under their current Vendor); another Vendor's players never appear. No Vendor → empty board.
 *
 *   weekly / monthly / alltime — Rank Points (services/rankPoints.ts) earned this week (from Monday
 *     00:00 UTC), this month, or ever. Each player shows their tier (from all-time RP).
 *   bigwins — each player's single biggest win, all time.
 *
 * Returns the top 10 plus the asker's own rank ("Your rank"), and for the RP boards how many RP
 * the asker needs to pass the player just above. Results are cached per Vendor for 60 seconds.
 */

const TOP = 10;
const CACHE_MS = 60_000;
type Board = "weekly" | "monthly" | "alltime" | "bigwins";
const BOARDS: Board[] = ["weekly", "monthly", "alltime", "bigwins"];

interface Ranked {
  userId: string;
  username: string;
  value: number;
  tier: { key: string; label: string };
  extra?: { bestMultiplier?: number; wagered?: number };
}
interface BoardResult {
  ranked: Ranked[];
  resetsAt: string | null;
}

const cache = new Map<string, { at: number; data: BoardResult }>();

async function buildBoard(vendorId: Types.ObjectId, board: Board): Promise<BoardResult> {
  const players = await User.find({ role: "user", vendorId, deletedAt: null }).select("_id username").lean();
  const names = new Map(players.map((p) => [String(p._id), p.username]));
  const ids = players.map((p) => p._id as Types.ObjectId);
  if (!ids.length) return { ranked: [], resetsAt: null };

  // every player's tier comes from their all-time RP
  const allTime = await sumRankPoints(ids, "");
  const tierOf = (id: string) => {
    const t = tierFor(allTime.get(id)?.rp ?? 0);
    return { key: t.key, label: t.label };
  };
  const now = new Date();

  if (board === "bigwins") {
    const best = await SpinHistory.aggregate<{ _id: Types.ObjectId; win: number; at: Date }>([
      // real play only: forced outcomes and Player Reward spins don't count (same as Rank Points)
      { $match: { userId: { $in: ids }, winAmount: { $gt: 0 }, forced: { $ne: true }, $or: [{ rewardId: null }, { rewardId: { $exists: false } }] } },
      { $sort: { winAmount: -1, createdAt: 1 } },
      { $group: { _id: "$userId", win: { $first: "$winAmount" }, at: { $first: "$createdAt" } } },
      { $sort: { win: -1, at: 1 } },
    ]);
    return {
      resetsAt: null,
      ranked: best.map((b) => ({
        userId: String(b._id),
        username: names.get(String(b._id)) ?? "player",
        value: Math.round(b.win * 100) / 100,
        tier: tierOf(String(b._id)),
      })),
    };
  }

  const from = board === "weekly" ? weekStart(now) : board === "monthly" ? monthStart(now) : "";
  const sums = board === "alltime" ? allTime : await sumRankPoints(ids, from);
  const ranked = [...sums.entries()]
    .filter(([, s]) => s.rp > 0)
    // ties: more wagered first, then name
    .sort((a, b) => b[1].rp - a[1].rp || b[1].wagered - a[1].wagered || (names.get(a[0]) ?? "").localeCompare(names.get(b[0]) ?? ""))
    .map(([id, s]) => ({
      userId: id,
      username: names.get(id) ?? "player",
      value: s.rp,
      tier: tierOf(id),
      extra: { bestMultiplier: s.bestMultiplier, wagered: s.wagered },
    }));
  return {
    ranked,
    resetsAt: board === "weekly" ? nextWeekStart(now).toISOString() : board === "monthly" ? nextMonthStart(now).toISOString() : null,
  };
}

/**
 * GET /api/users/level — the signed-in player's level (home page header): all-time Rank Points,
 * their tier, the next tier and how far they are towards it, plus the whole ladder.
 */
export async function getMyLevel(req: Request, res: Response): Promise<void> {
  const id = new Types.ObjectId(req.userId!);
  const sums = await sumRankPoints([id], "");
  const rpTotal = sums.get(String(id))?.rp ?? 0;
  const t = tierFor(rpTotal);
  const ladder = [...RANK_TIERS].reverse().map((x) => ({ key: x.key, label: x.label, min: x.min }));
  const idx = ladder.findIndex((x) => x.key === t.key);
  const cur = ladder[idx];
  const next = ladder[idx + 1] ?? null;
  res.json({
    rp: rpTotal,
    tier: { key: t.key, label: t.label },
    next: next ? { key: next.key, label: next.label, at: next.min, needed: Math.max(0, next.min - rpTotal) } : null,
    // 0–1 progress from the current tier's start to the next tier
    progress: next ? Math.min(1, (rpTotal - cur.min) / (next.min - cur.min)) : 1,
    ladder,
  });
}

export async function getLeaderboard(req: Request, res: Response): Promise<void> {
  const board: Board = BOARDS.includes(req.query.board as Board) ? (req.query.board as Board) : "weekly";
  const me = await User.findById(req.userId).select("role vendorId").lean();
  if (!me || me.role !== "user" || !me.vendorId) {
    res.json({ board, top: [], me: null, resetsAt: null });
    return;
  }

  const key = `${String(me.vendorId)}:${board}`;
  let entry = cache.get(key);
  if (!entry || Date.now() - entry.at > CACHE_MS) {
    entry = { at: Date.now(), data: await buildBoard(me.vendorId as Types.ObjectId, board) };
    cache.set(key, entry);
    if (cache.size > 2000) cache.clear(); // simple bound
  }
  const { ranked, resetsAt } = entry.data;

  const myId = String(me._id);
  const top = ranked.slice(0, TOP).map((r, i) => ({
    rank: i + 1,
    username: maskUsername(r.username),
    value: r.value,
    tier: r.tier,
    isMe: r.userId === myId,
  }));
  const i = ranked.findIndex((r) => r.userId === myId);
  let mine: { rank: number; value: number; tier: { key: string; label: string }; toNext: number | null } | null = null;
  if (i >= 0) {
    mine = {
      rank: i + 1,
      value: ranked[i].value,
      tier: ranked[i].tier,
      // points needed to pass the player just above (RP boards only)
      toNext: board !== "bigwins" && i > 0 ? Math.max(1, ranked[i - 1].value - ranked[i].value + 1) : null,
    };
  } else {
    // not ranked yet on this board — still show their tier
    const all = await sumRankPoints([new Types.ObjectId(myId)], "");
    const t = tierFor(all.get(myId)?.rp ?? 0);
    mine = { rank: 0, value: 0, tier: { key: t.key, label: t.label }, toNext: null };
  }
  res.json({ board, top, me: mine, resetsAt });
}

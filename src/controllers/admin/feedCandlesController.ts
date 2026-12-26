import { Request, Response } from "express";
import { Types } from "mongoose";
import { SpinHistory } from "../../models/SpinHistory";
import { TigerStrikeSession } from "../../models/TigerStrikeSession";
import { JackpotHit } from "../../models/JackpotHit";
import { User } from "../../models/User";
import { playerScope, userIdScope, vendorFilter, vendorFilterIds } from "../../middleware/requireStaff";

/**
 * Live Feed → candlestick chart, seen from the PLAYERS' side (like a balance): a losing spin moves it
 * down (red candle), a win moves it up (green candle).
 *
 *  - One player (the search matches exactly one): the player's real balance — open = the balance
 *    before the period's first play, close = the balance after its last ("Balance after"), high /
 *    low = the highest / lowest it reached. Money added or removed between plays shows as a jump.
 *  - Otherwise (all players, a game, several matches): the players' combined result — wins (incl.
 *    rewards and jackpots) minus bets, running from 0 at the start of the period.
 *
 * `per=spin` (one player only): one candle per play instead — open = the balance before it, close =
 * its "Balance after": a loss is red, a win bigger than the bet green (a win equal to the bet is
 * flat).
 *
 * Volume = the period's total bet. Same scope and filters as the feed (a Vendor: its own players).
 * High / low are measured on finer steps inside each candle (FINE below), not spin by spin. Tiger
 * Strike visits count at their last activity. Read-only: nothing here changes any record.
 */

const TIMEFRAMES: Record<string, { size: number; fine: number }> = {
  "1m": { size: 60_000, fine: 10_000 },
  "5m": { size: 300_000, fine: 60_000 },
  "15m": { size: 900_000, fine: 60_000 },
  "1h": { size: 3_600_000, fine: 300_000 },
  "4h": { size: 14_400_000, fine: 900_000 },
  "1d": { size: 86_400_000, fine: 3_600_000 },
};
const DEFAULT_CANDLES = 120;
const MAX_CANDLES = 500;
/** Per-spin candles (one player): the latest this many plays in the period. */
const MAX_SPIN_CANDLES = 1000;

const round2 = (n: number) => Math.round(n * 100) / 100;
const dateParam = (v: unknown): Date | null => {
  if (typeof v !== "string" || !v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** One fine step (in time order). `abs`: real balances (one player) — before its first play, after
 * its last, and the extremes. `rel`: a change of `delta` (all players, or a jackpot on top of a
 * player's balance). */
type Step =
  | { t: number; kind: "abs"; first: number; last: number; hi: number; lo: number; bet: number; spins: number }
  | { t: number; kind: "rel"; delta: number; bet: number; spins: number };

interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  spins: number;
}

export async function getFeedCandles(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const tfKey = typeof req.query.tf === "string" && TIMEFRAMES[req.query.tf] ? req.query.tf : "5m";
  const { size, fine } = TIMEFRAMES[tfKey];
  // The admin's time zone (minutes, as Date.getTimezoneOffset()) — so hour / day candles start at
  // the admin's own local hour / midnight.
  const tz = Math.max(-840, Math.min(840, Number(req.query.tz) || 0));
  const shift = -tz * 60_000;
  const floorTo = (t: number, step: number) => Math.floor((t - shift) / step) * step + shift;

  const gameId = typeof req.query.gameId === "string" && req.query.gameId ? req.query.gameId : undefined;
  const username = typeof req.query.username === "string" ? req.query.username.trim() : "";

  const end = dateParam(req.query.to)?.getTime() ?? Date.now();
  const wanted = Math.min(MAX_CANDLES, Math.max(10, Number(req.query.count) || DEFAULT_CANDLES));
  let start = dateParam(req.query.from)?.getTime() ?? end - wanted * size;
  start = floorTo(Math.max(start, end - MAX_CANDLES * size), size);

  const scope: Record<string, unknown> = { ...(await userIdScope(staff)) };
  // Super Admin: one Vendor's players only (or those without a Vendor)
  const byVendor = await vendorFilter(staff, req.query.vendorId);
  if (byVendor) scope.userId = { $in: await vendorFilterIds(byVendor) };
  let player: { _id: Types.ObjectId; username: string } | null = null;
  if (username) {
    const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const users = await User.find({
      ...playerScope(staff),
      ...(byVendor ?? {}),
      $or: [{ username: { $regex: escaped, $options: "i" } }, { fullName: { $regex: escaped, $options: "i" } }],
    })
      .select("_id username fullName")
      .lean();
    scope.userId = { $in: users.map((u) => u._id) };
    // Exactly one player (or an exact name among several): that player's own balance.
    const exact = users.find((u) => u.username.toLowerCase() === username.toLowerCase() || (u.fullName ?? "").toLowerCase() === username.toLowerCase());
    const one = users.length === 1 ? users[0] : exact ?? null;
    if (one) {
      player = { _id: one._id as Types.ObjectId, username: one.username };
      scope.userId = player._id;
    }
  }

  const range = { $gte: new Date(start), $lte: new Date(end) };
  const bucketOf = (field: string) => ({ $floor: { $divide: [{ $subtract: [{ $toLong: field }, shift] }, fine] } });
  const stepTime = (bucket: number) => bucket * fine + shift;
  const wantSpins = gameId !== "tiger-strike";
  const wantTigerStrike = !gameId || gameId === "tiger-strike";
  const spinMatch = { ...scope, ...(gameId ? { gameId } : {}) };

  const steps: Step[] = [];
  let totalBet = 0;
  let totalPaid = 0;
  /** One player: the balance just before the period (its last play before it), if any. */
  let opening: number | null = null;

  // --- One player, one candle per play: open = balance before it, close = "Balance after" --------
  if (player && req.query.per === "spin") {
    const [spinDocs, tigerStrike, jackpots] = await Promise.all([
      wantSpins
        ? SpinHistory.find({ ...spinMatch, createdAt: range })
            .sort({ createdAt: -1, _id: -1 })
            .limit(MAX_SPIN_CANDLES)
            .select("betAmount winAmount balanceAfter createdAt")
            .lean()
        : [],
      wantTigerStrike
        ? TigerStrikeSession.find({ userId: player._id, hits: { $gt: 0 }, lastActivityAt: range })
            .select("startBalance endBalance wagered won hits lastActivityAt")
            .lean()
        : [],
      wantSpins ? JackpotHit.find({ userId: player._id, status: "paid", ...(gameId ? { gameId } : {}), paidAt: range }).select("amount paidAt").lean() : [],
    ]);
    type Play = { at: number; before: number | null; after: number | null; delta: number; bet: number; won: number; spins: number };
    const plays: Play[] = [
      ...spinDocs.map((d) => ({
        at: d.createdAt.getTime(),
        before: round2(d.balanceAfter - d.winAmount + d.betAmount),
        after: d.balanceAfter,
        delta: d.winAmount - d.betAmount,
        bet: d.betAmount,
        won: d.winAmount,
        spins: 1,
      })),
      ...tigerStrike.map((f) => ({
        at: f.lastActivityAt.getTime(),
        before: f.startBalance,
        after: f.endBalance ?? round2(f.startBalance - f.wagered + f.won),
        delta: f.won - f.wagered,
        bet: f.wagered,
        won: f.won,
        spins: f.hits,
      })),
      // A jackpot payout: on top of the balance just before it.
      ...jackpots.map((j) => ({ at: (j.paidAt ?? new Date()).getTime(), before: null, after: null, delta: j.amount, bet: 0, won: j.amount, spins: 0 })),
    ].sort((a, b) => a.at - b.at);

    const candles: Candle[] = [];
    let level: number | null = null;
    let lastTime = 0;
    for (const p of plays) {
      const open: number = p.before ?? level ?? 0;
      const close: number = p.after ?? round2(open + p.delta);
      level = close;
      // The chart needs one candle per second at most: plays in the same second sit one second apart.
      const time = Math.max(Math.floor(p.at / 1000), lastTime + 1);
      lastTime = time;
      candles.push({ time, open, high: Math.max(open, close), low: Math.min(open, close), close, volume: p.bet, spins: p.spins });
      totalBet += p.bet;
      totalPaid += p.won;
    }
    res.json({
      tf: tfKey,
      sizeSeconds: 0,
      per: "spin",
      mode: "player",
      player: { id: String(player._id), username: player.username },
      candles,
      totals: { bet: round2(totalBet), paid: round2(totalPaid), net: round2(totalPaid - totalBet) },
    });
    return;
  }

  if (player) {
    // --- One player: real balances ---------------------------------------------------------------
    const [spinSteps, tigerStrike, jackpots, before] = await Promise.all([
      wantSpins
        ? SpinHistory.aggregate<{ _id: number; first: number; last: number; hi: number; lo: number; bet: number; paid: number; spins: number }>([
            { $match: { ...spinMatch, createdAt: range } },
            { $sort: { createdAt: 1, _id: 1 } },
            { $addFields: { before: { $add: [{ $subtract: ["$balanceAfter", "$winAmount"] }, "$betAmount"] } } },
            {
              $group: {
                _id: bucketOf("$createdAt"),
                first: { $first: "$before" },
                last: { $last: "$balanceAfter" },
                hi: { $max: { $max: ["$before", "$balanceAfter"] } },
                lo: { $min: { $min: ["$before", "$balanceAfter"] } },
                bet: { $sum: "$betAmount" },
                paid: { $sum: "$winAmount" },
                spins: { $sum: 1 },
              },
            },
          ]).allowDiskUse(true)
        : [],
      wantTigerStrike
        ? TigerStrikeSession.find({ userId: player._id, hits: { $gt: 0 }, lastActivityAt: range })
            .select("startBalance endBalance wagered won hits lastActivityAt")
            .lean()
        : [],
      wantSpins ? JackpotHit.find({ userId: player._id, status: "paid", ...(gameId ? { gameId } : {}), paidAt: range }).select("amount paidAt").lean() : [],
      wantSpins
        ? SpinHistory.findOne({ ...spinMatch, createdAt: { $lt: new Date(start) } })
            .sort({ createdAt: -1 })
            .select("balanceAfter")
            .lean()
        : null,
    ]);
    opening = before?.balanceAfter ?? null;
    for (const s of spinSteps) {
      steps.push({ t: stepTime(s._id), kind: "abs", first: s.first, last: s.last, hi: s.hi, lo: s.lo, bet: s.bet, spins: s.spins });
      totalBet += s.bet;
      totalPaid += s.paid;
    }
    for (const f of tigerStrike) {
      const after = f.endBalance ?? round2(f.startBalance - f.wagered + f.won);
      const t = floorTo(f.lastActivityAt.getTime(), fine);
      steps.push({ t, kind: "abs", first: f.startBalance, last: after, hi: Math.max(f.startBalance, after), lo: Math.min(f.startBalance, after), bet: f.wagered, spins: f.hits });
      totalBet += f.wagered;
      totalPaid += f.won;
    }
    for (const j of jackpots) {
      steps.push({ t: floorTo((j.paidAt ?? new Date()).getTime(), fine), kind: "rel", delta: j.amount, bet: 0, spins: 0 });
      totalPaid += j.amount;
    }
  } else {
    // --- All players: combined result (wins − bets) ------------------------------------------------
    const [spins, tigerStrike, jackpots] = await Promise.all([
      wantSpins
        ? SpinHistory.aggregate<{ _id: number; bet: number; paid: number; spins: number }>([
            { $match: { ...spinMatch, createdAt: range } },
            { $group: { _id: bucketOf("$createdAt"), bet: { $sum: "$betAmount" }, paid: { $sum: "$winAmount" }, spins: { $sum: 1 } } },
          ]).allowDiskUse(true)
        : [],
      wantTigerStrike
        ? TigerStrikeSession.aggregate<{ _id: number; bet: number; paid: number; spins: number }>([
            { $match: { ...scope, hits: { $gt: 0 }, lastActivityAt: range } },
            { $group: { _id: bucketOf("$lastActivityAt"), bet: { $sum: "$wagered" }, paid: { $sum: "$won" }, spins: { $sum: "$hits" } } },
          ])
        : [],
      wantSpins
        ? JackpotHit.aggregate<{ _id: number; paid: number }>([
            { $match: { ...scope, status: "paid", ...(gameId ? { gameId } : {}), paidAt: range } },
            { $group: { _id: bucketOf("$paidAt"), paid: { $sum: "$amount" } } },
          ])
        : [],
    ]);
    for (const r of [...spins, ...tigerStrike]) {
      steps.push({ t: stepTime(r._id), kind: "rel", delta: r.paid - r.bet, bet: r.bet, spins: r.spins });
      totalBet += r.bet;
      totalPaid += r.paid;
    }
    for (const r of jackpots) {
      steps.push({ t: stepTime(r._id), kind: "rel", delta: r.paid, bet: 0, spins: 0 });
      totalPaid += r.paid;
    }
    opening = 0;
  }
  steps.sort((a, b) => a.t - b.t);

  // Candles: a candle for every period from the first known level on (before a player's first play
  // there's nothing to draw); an empty period is a flat candle at the last level.
  const candles: Candle[] = [];
  let level: number | null = opening;
  let i = 0;
  for (let t = start; t <= end; t += size) {
    let open: number | null = null;
    let high = -Infinity;
    let low = Infinity;
    let volume = 0;
    let count = 0;
    while (i < steps.length && steps[i].t < t + size) {
      const s = steps[i++];
      if (s.kind === "abs") {
        if (open === null) open = level ?? s.first;
        high = Math.max(high, open, s.hi);
        low = Math.min(low, open, s.lo);
        level = s.last;
      } else {
        const base = level ?? 0;
        if (open === null) open = base;
        level = base + s.delta;
        high = Math.max(high, open, base, level);
        low = Math.min(low, open, base, level);
      }
      volume += s.bet;
      count += s.spins;
    }
    if (open === null) {
      if (level === null) continue; // nothing known yet
      open = level;
      high = level;
      low = level;
    }
    candles.push({
      time: Math.floor(t / 1000),
      open: round2(open),
      high: round2(high),
      low: round2(low),
      close: round2(level ?? open),
      volume: round2(volume),
      spins: count,
    });
  }

  res.json({
    tf: tfKey,
    sizeSeconds: size / 1000,
    per: "period",
    mode: player ? "player" : "players",
    player: player ? { id: String(player._id), username: player.username } : null,
    candles,
    // Players' side: bet, paid to them (wins + rewards + jackpots), their result (paid − bet).
    totals: { bet: round2(totalBet), paid: round2(totalPaid), net: round2(totalPaid - totalBet) },
  });
}

// ---------------------------------------------------------------------------------------------
// Live Feed → balance line: one point per spin (a line chart, like a price chart).
// ---------------------------------------------------------------------------------------------

/** Most points one line shows (the latest ones in the period). */
const MAX_LINE_POINTS = 5000;

/**
 * GET /api/admin/spins/balance-line — the Live Feed's line chart: one point per play, in time order.
 *  - One player (the search matches exactly one): `value` = their real "Balance after" each spin.
 *  - Otherwise: all players' combined result (wins − bets, incl. rewards and jackpots) running
 *    from 0 at the start of the period.
 * Each point: its time, value, the change that play made, its bet and win. Tiger Strike visits are one
 * point each (at their last shot), jackpot payouts one point each. Same scope / filters as the feed.
 * Read-only.
 */
export async function getFeedBalanceLine(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const gameId = typeof req.query.gameId === "string" && req.query.gameId ? req.query.gameId : undefined;
  const username = typeof req.query.username === "string" ? req.query.username.trim() : "";
  const end = dateParam(req.query.to)?.getTime() ?? Date.now();
  const start = dateParam(req.query.from)?.getTime() ?? end - 86_400_000;

  const scope: Record<string, unknown> = { ...(await userIdScope(staff)) };
  // Super Admin: one Vendor's players only (or those without a Vendor)
  const byVendor = await vendorFilter(staff, req.query.vendorId);
  if (byVendor) scope.userId = { $in: await vendorFilterIds(byVendor) };
  let player: { _id: Types.ObjectId; username: string } | null = null;
  if (username) {
    const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const users = await User.find({
      ...playerScope(staff),
      ...(byVendor ?? {}),
      $or: [{ username: { $regex: escaped, $options: "i" } }, { fullName: { $regex: escaped, $options: "i" } }],
    })
      .select("_id username fullName")
      .lean();
    scope.userId = { $in: users.map((u) => u._id) };
    const exact = users.find((u) => u.username.toLowerCase() === username.toLowerCase() || (u.fullName ?? "").toLowerCase() === username.toLowerCase());
    const one = users.length === 1 ? users[0] : exact ?? null;
    if (one) {
      player = { _id: one._id as Types.ObjectId, username: one.username };
      scope.userId = player._id;
    }
  }

  const range = { $gte: new Date(start), $lte: new Date(end) };
  const wantSpins = gameId !== "tiger-strike";
  const wantTigerStrike = !gameId || gameId === "tiger-strike";
  const spinMatch = { ...scope, ...(gameId ? { gameId } : {}) };

  const [spinDocs, tigerStrike, jackpots] = await Promise.all([
    wantSpins
      ? SpinHistory.find({ ...spinMatch, createdAt: range })
          .sort({ createdAt: -1, _id: -1 })
          .limit(MAX_LINE_POINTS)
          .select("betAmount winAmount balanceAfter createdAt gameId")
          .lean()
      : [],
    wantTigerStrike
      ? TigerStrikeSession.find({ ...scope, hits: { $gt: 0 }, lastActivityAt: range })
          .select("startBalance endBalance wagered won lastActivityAt")
          .lean()
      : [],
    wantSpins
      ? JackpotHit.find({ ...scope, status: "paid", ...(gameId ? { gameId } : {}), paidAt: range }).select("amount paidAt gameId").lean()
      : [],
  ]);
  const oldestShown = spinDocs.length ? spinDocs[spinDocs.length - 1].createdAt : null;
  const truncated = spinDocs.length === MAX_LINE_POINTS;

  type Play = { at: number; after: number | null; delta: number; bet: number; won: number; gameId: string };
  const plays: Play[] = [
    ...spinDocs.map((d) => ({ at: d.createdAt.getTime(), after: d.balanceAfter, delta: d.winAmount - d.betAmount, bet: d.betAmount, won: d.winAmount, gameId: d.gameId })),
    ...tigerStrike.map((f) => ({
      at: f.lastActivityAt.getTime(),
      after: f.endBalance ?? round2(f.startBalance - f.wagered + f.won),
      delta: f.won - f.wagered,
      bet: f.wagered,
      won: f.won,
      gameId: "tiger-strike",
    })),
    ...jackpots.map((j) => ({ at: (j.paidAt ?? new Date()).getTime(), after: null, delta: j.amount, bet: 0, won: j.amount, gameId: j.gameId ?? "" })),
  ]
    .filter((p) => !truncated || !oldestShown || p.at >= oldestShown.getTime())
    .sort((a, b) => a.at - b.at);

  // All players: the result before the first shown spin (when the period has more spins than shown).
  let level = 0;
  if (!player && truncated && oldestShown) {
    const earlier = await SpinHistory.aggregate<{ r: number }>([
      { $match: { ...spinMatch, createdAt: { $gte: new Date(start), $lt: oldestShown } } },
      { $group: { _id: null, r: { $sum: { $subtract: ["$winAmount", "$betAmount"] } } } },
    ]);
    level = earlier[0]?.r ?? 0;
  }

  const points: { at: number; value: number; change: number; bet: number; won: number; gameId: string }[] = [];
  let totalBet = 0;
  let totalWon = 0;
  for (const p of plays) {
    const before = level;
    // One player: the real balance after the play (a jackpot: on top of the balance before it).
    level = player ? (p.after ?? round2(level + p.delta)) : round2(level + p.delta);
    points.push({
      at: Math.floor(p.at / 1000),
      value: round2(level),
      // A player's first point shows the play's own change (not the jump from "no balance yet").
      change: round2(player && points.length === 0 ? p.delta : level - before),
      bet: round2(p.bet),
      won: round2(p.won),
      gameId: p.gameId,
    });
    totalBet += p.bet;
    totalWon += p.won;
  }

  res.json({
    mode: player ? "player" : "players",
    player: player ? { id: String(player._id), username: player.username } : null,
    points,
    truncated,
    totals: { bet: round2(totalBet), paid: round2(totalWon), net: round2(totalWon - totalBet) },
  });
}

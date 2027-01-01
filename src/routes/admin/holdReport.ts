import { Router } from "express";
import { Types } from "mongoose";
import { asyncHandler } from "../../utils/asyncHandler";
import { User } from "../../models/User";
import { SpinHistory } from "../../models/SpinHistory";
import { BalanceAdjustment } from "../../models/BalanceAdjustment";
import { HoldCycleLog } from "../../models/HoldCycleLog";
import { vendorInScope } from "../../middleware/requireStaff";
import { HOLD_STAGE_COUNT, cycleOf, holdPool, holdRulesOf, holdTargetRtp, houseHoldPool, phaseProgress, vendorHold } from "../../services/houseHold";

/**
 * Dashboard → Hold Report (the Super Admin: every Vendor; an account given "hold_report.view": a
 * Vendor only itself, a distributor / sub-distributor only the Vendors under it). Everything from the
 * real records for one Vendor:
 *  - its benchmark pool and house hold pool now, and where its Game Hold cycle is (segment,
 *    collect / release, progress);
 *  - every finished collect / release phase (models/HoldCycleLog.ts) and their totals per segment;
 *  - its players' spins in the range (bet, won, RTP);
 *  - each player's money in (deposits: every balance added by staff, starting balances, bonuses)
 *    and out (removed, withdrawn) against their balance — now and at its highest — so you can see
 *    who ever got above what they put in.
 */
const router = Router();

const NO_VENDOR = "none";
const round = (n: number) => Math.round(n * 100) / 100;
const RANGES: Record<string, number | null> = { today: 0, "7d": 7, "30d": 30, all: null };

function rangeStart(range: string): Date | null {
  const days = RANGES[range];
  if (days === undefined || days === null) return null;
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return d;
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

/** GET /api/admin/hold-report?vendor=<id|none>&range=today|7d|30d|all
 *  or …&from=YYYY-MM-DD&to=YYYY-MM-DD (a custom date range, both days included; overrides range). */
router.get(
  "/",
  asyncHandler(async (req, res) => {
    const staff = req.staff!;
    const vendors = (await User.find({ role: "vendor", deletedAt: null }).select("username").sort({ username: 1 }).lean()).filter((v) => vendorInScope(staff, v._id));
    // only the vendors this account may see; anything else asked for falls back to the first of them
    const options = [
      ...vendors.map((v) => ({ vendorKey: String(v._id), vendor: v.username })),
      ...(staff.role === "admin" ? [{ vendorKey: NO_VENDOR, vendor: "No vendor" }] : []),
    ];
    if (!options.length) return void res.status(404).json({ error: "There are no vendors under your account yet." });
    const vendorKey = typeof req.query.vendor === "string" && options.some((o) => o.vendorKey === req.query.vendor) ? req.query.vendor : options[0].vendorKey;
    const range = typeof req.query.range === "string" && req.query.range in RANGES ? req.query.range : "today";
    const custom = customRange(req.query as Record<string, unknown>);
    const since = custom ? custom.start : rangeStart(range);
    const until = custom ? custom.end : null;
    const between = (): Record<string, Date> => ({ ...(since ? { $gte: since } : {}), ...(until ? { $lt: until } : {}) });
    const vendorId = vendorKey === NO_VENDOR ? null : new Types.ObjectId(vendorKey);

    // --- the hold now ---------------------------------------------------------------------------
    const doc = await vendorHold(vendorId);
    const rules = holdRulesOf(doc);
    const pool = holdPool(doc);
    const cycle = rules ? cycleOf(rules, doc) : null;
    const progress = rules && cycle ? phaseProgress(rules, cycle, pool) : null;
    const hold = {
      mode: rules ? ("hold" as const) : ("normal" as const),
      /** The benchmark pool (in play). */
      hold: round(pool),
      /** The house hold pool (kept by the house, out of play). */
      housePool: round(houseHoldPool(doc)),
      payable: round(doc.payable),
      stages: rules?.stages ?? doc.setting?.stages ?? null,
      // the RTPs of the segment the pool is in now (each segment has its own)
      rtpMin: rules && cycle ? rules.stages[cycle.stage].collectRtp : doc.setting?.rtpMin ?? null,
      rtpMax: rules && cycle ? rules.stages[cycle.stage].releaseRtp : doc.setting?.rtpMax ?? null,
      current:
        rules && cycle && progress
          ? {
              stage: cycle.stage + 1,
              phase: cycle.phase,
              done: round(Math.max(progress.done, 0)),
              amount: progress.amount,
              targetRtp: round(holdTargetRtp(rules, cycle, pool)),
              startedAt: doc.phaseStartedAt ?? null,
              startHold: round(cycle.mark),
              wagered: typeof doc.phaseWagered === "number" ? round(doc.wagered - doc.phaseWagered) : null,
              won: typeof doc.phaseWon === "number" ? round(doc.won - doc.phaseWon) : null,
            }
          : null,
    };

    // --- finished phases ------------------------------------------------------------------------
    const logMatch: Record<string, unknown> = { vendorKey };
    if (since || until) logMatch.endedAt = between();
    const logs = await HoldCycleLog.find(logMatch).sort({ endedAt: -1 }).limit(500).lean();
    // one row per segment (all HOLD_STAGE_COUNT, even before a vendor has saved them all), plus the
    // added ones — also those deleted since, when they have phases in the range
    const stageRows = Math.max(HOLD_STAGE_COUNT, hold.stages?.length ?? 0, ...logs.map((l) => l.stage));
    const perStage = Array.from({ length: stageRows }, (_, i) => i + 1).map((stage) => ({ stage, collects: 0, releases: 0, collected: 0, released: 0, toHouse: 0, fromHouse: 0 }));
    let collected = 0;
    let released = 0;
    let toHouse = 0;
    let fromHouse = 0;
    for (const l of logs) {
      const change = l.endHold - l.startHold;
      const row = perStage[l.stage - 1];
      // a release's % to the house hold pool; a collect's top-up from it for a bigger release
      toHouse += l.vendorShare ?? 0;
      fromHouse += l.returnedToHold ?? 0;
      if (row) {
        row.toHouse += l.vendorShare ?? 0;
        row.fromHouse += l.returnedToHold ?? 0;
      }
      if (l.phase === "collect") {
        collected += change;
        if (row) {
          row.collected += change;
          if (l.endedBy === "done") row.collects++;
        }
      } else {
        released += -change;
        if (row) {
          row.released += -change;
          if (l.endedBy === "done") row.releases++;
        }
      }
    }
    const cyclesDone = logs.filter((l) => l.phase === "pay" && l.stage === 4 && l.endedBy === "done").length;

    // --- spins in the range ---------------------------------------------------------------------
    const spinMatch: Record<string, unknown> = { vendorId };
    if (since || until) spinMatch.createdAt = between();
    const [spinRow] = await SpinHistory.aggregate<{ spins: number; wagered: number; won: number; wins: number; players: string[] }>([
      { $match: spinMatch },
      {
        $group: {
          _id: null,
          spins: { $sum: 1 },
          wagered: { $sum: "$betAmount" },
          won: { $sum: "$winAmount" },
          wins: { $sum: { $cond: [{ $gt: ["$winAmount", 0] }, 1, 0] } },
          players: { $addToSet: "$userId" },
        },
      },
    ]).allowDiskUse(true);
    const spins = {
      spins: spinRow?.spins ?? 0,
      wagered: round(spinRow?.wagered ?? 0),
      won: round(spinRow?.won ?? 0),
      rtp: spinRow && spinRow.wagered > 0 ? round((spinRow.won / spinRow.wagered) * 100) : null,
      hitRate: spinRow && spinRow.spins > 0 ? round((spinRow.wins / spinRow.spins) * 100) : null,
      players: spinRow?.players.length ?? 0,
    };

    // --- players: money in / out against their balance (all time) --------------------------------
    const users = await User.find({ role: "user", vendorId: vendorId ?? null, deletedAt: null }).select("username balance createdAt").lean();
    const ids = users.map((u) => u._id);
    const [adjustments, playerSpins] = await Promise.all([
      BalanceAdjustment.find({ userId: { $in: ids } }).select("userId delta type createdAt").sort({ createdAt: 1 }).lean(),
      SpinHistory.find({ userId: { $in: ids } }).select("userId betAmount winAmount balanceAfter createdAt").sort({ createdAt: 1 }).lean(),
    ]);
    type Acc = { deposited: number; removed: number; bet: number; won: number; spins: number; peak: number; peakAbove: number; lastSpinAt: Date | null };
    const acc = new Map<string, Acc>(
      users.map((u) => [String(u._id), { deposited: 0, removed: 0, bet: 0, won: 0, spins: 0, peak: 0, peakAbove: -Infinity, lastSpinAt: null }])
    );
    // walk both lists in time order: the balance after each spin against the money put in so far
    let ai = 0;
    const net = new Map<string, number>();
    const applyAdjustment = (a: (typeof adjustments)[number]) => {
      const key = String(a.userId);
      const p = acc.get(key);
      if (!p) return;
      if (a.delta >= 0) p.deposited += a.delta;
      else p.removed += -a.delta;
      net.set(key, (net.get(key) ?? 0) + a.delta);
    };
    for (const s of playerSpins) {
      while (ai < adjustments.length && adjustments[ai].createdAt <= s.createdAt) applyAdjustment(adjustments[ai++]);
      const key = String(s.userId);
      const p = acc.get(key);
      if (!p) continue;
      p.bet += s.betAmount;
      p.won += s.winAmount;
      p.spins++;
      p.lastSpinAt = s.createdAt;
      p.peak = Math.max(p.peak, s.balanceAfter);
      p.peakAbove = Math.max(p.peakAbove, s.balanceAfter - (net.get(key) ?? 0));
    }
    while (ai < adjustments.length) applyAdjustment(adjustments[ai++]);

    const players = users
      .map((u) => {
        const p = acc.get(String(u._id))!;
        const netIn = p.deposited - p.removed;
        const nowAbove = u.balance - netIn;
        return {
          userId: String(u._id),
          username: u.username,
          deposited: round(p.deposited),
          removed: round(p.removed),
          balance: round(u.balance),
          /** balance − (deposited − removed): above 0 = up on what they put in */
          nowAbove: round(nowAbove),
          peakBalance: round(p.peak),
          /** the most they were ever up on what they had put in so far */
          peakAbove: p.spins > 0 ? round(p.peakAbove) : null,
          spins: p.spins,
          bet: round(p.bet),
          won: round(p.won),
          rtp: p.bet > 0 ? round((p.won / p.bet) * 100) : null,
          lastSpinAt: p.lastSpinAt,
        };
      })
      .filter((p) => p.spins > 0 || p.deposited > 0)
      .sort((a, b) => (b.peakAbove ?? -Infinity) - (a.peakAbove ?? -Infinity));

    const played = players.filter((p) => p.spins > 0);
    const summary = {
      players: played.length,
      everAbove: played.filter((p) => (p.peakAbove ?? 0) > 0).length,
      above50: played.filter((p) => (p.peakAbove ?? 0) >= 50).length,
      nowAbove: played.filter((p) => p.nowAbove > 0).length,
      deposited: round(players.reduce((s, p) => s + p.deposited, 0)),
      removed: round(players.reduce((s, p) => s + p.removed, 0)),
      balances: round(players.reduce((s, p) => s + p.balance, 0)),
      negativeBalances: players.filter((p) => p.balance < 0).length,
    };

    res.json({
      vendors: options,
      vendorKey,
      range,
      hold,
      /** collected = players' net loss in the collects; released = paid back in the releases;
       * toHouse = moved to the house hold pool after releases; fromHouse = taken from it to top up
       * releases bigger than the benchmark pool; kept = toHouse − fromHouse. */
      totals: {
        collected: round(collected),
        released: round(released),
        toHouse: round(toHouse),
        fromHouse: round(fromHouse),
        kept: round(toHouse - fromHouse),
        cyclesDone,
        phases: logs.length,
      },
      perStage: perStage.map((r) => ({
        ...r,
        collected: round(r.collected),
        released: round(r.released),
        toHouse: round(r.toHouse),
        fromHouse: round(r.fromHouse),
      })),
      log: logs.slice(0, 100).map((l) => ({
        stage: l.stage,
        phase: l.phase,
        amount: l.amount,
        change: round(l.endHold - l.startHold),
        toHouse: round(l.vendorShare ?? 0),
        fromHouse: round(l.returnedToHold ?? 0),
        startHold: round(l.startHold),
        endHold: round(l.endHold),
        wagered: l.wagered,
        won: l.won,
        rtp: l.wagered && l.won !== null ? round((l.won / l.wagered) * 100) : null,
        startedAt: l.startedAt,
        endedAt: l.endedAt,
        endedBy: l.endedBy,
      })),
      spins,
      summary,
      players,
    });
  })
);

export default router;

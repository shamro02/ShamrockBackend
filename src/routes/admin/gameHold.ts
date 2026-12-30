import { Router } from "express";
import { Types } from "mongoose";
import { asyncHandler } from "../../utils/asyncHandler";
import { VendorGameHold } from "../../models/VendorGameHold";
import { User } from "../../models/User";
import {
  ALL_GAMES,
  DEFAULT_HOLD_STAGES,
  DEFAULT_HOUSE_PERCENT,
  impliedHousePercent,
  scaleReleases,
  HOLD_STAGE_COUNT,
  MAX_HOLD_STAGES,
  savedStages,
  PAY_SPIN_CAP_PERCENT,
  PAY_SPIN_MIN_BET_X,
  cycleOf,
  holdPool,
  holdRulesOf,
  houseHoldPool,
  logHoldPhase,
  holdTargetRtp,
  phaseProgress,
  vendorHold,
} from "../../services/houseHold";

/**
 * Dashboard → Game Hold (Super Admin only — mounted behind requireAdminStaff): EACH Vendor has its
 * own setting — normal play, or Game Hold mode with its own segments (HOLD_STAGE_COUNT = 7, plus added ones up to MAX_HOLD_STAGES) (collect to $ / release $ /
 * collect and release RTP / % of what's left to the house hold pool, played in turn and then from
 * segment 1 again) — for its benchmark pool (all its games; every game keeps its own RTP). Players
 * without a Vendor ("none") have one too. Saved on the Vendor's hold (models/VendorGameHold.ts
 * `setting`). services/houseHold.ts has the rules.
 */
const router = Router();

const DEFAULTS = {
  enabled: false,
  housePercent: DEFAULT_HOUSE_PERCENT,
  stages: DEFAULT_HOLD_STAGES.map((st) => ({ collect: st.collect, release: st.release, collectRtp: st.collectRtp ?? 60, releaseRtp: st.releaseRtp ?? 100, percent: st.percent ?? 0 })),
};
const round = (n: number) => Math.round(n * 100) / 100;
const NO_VENDOR = "none";

type HoldDoc = Awaited<ReturnType<typeof vendorHold>>;
const rowOf = (vendorKey: string, vendor: string, doc: HoldDoc) => {
  const s = doc.setting;
  const rules = holdRulesOf(doc);
  const pool = holdPool(doc);
  const cycle = rules ? cycleOf(rules, doc) : null;
  const progress = rules && cycle ? phaseProgress(rules, cycle, pool) : null;
  return {
    vendorKey,
    vendor,
    /** The benchmark pool: bets − wins − the house hold pool (the money in play) */
    hold: round(pool),
    /** The house hold pool: what the house kept from the segments (out of play) */
    housePool: round(houseHoldPool(doc)),
    /** bets × each game's RTP − wins: what normal play can still pay */
    payable: round(doc.payable),
    phase: doc.phase ?? "collect",
    /** Game Hold mode on: the segment (from 1), and how far its current phase has got. */
    cycle:
      rules && cycle && progress
        ? {
            stage: cycle.stage + 1,
            phase: cycle.phase,
            done: round(Math.max(progress.done, 0)),
            amount: progress.amount,
            targetRtp: round(holdTargetRtp(rules, cycle, pool)),
          }
        : null,
    setting: s
      ? {
          enabled: !!s.enabled,
          // each segment's own RTPs (older ones: the general rtpMin / rtpMax) and its %. Saved with
          // fewer segments (from when there were 4): the rest filled with the defaults to edit.
          stages: [...savedStages(s.stages), ...DEFAULT_HOLD_STAGES.slice(savedStages(s.stages).length)].map((st) => ({
            collect: st.collect,
            release: st.release,
            collectRtp: typeof st.collectRtp === "number" ? st.collectRtp : s.rtpMin,
            releaseRtp: typeof st.releaseRtp === "number" ? st.releaseRtp : s.rtpMax,
            percent: typeof st.percent === "number" ? st.percent : 0,
          })),
          // saved before the house % existed: what its releases give over a cycle
          housePercent: typeof s.housePercent === "number" ? s.housePercent : impliedHousePercent(savedStages(s.stages)),
          /** How many segments the saved setting plays (fewer than HOLD_STAGE_COUNT: saved before there were that many). */
          savedSegments: savedStages(s.stages).length,
          updatedAt: s.updatedAt ?? null,
        }
      : { ...DEFAULTS, savedSegments: HOLD_STAGE_COUNT, updatedAt: null },
  };
};

/** GET /api/admin/game-hold — every Vendor's pools and its own setting. */
router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const vendors = await User.find({ role: "vendor", deletedAt: null }).select("username").sort({ username: 1 }).lean();
    const rows = await Promise.all([
      ...vendors.map(async (v) => rowOf(String(v._id), v.username, await vendorHold(v._id))),
      (async () => rowOf(NO_VENDOR, "No vendor", await vendorHold(null)))(),
    ]);
    res.json({
      paySpinCapPercent: PAY_SPIN_CAP_PERCENT,
      paySpinMinBetX: PAY_SPIN_MIN_BET_X,
      /** What the dashboard's Default button fills in. */
      defaults: DEFAULTS,
      /** The most segments a setting can have. */
      maxSegments: MAX_HOLD_STAGES,
      // players without a Vendor only when there are any bets (or a setting) for them
      vendors: rows.filter((r) => r.vendorKey !== NO_VENDOR || r.hold !== 0 || r.payable !== 0 || r.setting.enabled),
    });
  })
);

/** PUT /api/admin/game-hold/:vendorKey { enabled, housePercent, stages: [{ collect, release, collectRtp, releaseRtp }] × 7 to 20 }
 * — the releases are scaled to (100 − housePercent)% of the collects; every segment's % to house is 100.
 * — changing only RTPs or percents keeps the segment the pool is in (they apply right away).
 * — vendorKey is the Vendor's id, or "none" for players without a Vendor. */
router.put(
  "/:vendorKey",
  asyncHandler(async (req, res) => {
    const { vendorKey } = req.params;
    let vendorId: Types.ObjectId | null = null;
    if (vendorKey !== NO_VENDOR) {
      if (!Types.ObjectId.isValid(vendorKey)) return void res.status(400).json({ error: "Invalid vendor" });
      const vendor = await User.findOne({ _id: vendorKey, role: "vendor", deletedAt: null }).select("_id").lean();
      if (!vendor) return void res.status(404).json({ error: "Vendor not found" });
      vendorId = vendor._id as Types.ObjectId;
    }
    const b = req.body ?? {};
    const enabled = b.enabled === true;
    const rawStages: unknown[] = Array.isArray(b.stages) ? b.stages : [];
    // every segment sends all that's left to the house hold pool; the house's share is set by
    // housePercent, which scales the releases (their shape kept) to (100 − it)% of the collects
    const stages = rawStages.map((st: any) => ({
      collect: Number(st?.collect),
      release: Number(st?.release),
      collectRtp: Number(st?.collectRtp),
      releaseRtp: Number(st?.releaseRtp),
      percent: 100,
    }));
    const housePercent = b.housePercent === undefined || b.housePercent === null || b.housePercent === "" ? DEFAULT_HOUSE_PERCENT : Number(b.housePercent);
    if (!Number.isFinite(housePercent) || housePercent < 0 || housePercent >= 100) {
      return void res.status(400).json({ error: "The house % must be from 0 to below 100" });
    }
    if (stages.length < HOLD_STAGE_COUNT || stages.length > MAX_HOLD_STAGES) {
      return void res.status(400).json({ error: `There must be ${HOLD_STAGE_COUNT} to ${MAX_HOLD_STAGES} segments` });
    }
    if (!stages.flatMap((st) => [st.collect, st.release, st.collectRtp, st.releaseRtp, st.percent]).every(Number.isFinite)) {
      return void res.status(400).json({ error: "Every field must be a number" });
    }
    const doc = await vendorHold(vendorId); // makes sure the hold exists (built from its history)
    if (enabled) {
      for (const [i, st] of stages.entries()) {
        const n = i + 1;
        if (st.collect <= 0) return void res.status(400).json({ error: `Segment ${n}: the collect amount must be above 0` });
        if (st.release <= 0) return void res.status(400).json({ error: `Segment ${n}: the release amount must be above 0` });
        if (st.collectRtp < 0 || st.collectRtp >= 100) {
          return void res.status(400).json({ error: `Segment ${n}: collect RTP must be from 0 to below 100%, or the pool can never grow` });
        }
        if (st.releaseRtp < 100 || st.releaseRtp > 300) {
          return void res.status(400).json({ error: `Segment ${n}: release RTP must be from 100% to 300%, or the pool can never come down` });
        }
      }
      // a release bigger than what the segment holds takes the rest from the house hold pool — even
      // below 0, so there's nothing to check here
    }
    const scaled = scaleReleases(stages.map((st) => st.collect), stages.map((st) => st.release), housePercent);
    stages.forEach((st, i) => (st.release = scaled[i]));
    const setting = {
      enabled,
      housePercent: round(housePercent),
      stages: stages.map((st) => ({
        collect: round(st.collect),
        release: round(st.release),
        collectRtp: round(st.collectRtp),
        releaseRtp: round(st.releaseRtp),
        percent: round(st.percent),
      })),
      // kept (segment 1's) for anything that still reads the general pair
      rtpMin: round(stages[0].collectRtp),
      rtpMax: round(stages[0].releaseRtp),
      updatedBy: req.staff!.username,
      updatedAt: new Date(),
    };
    // Switching it on, or changing the amounts, starts over at segment 1 with the benchmark pool as
    // it is now. Only RTPs / percents changed (or switched off) → the cycle carries on as it was.
    const before = doc.setting;
    const sameStages =
      !!before?.stages &&
      before.stages.length === setting.stages.length &&
      before.stages.every((st, i) => st.collect === setting.stages[i].collect && st.release === setting.stages[i].release);
    const restart = enabled && (!before?.enabled || !sameStages);
    // a cycle that was running is logged as cut short
    const oldRules = holdRulesOf(doc);
    if (restart && oldRules && typeof doc.holdMark === "number") await logHoldPhase(vendorKey, oldRules, cycleOf(oldRules, doc), doc, "restart");
    const update = restart
      ? {
          setting,
          phase: "collect" as const,
          holdStage: 0,
          holdMark: holdPool(doc),
          phaseStartedAt: new Date(),
          phaseWagered: doc.wagered,
          phaseWon: doc.won,
        }
      : { setting };
    const saved = await VendorGameHold.findOneAndUpdate({ vendorKey, gameId: ALL_GAMES }, { $set: update }, { new: true }).lean();
    res.json({ vendor: rowOf(vendorKey, "", saved as HoldDoc) });
  })
);

export default router;

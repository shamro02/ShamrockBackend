import { Types } from "mongoose";
import { VendorGameHold } from "../models/VendorGameHold";
import { HoldCycleLog } from "../models/HoldCycleLog";
import { SpinHistory } from "../models/SpinHistory";
import { ClientRtpConfig } from "../models/ClientRtpConfig";
import { VendorRtpConfig } from "../models/VendorRtpConfig";
import { TigerStrikeSession } from "../models/TigerStrikeSession";
import { TigerStrikeConfig } from "../models/TigerStrikeConfig";
import { playerVendorId } from "./vendorAccess";
import { noteRecoverySpin, recoveryOf } from "./playerRecovery";
import { activeBoost, countBoostSpin, type ActiveBoost, BOOST_LOSS_PERCENT, BOOST_OVERSHOOT_X } from "./rewardBoost";
import { NON_SLOT_GAMES } from "./jackpot";
import { defaultTargetOf, isKenoGame, kenoTargetOf, rtpConfigIdOf } from "./kenoRtp";

/**
 * Each Vendor has ONE house hold for all its games (models/VendorGameHold.ts, gameId ALL_GAMES):
 *   payable += bet × that game's RTP%   for every paid spin of the Vendor's players, in any game,
 *   payable −= win                       for every win, in any game.
 * Every game keeps its own RTP (what a bet adds); the money is one pot per Vendor. A win is never
 * credited above what's payable, so:
 *  - a Vendor's players only ever win out of what that Vendor's own players bet — never out of
 *    another Vendor's hold;
 *  - the house always keeps its (100 − RTP) % of every bet.
 * A new Vendor starts at 0. The first time a Vendor's hold is used it's built from its old per-game
 * holds (added together) and, for games that never had one, from the spins already recorded.
 * Player Rewards (the admin's gifts) are paid in full but taken out of the hold too — it can go
 * below 0 then, and the Vendor's players can't win from it until it's back up.
 */

const NO_VENDOR = "none";
/** Used when a game's config has no RTP target saved. */
export const DEFAULT_HOLD_RTP_PERCENT = 75;
const RTP_CACHE_MS = 60_000;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
const floorCents = (n: number) => Math.floor(n * 100 + 1e-6) / 100;

type ConfigDoc = { config?: unknown; altConfig?: unknown; useAlt?: boolean } | null | undefined;
function targetOf(doc: ConfigDoc): number | null {
  if (!doc) return null;
  const active = (doc.useAlt && doc.altConfig ? doc.altConfig : doc.config) as Record<string, unknown> | null;
  const t = active?.targetRtpPercent ?? active?.rtpPercent;
  return typeof t === "number" && Number.isFinite(t) ? t : null;
}

const rtpCache = new Map<string, { value: number; expiresAt: number }>();

/** The RTP % the Vendor's players play this game on (its own settings, else the shared ones). */
export async function holdRtpPercent(vendorId: Types.ObjectId | null, gameId: string): Promise<number> {
  const configId = rtpConfigIdOf(gameId);
  // by game, not config: each Keno game has its own target in the config they share
  const key = `${vendorId ?? NO_VENDOR}|${gameId}`;
  const hit = rtpCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const own = vendorId ? await VendorRtpConfig.findOne({ vendorId, gameId: configId }).lean() : null;
  let raw: number;
  if (configId === "tiger-strike" && !own) {
    // Tiger Strike keeps its shared settings in their own collection
    const tigerStrike = await TigerStrikeConfig.findOne({ gameId: "tiger-strike" }).select("rtpPercent").lean();
    raw = typeof tigerStrike?.rtpPercent === "number" ? tigerStrike.rtpPercent : DEFAULT_HOLD_RTP_PERCENT;
  } else {
    const doc = own ?? (await ClientRtpConfig.findOne({ gameId: configId }).lean());
    raw = isKenoGame(gameId) ? kenoTargetOf(doc, gameId) : targetOf(doc) ?? defaultTargetOf(gameId) ?? DEFAULT_HOLD_RTP_PERCENT;
  }
  const value = Math.min(Math.max(raw, 0), 100);
  rtpCache.set(key, { value, expiresAt: Date.now() + RTP_CACHE_MS });
  return value;
}

/** Forget cached RTPs (after an admin saves RTP settings). */
export function clearHoldRtpCache(): void {
  rtpCache.clear();
}

const keyOf = (vendorId: Types.ObjectId | null) => (vendorId ? String(vendorId) : NO_VENDOR);

/** The gameId of a Vendor's one hold for all its games (older per-game holds use the game's id). */
export const ALL_GAMES = "all";

/**
 * The Vendor's hold, created the first time it's needed: its old per-game holds added together
 * (they're left in place, unused), plus — for each game that never had one — that game's recorded
 * spins (bets × the game's RTP − wins).
 */
async function holdDoc(vendorId: Types.ObjectId | null) {
  const vendorKey = keyOf(vendorId);
  const existing = await VendorGameHold.findOne({ vendorKey, gameId: ALL_GAMES }).lean();
  if (existing) return existing;

  const legacy = await VendorGameHold.find({ vendorKey, gameId: { $ne: ALL_GAMES } }).lean();
  let wagered = 0;
  let won = 0;
  let payable = 0;
  for (const h of legacy) {
    wagered += h.wagered;
    won += h.won;
    payable += h.payable;
  }
  const covered = new Set(legacy.map((h) => h.gameId));
  // Tiger Strike records its play per visit (TigerStrikeSession), every other game per spin
  const [spinRows, tigerStrikeRows] = await Promise.all([
    SpinHistory.aggregate<{ _id: string; wagered: number; won: number }>([
      { $match: { vendorId: vendorId ?? null, rewardId: null } },
      { $group: { _id: "$gameId", wagered: { $sum: "$betAmount" }, won: { $sum: "$winAmount" } } },
    ]).allowDiskUse(true),
    TigerStrikeSession.aggregate<{ _id: null; wagered: number; won: number }>([
      { $match: { vendorId: vendorId ?? null } },
      { $group: { _id: null, wagered: { $sum: "$wagered" }, won: { $sum: "$won" } } },
    ]).allowDiskUse(true),
  ]);
  const rows = [...spinRows, ...tigerStrikeRows.map((f) => ({ ...f, _id: "tiger-strike" }))];
  for (const r of rows) {
    if (covered.has(r._id)) continue;
    const rtp = await holdRtpPercent(vendorId, r._id);
    wagered += r.wagered;
    won += r.won;
    payable += (r.wagered * rtp) / 100 - r.won;
  }
  try {
    await VendorGameHold.create({ vendorKey, gameId: ALL_GAMES, wagered: round4(wagered), won: round4(won), payable: round4(payable) });
  } catch (err: any) {
    if (err?.code !== 11000) throw err; // created at the same moment by another spin — fine
  }
  return (await VendorGameHold.findOne({ vendorKey, gameId: ALL_GAMES }).lean())!;
}

/** A Vendor's hold for the admin pages (created from its history if it doesn't exist yet). */
export async function vendorHold(vendorId: Types.ObjectId | null) {
  return holdDoc(vendorId);
}

/** A new Vendor starts in Game Hold mode with the default segments (DEFAULT_HOLD_STAGES) and house %,
 * at segment 1 collecting — same as the admin switching it on with Default. Does nothing if the
 * Vendor's hold already has a setting. */
export async function startDefaultHold(vendorId: Types.ObjectId): Promise<void> {
  const doc = await holdDoc(vendorId);
  if (doc.setting) return;
  const stages = DEFAULT_HOLD_STAGES.map((st) => ({
    collect: st.collect,
    release: st.release,
    collectRtp: st.collectRtp ?? 60,
    releaseRtp: st.releaseRtp ?? 100,
    percent: 100,
  }));
  const scaled = scaleReleases(stages.map((st) => st.collect), stages.map((st) => st.release), DEFAULT_HOUSE_PERCENT);
  stages.forEach((st, i) => (st.release = scaled[i]));
  await VendorGameHold.updateOne(
    { vendorKey: keyOf(vendorId), gameId: ALL_GAMES, setting: null },
    {
      $set: {
        setting: {
          enabled: true,
          housePercent: DEFAULT_HOUSE_PERCENT,
          stages,
          rtpMin: stages[0].collectRtp,
          rtpMax: stages[0].releaseRtp,
          updatedBy: null,
          updatedAt: new Date(),
        },
        phase: "collect",
        holdStage: 0,
        holdMark: holdPool(doc),
        phaseStartedAt: new Date(),
        phaseWagered: doc.wagered,
        phaseWon: doc.won,
      },
    }
  );
}

// --- Game Hold mode (each Vendor's own setting, saved on its hold) ----------------------------------------------
//
// Two pools per Vendor (all its games):
//   benchmark pool  = bets − wins − the house hold pool: the money in play, what players can win;
//   house hold pool = `vendorShareTaken` (its name from before): what the house has kept, out of play.
// The benchmark pool runs through its segments (HOLD_STAGE_COUNT, plus any the admin added), then segment 1 again:
//   collect: until the benchmark pool holds the segment's collect amount — what was carried in counts
//            (carried in as much or more → nothing to collect). The games play near its collectRtp;
//   release: exactly the segment's release amount is paid back, near its releaseRtp — never more,
//            whatever the pool holds. A release bigger than the pool takes the difference from the house
//            hold pool when it starts — all of it, so the house hold pool may go below 0;
//   then:    the segment's `percent` of what's left goes to the house hold pool, the rest carries into
//            the next segment (after the last segment: segment 1).

export interface HoldStage {
  collect: number;
  release: number;
  /** This segment's RTP % while collecting / releasing (saved before these existed: the setting's
   * rtpMin / rtpMax). */
  collectRtp?: number | null;
  releaseRtp?: number | null;
  /** % of what's left after the release that goes to the house hold pool (the rest carries on). */
  percent?: number | null;
}

/** The standard segments every setting has; the admin can add more after them, up to MAX_HOLD_STAGES. */
export const HOLD_STAGE_COUNT = 7;
export const MAX_HOLD_STAGES = 20;
export const DEFAULT_HOLD_STAGES: HoldStage[] = [
  { collect: 20, release: 35, collectRtp: 60, releaseRtp: 100, percent: 100 },
  { collect: 50, release: 40, collectRtp: 60, releaseRtp: 100, percent: 100 },
  { collect: 80, release: 50, collectRtp: 60, releaseRtp: 100, percent: 100 },
  { collect: 120, release: 80, collectRtp: 60, releaseRtp: 100, percent: 100 },
  { collect: 180, release: 100, collectRtp: 60, releaseRtp: 100, percent: 100 },
  { collect: 250, release: 165, collectRtp: 60, releaseRtp: 120, percent: 100 },
  { collect: 300, release: 230, collectRtp: 60, releaseRtp: 150, percent: 100 },
];

/** The house's share of a cycle by default (%): the default releases total 70% of the collects. */
export const DEFAULT_HOUSE_PERCENT = 30;

/** Scales the releases (keeping their shape) so they total (100 − housePercent)% of the collects;
 * rounded to cents, the last segment taking the rounding difference. */
export function scaleReleases(collects: number[], releases: number[], housePercent: number): number[] {
  const totalCollect = collects.reduce((a, b) => a + b, 0);
  const totalRelease = releases.reduce((a, b) => a + b, 0);
  if (!(totalRelease > 0) || !(totalCollect > 0)) return releases;
  const target = Math.round(totalCollect * (100 - housePercent)) / 100;
  const out = releases.map((r) => Math.round((r * target * 100) / totalRelease) / 100);
  const diff = Math.round((target - out.reduce((a, b) => a + b, 0)) * 100) / 100;
  out[out.length - 1] = Math.round((out[out.length - 1] + diff) * 100) / 100;
  return out;
}

/** The house's share (%) the saved releases give over a cycle: 1 − total release ÷ total collect. */
export function impliedHousePercent(stages: HoldStage[]): number {
  const c = stages.reduce((a, st) => a + st.collect, 0);
  const r = stages.reduce((a, st) => a + st.release, 0);
  if (!(c > 0)) return DEFAULT_HOUSE_PERCENT;
  return Math.min(Math.max(Math.round((1 - r / c) * 1000) / 10, 0), 99);
}

/** The segments a setting plays: as saved (settings saved with fewer segments, from before there
 * were HOLD_STAGE_COUNT, keep playing those until the admin saves all HOLD_STAGE_COUNT), or the defaults when it has none. */
export function savedStages(stages: HoldStage[] | null | undefined): HoldStage[] {
  return Array.isArray(stages) && stages.length > 0 && stages.length <= MAX_HOLD_STAGES ? stages : DEFAULT_HOLD_STAGES;
}
/** While releasing, one paid spin never wins more than this % of the segment's release amount (e.g.
 * 20% of $120 = $24), nor more than is left to release — so it spreads over many spins and players. */
export const PAY_SPIN_CAP_PERCENT = 20;
/** …but always at least this many × the spin's bet, so ordinary wins can still land. */
export const PAY_SPIN_MIN_BET_X = 3;

/** The most one paid spin may win while releasing a segment of `release`. */
function paySpinCap(release: number, betAmount: number): number {
  return Math.max((release * PAY_SPIN_CAP_PERCENT) / 100, betAmount * PAY_SPIN_MIN_BET_X);
}
/** How far the RTP slides inside a phase: collecting starts at the segment's collectRtp and rises by this share of
 * (releaseRtp − collectRtp) as the collect amount fills; releasing starts at releaseRtp and falls by it
 * as the release amount is paid — so the change is gradual, never a jump. */
const SLIDE_SHARE = 0.25;
/** Releasing never plays below this RTP %, however the slide or the setting goes: at 100% or less the
 * benchmark pool wouldn't come down, so the release would never finish and the cycle would stall. */
export const RELEASE_RTP_FLOOR = 101;

export interface GameHoldRules {
  /** collectRtp / releaseRtp / percent are always filled in here (holdRulesOf). */
  stages: (HoldStage & { collectRtp: number; releaseRtp: number; percent: number })[];
  rtpMin: number;
  rtpMax: number;
}

/** Where the benchmark pool is in its cycle. */
export interface HoldCycle {
  /** 0-based segment index. */
  stage: number;
  phase: "collect" | "pay";
  /** The benchmark pool when this phase started (a release: after the house hold pool topped it up). */
  mark: number;
  /** What's left of the Vendor Rewards in the benchmark pool (routes/admin/vendorRewards.ts). */
  reward: number;
}

type SettingLike = { enabled?: boolean; stages?: HoldStage[] | null; rtpMin: number; rtpMax: number } | null | undefined;

/** The Vendor's own Game Hold setting (saved on its hold), or null when it plays normally. */
export function holdRulesOf(doc: { setting?: SettingLike } | null): GameHoldRules | null {
  const s = doc?.setting;
  if (!s || !s.enabled) return null;
  const num = (v: number | null | undefined, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  const stages = savedStages(s.stages).map((st) => ({
    collect: st.collect,
    release: st.release,
    collectRtp: num(st.collectRtp, s.rtpMin),
    releaseRtp: num(st.releaseRtp, s.rtpMax),
    percent: Math.min(Math.max(num(st.percent, 0), 0), 100),
  }));
  return { stages, rtpMin: s.rtpMin, rtpMax: s.rtpMax };
}

/** The benchmark pool: bets − wins − the house hold pool (what Game Hold mode plays with). */
export function holdPool(doc: { wagered: number; won: number; vendorShareTaken?: number | null }): number {
  return round4(doc.wagered - doc.won - (doc.vendorShareTaken ?? 0));
}

/** The house hold pool: what the house kept from the segments (out of play). */
export function houseHoldPool(doc: { vendorShareTaken?: number | null }): number {
  return round4(doc.vendorShareTaken ?? 0);
}

/** What this release pays back: the segment's release amount (the house hold pool tops the
 * benchmark pool up to it, so it's always all of it). */
function releaseAmount(rules: GameHoldRules, c: HoldCycle): number {
  return round4(Math.min(rules.stages[c.stage].release, Math.max(c.mark, 0)));
}

/** How far the current phase has got: `done` of its `amount`. */
export function phaseProgress(rules: GameHoldRules, c: HoldCycle, pool: number): { done: number; amount: number } {
  return c.phase === "collect"
    ? { done: pool, amount: rules.stages[c.stage].collect }
    : { done: c.mark - pool, amount: releaseAmount(rules, c) };
}

/**
 * The cycle after the benchmark pool changed to `pool` (`house` = the house hold pool). `toHouse` is
 * what moves to the house hold pool (negative: from it):
 *  - collect done → the release starts; a release bigger than the pool is topped up from the house
 *    hold pool (all of it, even below 0) — toHouse < 0;
 *  - release done → the segment's percent of what's left goes to the house hold pool, the rest
 *    carries into the next segment — toHouse ≥ 0. A Vendor Reward is what a release pays first; what's
 *    left of it stays for the players: it always carries on, never to the house hold pool.
 * `next` is `c` itself when nothing moved.
 */
export function nextCycle(rules: GameHoldRules, c: HoldCycle, pool: number, house = 0): { next: HoldCycle; toHouse: number } {
  const { done, amount } = phaseProgress(rules, c, pool);
  if (done < amount - 1e-6) return { next: c, toHouse: 0 };
  const st = rules.stages[c.stage];
  if (c.phase === "collect") {
    // a release bigger than the pool: the house hold pool tops it up — it may go below 0
    const topUp = round4(Math.max(st.release - pool, 0));
    return { next: { stage: c.stage, phase: "pay", mark: round4(pool + topUp), reward: c.reward }, toHouse: -topUp };
  }
  const reward = round4(Math.min(Math.max(c.reward - amount, 0), Math.max(pool, 0)));
  const keep = round4(((Math.max(pool, 0) - reward) * st.percent) / 100);
  return { next: { stage: (c.stage + 1) % rules.stages.length, phase: "collect", mark: round4(pool - keep), reward }, toHouse: keep };
}

/** The RTP % the games should play at right now. */
export function holdTargetRtp(rules: GameHoldRules, c: HoldCycle, pool: number): number {
  const { done, amount } = phaseProgress(rules, c, pool);
  const t = Math.min(Math.max(done / Math.max(amount, 1e-9), 0), 1);
  const st = rules.stages[c.stage];
  const slide = (st.releaseRtp - st.collectRtp) * SLIDE_SHARE;
  return c.phase === "collect" ? st.collectRtp + slide * t : Math.max(st.releaseRtp - slide * t, RELEASE_RTP_FLOOR);
}

/** The most a paid spin may win while releasing (`pool` with its bet already counted). */
function releaseLimit(rules: GameHoldRules, c: HoldCycle, pool: number, betAmount: number): number {
  const left = releaseAmount(rules, c) - (c.mark - pool);
  return Math.max(0, Math.min(pool, paySpinCap(rules.stages[c.stage].release, betAmount), left));
}

/** While releasing, the benchmark pool may not go below this: the rest isn't part of the release. */
function releaseFloor(rules: GameHoldRules, c: HoldCycle): number {
  return Math.max(0, c.mark - releaseAmount(rules, c));
}

/** A query: the benchmark pool holds at least `floor` after `take` leaves it. */
function poolCovers(take: number, floor: number): Record<string, unknown> {
  const pool = { $subtract: [{ $subtract: ["$wagered", "$won"] }, { $ifNull: ["$vendorShareTaken", 0] }] };
  return { $expr: { $gte: [pool, take + floor - 1e-6] } };
}

/** A query: the cycle hasn't moved on since `doc` was read. */
function samePhase(doc: CycleDoc): Record<string, unknown> {
  return { phase: doc.phase ?? "collect", holdStage: doc.holdStage ?? null, holdMark: doc.holdMark ?? null };
}

type CycleDoc = {
  phase?: "collect" | "pay";
  holdStage?: number | null;
  holdMark?: number | null;
  vendorShareTaken?: number | null;
  vendorRewardLeft?: number | null;
  phaseStartedAt?: Date | null;
  phaseWagered?: number | null;
  phaseWon?: number | null;
  wagered: number;
  won: number;
};

/** Records a phase that ended (for the Hold Report). `endHold` is the benchmark pool before anything
 * moved to / from the house hold pool. */
export async function logHoldPhase(
  vendorKey: string,
  rules: GameHoldRules,
  c: HoldCycle,
  doc: CycleDoc,
  endedBy: "done" | "restart",
  toHouse = 0,
  fromHouse = 0
): Promise<void> {
  await HoldCycleLog.create({
    vendorKey,
    stage: c.stage + 1,
    phase: c.phase,
    amount: c.phase === "collect" ? rules.stages[c.stage].collect : releaseAmount(rules, c),
    startHold: c.mark,
    endHold: holdPool(doc),
    vendorShare: toHouse,
    returnedToHold: fromHouse,
    wagered: typeof doc.phaseWagered === "number" ? round4(doc.wagered - doc.phaseWagered) : null,
    won: typeof doc.phaseWon === "number" ? round4(doc.won - doc.phaseWon) : null,
    startedAt: doc.phaseStartedAt ?? null,
    endedAt: new Date(),
    endedBy,
  }).catch((err) => console.warn("[house-hold] couldn't log a hold phase", err));
}

/** The cycle stored on a hold (a missing one starts at segment 1, from the pool as it is). */
export function cycleOf(rules: GameHoldRules, doc: CycleDoc): HoldCycle {
  const st = doc.holdStage;
  const stage = typeof st === "number" && Number.isInteger(st) && st >= 0 && st < rules.stages.length ? st : 0;
  const mark = typeof doc.holdMark === "number" ? doc.holdMark : holdPool(doc);
  return { stage, phase: doc.phase ?? "collect", mark, reward: Math.max(doc.vendorRewardLeft ?? 0, 0) };
}

/** Moves the stored cycle on while the benchmark pool has reached its amounts (only if nobody else
 * moved it first), moving money to / from the house hold pool. Returns the cycle and both pools after it. */
async function syncCycle(
  key: { vendorKey: string; gameId: string },
  rules: GameHoldRules,
  start: CycleDoc
): Promise<{ cycle: HoldCycle; pool: number; house: number }> {
  let doc: CycleDoc | null = start;
  // a pool that's carried past several amounts moves through them one at a time
  for (let step = 0; step < rules.stages.length * 2 && doc; step++) {
    const current = cycleOf(rules, doc);
    const pool = holdPool(doc);
    const { next, toHouse } = nextCycle(rules, current, pool, houseHoldPool(doc));
    const storedStage: number | null = doc.holdStage ?? null;
    const storedMark: number | null = doc.holdMark ?? null;
    const moved = next !== current;
    const unsaved = storedMark === null || storedStage !== next.stage;
    if (!moved && !unsaved) return { cycle: current, pool, house: houseHoldPool(doc) };
    const newPhase: boolean = moved || storedMark === null || !doc.phaseStartedAt;
    const res = await VendorGameHold.updateOne(
      { ...key, phase: doc.phase ?? "collect", holdStage: storedStage, holdMark: storedMark },
      {
        $set: {
          phase: next.phase,
          holdStage: next.stage,
          holdMark: next.mark,
          ...(next.reward !== current.reward ? { vendorRewardLeft: next.reward } : {}),
          // a new phase starts here (or tracking starts for one already running)
          ...(newPhase ? { phaseStartedAt: new Date(), phaseWagered: doc.wagered, phaseWon: doc.won } : {}),
        },
        // + the segment's percent to the house hold pool; − a release's top-up from it
        ...(toHouse !== 0 ? { $inc: { vendorShareTaken: toHouse } } : {}),
      }
    );
    if (res.modifiedCount !== 1) {
      // another spin moved it first: carry on from what it saved
      doc = await VendorGameHold.findOne(key).lean();
      continue;
    }
    // only the spin that moved it logs the finished phase
    if (moved && storedMark !== null) await logHoldPhase(key.vendorKey, rules, current, doc, "done", Math.max(toHouse, 0), Math.max(-toHouse, 0));
    doc = {
      ...doc,
      phase: next.phase,
      holdStage: next.stage,
      holdMark: next.mark,
      vendorRewardLeft: next.reward,
      vendorShareTaken: round4((doc.vendorShareTaken ?? 0) + toHouse),
      ...(newPhase ? { phaseStartedAt: new Date(), phaseWagered: doc.wagered, phaseWon: doc.won } : {}),
    };
    if (!moved) return { cycle: next, pool: holdPool(doc), house: houseHoldPool(doc) };
  }
  const last = doc ?? start;
  return { cycle: cycleOf(rules, last), pool: holdPool(last), house: houseHoldPool(last) };
}

/** What the game needs to draw the next spin: see the frontend's games/shared/houseHold.ts. */
export interface HoldInfo {
  /** normal: capped at `payable` (bets × RTP − wins). hold: Game Hold mode. */
  mode: "normal" | "hold";
  payable: number;
  /** The game's own RTP (what each bet adds to `payable`). */
  rtpPercent: number;
  hold: null | (GameHoldRules & HoldCycle & {
    /** The benchmark pool: the Vendor's players' bets − wins (all games) − the house hold pool. */
    pool: number;
    /** The house hold pool (tops up a release bigger than the benchmark pool). */
    house: number;
    targetRtp: number;
    paySpinCapPercent: number;
    paySpinMinBetX: number;
  });
  /** The player is losing back a Player Reward (services/playerRecovery.ts): play at `rtpPercent`
   * until `left` is lost — ahead of the game's own RTP and of Game Hold mode. */
  recovery: null | { left: number; rtpPercent: number };
  /** A Player Reward being given by a boost (services/rewardBoost.ts): steer toward `rtpPercent` with
   * about `lossPercent` % of spins losing, never paying more than `left` (the finishing win: up to
   * `overshootX` × the bet over); `freeSpinsPercent` % of its wins as free-spins rounds. */
  boost?: null | {
    left: number;
    amount: number;
    rtpPercent: number;
    lossPercent: number;
    freeSpinsPercent: number;
    overshootX: number;
  };
}

/** The most a spin of `betAmount` may pay (its bet already counted). */
export function holdAllowance(info: HoldInfo, betAmount: number): number {
  if (!info.hold) return Math.max(info.payable, 0) + (betAmount * info.rtpPercent) / 100;
  const h = info.hold;
  const pool = Math.max(h.pool + betAmount, 0);
  return h.phase === "pay" ? floorCents(releaseLimit(h, h, pool, betAmount)) : pool;
}

/** Updates a HoldInfo for a spin played on it (for server-side loops like Tiger Strike's). */
export function holdCommit(info: HoldInfo, betAmount: number, winAmount: number): void {
  info.payable = round4(info.payable + (betAmount * info.rtpPercent) / 100 - winAmount);
  if (info.recovery) {
    info.recovery.left = round4(info.recovery.left - (betAmount - winAmount));
    if (info.recovery.left <= 0.005) info.recovery = null;
  }
  if (!info.hold) return;
  const h = info.hold;
  h.pool = round4(h.pool + betAmount - winAmount);
  for (let step = 0; step < h.stages.length * 2; step++) {
    const { next, toHouse } = nextCycle(h, h, h.pool, h.house);
    if (next === h || (next.stage === h.stage && next.phase === h.phase && next.mark === h.mark)) break;
    h.pool = round4(h.pool - toHouse);
    h.house = round4(h.house + toHouse);
    h.stage = next.stage;
    h.phase = next.phase;
    h.mark = next.mark;
    h.reward = next.reward;
  }
  h.targetRtp = holdTargetRtp(h, h, h.pool);
}

/** What the player can win on their next spin of this game, and how the game should play. */
export async function holdForPlayer(userId: string, gameId: string): Promise<HoldInfo> {
  return (await playSnapshot(userId, gameId)).info;
}

/** Everything the server needs to draw and settle a player's next spin (services/gameRounds.ts). */
export interface PlaySnapshot {
  info: HoldInfo;
  vendorId: Types.ObjectId | null;
  vendorKey: string;
  boost: ActiveBoost | null;
}

export async function playSnapshot(userId: string, gameId: string): Promise<PlaySnapshot> {
  const vendorId = await playerVendorId(userId);
  const [doc, rtpPercent, recovering, boosting] = await Promise.all([
    holdDoc(vendorId),
    holdRtpPercent(vendorId, gameId),
    recoveryOf(userId),
    NON_SLOT_GAMES.has(gameId) ? Promise.resolve(null) : activeBoost(userId),
  ]);
  const rules = holdRulesOf(doc);
  const payable = floorCents(Math.max(doc.payable, 0));
  // losing back an old reward, or a segment of a reward in segments (at that segment's RTP)
  const recovery = recovering;
  // a reward being given: the game steers this player's spins toward it (ahead of everything else)
  const boost = boosting && boosting.left > 0
    ? {
        left: boosting.left,
        // a reward in segments: the current one's (the games size their rounds by it)
        amount: boosting.segmentAmount,
        rtpPercent: boosting.rtpPercent,
        lossPercent: BOOST_LOSS_PERCENT,
        freeSpinsPercent: boosting.freeSpinsPercent,
        overshootX: BOOST_OVERSHOOT_X,
      }
    : null;
  const snapshot = (info: HoldInfo): PlaySnapshot => ({ info, vendorId, vendorKey: doc.vendorKey, boost: boost ? boosting : null });
  if (!rules) return snapshot({ mode: "normal", payable, rtpPercent, hold: null, recovery, boost });
  // the cycle as the hold stands now (also right after the admin switched the mode on)
  const { cycle, pool, house } = await syncCycle({ vendorKey: doc.vendorKey, gameId: ALL_GAMES }, rules, doc);
  return snapshot({
    mode: "hold",
    payable,
    rtpPercent,
    hold: {
      ...rules,
      ...cycle,
      pool,
      house,
      targetRtp: holdTargetRtp(rules, cycle, pool),
      paySpinCapPercent: PAY_SPIN_CAP_PERCENT,
      paySpinMinBetX: PAY_SPIN_MIN_BET_X,
    },
    recovery,
    boost,
  });
}

/**
 * Sets a spin's money aside in the hold BEFORE the player sees anything: the bet goes in and `win` (the
 * most it can pay) comes out, in one step that only happens if the hold covers it right now. False:
 * it doesn't any more (another player won meanwhile) — nothing moved, draw again on a new snapshot.
 */
export async function takeFromHold(
  snap: PlaySnapshot,
  gameId: string,
  userId: string,
  betAmount: number,
  win: number,
  /** Given: the hold's cycle update is put here, to run after the player has their answer (it reads the
   * hold anew then; every spin's playSnapshot also brings the cycle up to date, so it's never missed). */
  later?: Array<() => Promise<void>>,
  /** A win up to this always goes through (Stake.sure): less than the bet, so no money is lost by it. */
  sure = 0
): Promise<boolean> {
  const key = { vendorKey: snap.vendorKey, gameId: ALL_GAMES };
  const { info, boost } = snap;
  const h = info.hold;
  const share = (betAmount * info.rtpPercent) / 100;
  const syncNowOrLater = async (doc: CycleDoc) => {
    if (!h) return;
    if (!later) {
      await syncCycle(key, h, doc);
      return;
    }
    later.push(async () => {
      const fresh = await VendorGameHold.findOne(key).lean();
      if (fresh) await syncCycle(key, h, fresh);
    });
  };

  if (boost) {
    // paid from the house hold pool up to what's left of the reward; the finishing bit over it is normal
    const net = Math.round(Math.min(win - betAmount, boost.left) * 100) / 100;
    const { counted, finished } = await countBoostSpin(boost, gameId, net);
    if (!counted) return false;
    const doc = await VendorGameHold.findOneAndUpdate(
      key,
      { $inc: { wagered: betAmount, won: win, vendorShareTaken: -net, payable: round4(share - win) } },
      { new: true }
    ).lean();
    if (doc) await syncNowOrLater(doc);
    if (finished && boost.keepAmount !== null) await rewardGetBack(boost.vendorId, boost.amount - boost.keepAmount);
    return true;
  }

  let cond: Record<string, unknown> = key;
  const covered = win <= Math.min(sure, betAmount) + 1e-6;
  if (covered) {
    // nothing to check
  } else if (win > 0 && h) {
    const releasing = h.phase === "pay";
    cond = {
      ...key,
      ...poolCovers(win - betAmount, releasing ? releaseFloor(h, h) : 0),
      ...(releasing ? { phase: h.phase, holdStage: h.stage, holdMark: h.mark } : {}),
    };
  } else if (win > 0) {
    cond = { ...key, payable: { $gte: win - share - 1e-6 } };
  }
  const doc = await VendorGameHold.findOneAndUpdate(
    cond,
    { $inc: { wagered: betAmount, won: win, payable: round4(share - win) } },
    { new: true }
  ).lean();
  if (!doc) return false;
  await syncNowOrLater(doc);
  if (info.recovery) await noteRecoverySpin(userId, betAmount, win);
  return true;
}

// --- A hold kept in memory (services/fastSpins.ts) ---------------------------------------------------

/** The hold key of a Vendor (its id, or "none"). */
export const holdKeyOf = (vendorId: Types.ObjectId | null): string => keyOf(vendorId);

/** What a spin plays on, of a Vendor's hold: the memory copy fast spins draw from. */
export type HoldCopy = CycleDoc & { vendorKey: string; payable: number; setting?: SettingLike };

/** Reads a Vendor's hold for a memory copy (null: it doesn't exist yet — the normal way creates it). */
export async function readHoldCopy(vendorKey: string): Promise<HoldCopy | null> {
  return VendorGameHold.findOne({ vendorKey, gameId: ALL_GAMES })
    .select("vendorKey payable wagered won phase holdStage holdMark vendorShareTaken vendorRewardLeft phaseStartedAt phaseWagered phaseWon setting")
    .lean<HoldCopy>();
}

/** In Game Hold mode: the stored cycle is the one the pool is in (nothing for syncCycle to write). */
function cycleSettled(rules: GameHoldRules, doc: CycleDoc): boolean {
  const current = cycleOf(rules, doc);
  const { next } = nextCycle(rules, current, holdPool(doc), houseHoldPool(doc));
  return next === current && doc.holdMark !== null && doc.holdMark !== undefined && doc.holdStage === current.stage && !!doc.phaseStartedAt;
}

/** A Game Hold cycle that has to move on (written by syncHoldCycle; until then no fast spin). */
export function cycleWouldMove(copy: HoldCopy): boolean {
  const rules = holdRulesOf(copy);
  return !!rules && !cycleSettled(rules, copy);
}

/**
 * playSnapshot, from a memory copy and what's known of the player — for a player with no recovery and
 * no boost (fast spins only play those). null: the cycle has to move first (that's a write).
 */
export function snapshotFromCopy(copy: HoldCopy, vendorId: Types.ObjectId | null, rtpPercent: number): PlaySnapshot | null {
  const rules = holdRulesOf(copy);
  const payable = floorCents(Math.max(copy.payable, 0));
  const base = { vendorId, vendorKey: copy.vendorKey, boost: null };
  if (!rules) return { ...base, info: { mode: "normal", payable, rtpPercent, hold: null, recovery: null, boost: null } };
  if (!cycleSettled(rules, copy)) return null;
  const cycle = cycleOf(rules, copy);
  const pool = holdPool(copy);
  return {
    ...base,
    info: {
      mode: "hold",
      payable,
      rtpPercent,
      hold: {
        ...rules,
        ...cycle,
        pool,
        house: houseHoldPool(copy),
        targetRtp: holdTargetRtp(rules, cycle, pool),
        paySpinCapPercent: PAY_SPIN_CAP_PERCENT,
        paySpinMinBetX: PAY_SPIN_MIN_BET_X,
      },
      recovery: null,
      boost: null,
    },
  };
}

/** takeFromHold on a memory copy, with the very same checks: false = it doesn't cover `win` (nothing
 * changed); true = the copy now shows the bet in and `win` out. */
export function takeFromCopy(copy: HoldCopy, snap: PlaySnapshot, betAmount: number, win: number, sure = 0): boolean {
  const { info } = snap;
  const h = info.hold;
  const share = (betAmount * info.rtpPercent) / 100;
  const covered = win <= Math.min(sure, betAmount) + 1e-6;
  if (covered) {
    // nothing to check (as in takeFromHold)
  } else if (win > 0 && h) {
    const floor = h.phase === "pay" ? releaseFloor(h, h) : 0;
    if (holdPool(copy) < win - betAmount + floor - 1e-6) return false;
  } else if (win > 0 && copy.payable < win - share - 1e-6) {
    return false;
  }
  copy.wagered += betAmount;
  copy.won += win;
  copy.payable += round4(share - win);
  return true;
}

/** The database side of takeFromCopy, once per spin: saving it again (after a restart) changes nothing. */
export async function takeFromHoldOnce(vendorKey: string, spinId: string, betAmount: number, win: number, rtpPercent: number): Promise<void> {
  const share = (betAmount * rtpPercent) / 100;
  await VendorGameHold.updateOne(
    { vendorKey, gameId: ALL_GAMES, recentTakes: { $ne: spinId } },
    { $inc: { wagered: betAmount, won: win, payable: round4(share - win) }, $push: { recentTakes: { $each: [spinId], $slice: -200 } } }
  );
}

/** Moves a Vendor's Game Hold cycle on, as every spin's playSnapshot does. */
export async function syncHoldCycle(vendorKey: string): Promise<void> {
  const key = { vendorKey, gameId: ALL_GAMES };
  const doc = await VendorGameHold.findOne(key).lean();
  const rules = holdRulesOf(doc);
  if (rules && doc) await syncCycle(key, rules, doc);
}

/** Puts money set aside back (the part of a bonus's biggest offer that wasn't won; a spin undone). */
export async function returnToHold(vendorId: Types.ObjectId | null, win: number, bet = 0, rtpPercent = 0): Promise<void> {
  if (win === 0 && bet === 0) return;
  const key = { vendorKey: keyOf(vendorId), gameId: ALL_GAMES };
  const doc = await VendorGameHold.findOneAndUpdate(
    key,
    { $inc: { won: -win, wagered: -bet, payable: round4(win - (bet * rtpPercent) / 100) } },
    { new: true }
  ).lean();
  const rules = holdRulesOf(doc);
  if (rules && doc) await syncCycle(key, rules, doc);
}

/** Pays a bonus that started during a reward boost, in full: what's left of the reward comes from the
 * house hold pool, anything over it from the benchmark pool. */
export async function payBoostBonus(userId: string, vendorId: Types.ObjectId | null, gameId: string, win: number): Promise<void> {
  const key = { vendorKey: keyOf(vendorId), gameId: ALL_GAMES };
  let fromHouse = 0;
  let done: ActiveBoost | null = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    const boost = await activeBoost(userId);
    if (!boost || boost.left <= 0) break;
    const net = Math.round(Math.min(win, boost.left) * 100) / 100;
    const { counted, finished } = await countBoostSpin(boost, gameId, net);
    if (!counted) continue; // another spin counted at the same moment
    fromHouse = net;
    if (finished) done = boost;
    break;
  }
  const doc = await VendorGameHold.findOneAndUpdate(
    key,
    { $inc: { won: win, vendorShareTaken: -fromHouse, payable: round4(-win) } },
    { new: true }
  ).lean();
  const rules = holdRulesOf(doc);
  if (rules && doc) await syncCycle(key, rules, doc);
  if (done && done.keepAmount !== null) await rewardGetBack(done.vendorId, done.amount - done.keepAmount);
}

/**
 * A Player Reward's "get back" part (services/playerRewards.ts, once the reward is fully paid): moves
 * `amount` from the vendor's benchmark pool to its house hold pool — fair to every player, nobody's
 * odds change. Collecting: the segment then has that much more to collect from normal play before it
 * releases. Releasing: it counts as part of the release (that much less is paid back to players).
 */
export async function rewardGetBack(vendorId: Types.ObjectId | string | null, amount: number): Promise<void> {
  const add = round4(amount);
  if (!(add > 0)) return;
  const vid = vendorId ? new Types.ObjectId(String(vendorId)) : null;
  await vendorHold(vid); // makes sure the hold exists
  const key = { vendorKey: keyOf(vid), gameId: ALL_GAMES };
  const doc = await VendorGameHold.findOneAndUpdate(key, { $inc: { vendorShareTaken: add } }, { new: true }).lean();
  const rules = holdRulesOf(doc);
  if (rules && doc) await syncCycle(key, rules, doc);
}

/**
 * A Vendor Reward (routes/admin/vendorRewards.ts): moves `amount` from the vendor's house hold pool (it may
 * go below 0) to its benchmark pool, for its players to win. A release already running isn't changed
 * by it (its mark moves up too): the reward plays from the next segments.
 * null: the vendor isn't in Game Hold mode (nothing moved).
 */
export async function addVendorReward(vendorId: Types.ObjectId, amount: number): Promise<{ hold: number; housePool: number } | null> {
  const add = round4(amount);
  const key = { vendorKey: keyOf(vendorId), gameId: ALL_GAMES };
  const before = await holdDoc(vendorId);
  if (!holdRulesOf(before)) return null;
  await syncHoldCycle(key.vendorKey); // the cycle has its mark before it's moved
  const doc = await VendorGameHold.findOneAndUpdate(
    { ...key, "setting.enabled": true, holdMark: { $type: "number" } },
    { $inc: { vendorShareTaken: -add, holdMark: add, vendorRewardLeft: add, payable: add } },
    { new: true }
  ).lean();
  const rules = holdRulesOf(doc);
  if (!doc || !rules) return null;
  const moved = { hold: holdPool(doc), housePool: houseHoldPool(doc) };
  await syncCycle(key, rules, doc);
  return moved;
}

/**
 * Settles one reported spin against the player's Vendor's hold (one for all its games). Normal mode: adds the
 * bet's RTP share, then takes the win — never more than is payable. Game Hold mode: the win comes out
 * of the benchmark pool (bets − wins − the house hold pool) and is never more than it (nor, while
 * releasing, more than PAY_SPIN_CAP_PERCENT of the segment's release amount or what's left to
 * release); then the cycle moves on if the segment's collect / release amount was reached.
 * Returns the win to credit (the reported win, or less).
 * A Player Reward spin (`isReward`; its win already limited to the reward) is paid in full and taken
 * out of the hold all the same — the hold can go below 0 — and doesn't count toward a recovery.
 */
export async function settleSpinWithHold(
  userId: string,
  gameId: string,
  betAmount: number,
  winAmount: number,
  isReward: boolean
): Promise<number> {
  const vendorId = await playerVendorId(userId);
  const vendorKey = keyOf(vendorId);
  // the Vendor's one hold for all its games; the bet adds THIS game's RTP share
  const key = { vendorKey, gameId: ALL_GAMES };
  const [held, rtp] = await Promise.all([holdDoc(vendorId), holdRtpPercent(vendorId, gameId)]);
  const rules = holdRulesOf(held); // this Vendor's own Game Hold setting

  // A Player Reward being given by a boost (services/rewardBoost.ts), slot games only: the win is
  // capped at what's left of it, the spin counts toward it, and it's paid from the vendor's HOUSE
  // HOLD POOL — the benchmark pool (and its cycle) doesn't move. Fully given: its get-back runs.
  if (!isReward && !NON_SLOT_GAMES.has(gameId)) {
    const boost = await activeBoost(userId);
    if (boost) {
      // the finishing win may go a little over (slots can't hit an exact amount): that bit is a normal
      // win, from the benchmark pool; the reward part comes from the house hold pool
      const credited = Math.round(Math.max(0, Math.min(winAmount, betAmount + boost.left + betAmount * BOOST_OVERSHOOT_X)) * 100) / 100;
      const net = Math.round(Math.min(credited - betAmount, boost.left) * 100) / 100;
      const { counted, finished } = await countBoostSpin(boost, gameId, net);
      if (counted) {
        const doc = await VendorGameHold.findOneAndUpdate(
          key,
          { $inc: { wagered: betAmount, won: credited, vendorShareTaken: -net, payable: round4((betAmount * rtp) / 100 - credited) } },
          { new: true }
        ).lean();
        if (rules && doc) await syncCycle(key, rules, doc);
        if (finished && boost.keepAmount !== null) await rewardGetBack(boost.vendorId, boost.amount - boost.keepAmount);
        return credited;
      }
      // another spin counted at the same moment: this one settles normally
    }
  }

  if (isReward) {
    // A Player Reward is paid from the vendor's HOUSE HOLD POOL, not its benchmark pool: counted as
    // won (bets − wins) and taken from the house hold pool together, so the benchmark pool — and its
    // collect / release cycle — doesn't move. The house hold pool may go below 0.
    const win = Math.max(winAmount, 0);
    const doc = await VendorGameHold.findOneAndUpdate(
      key,
      { $inc: { wagered: betAmount, won: win, vendorShareTaken: -win, payable: round4((betAmount * rtp) / 100 - win) } },
      { new: true }
    ).lean();
    if (rules && doc) await syncCycle(key, rules, doc);
    return win;
  }

  let doc = await VendorGameHold.findOneAndUpdate(
    key,
    { $inc: { wagered: betAmount, payable: round4((betAmount * rtp) / 100) } },
    { new: true }
  ).lean();
  if (!doc) return Math.max(winAmount, 0);

  let credited = 0;
  if (winAmount > 0) {
    // Take the win, capped. The database itself checks the hold still covers it at that moment, so
    // other players' wins at the same time don't get in the way while there's enough for all of them
    // (it used to give up after 5 such clashes and pay 0). Read again only when there isn't.
    for (let attempt = 0; attempt < 25 && doc; attempt++) {
      let credit: number;
      let cond: Record<string, unknown>;
      if (rules) {
        const pool = Math.max(holdPool(doc), 0);
        const cycle = cycleOf(rules, doc);
        // A free spin (bet 0) isn't capped per spin here: its whole round was checked when it was
        // triggered (frontend games/shared/houseHold.ts) — it's only limited by the hold.
        const releasing = cycle.phase === "pay" && betAmount > 0;
        credit = Math.min(winAmount, floorCents(releasing ? releaseLimit(rules, cycle, pool, betAmount) : pool));
        cond = { ...key, ...poolCovers(credit, releasing ? releaseFloor(rules, cycle) : 0), ...(releasing ? samePhase(doc) : {}) };
      } else {
        credit = Math.min(winAmount, floorCents(Math.max(doc.payable, 0)));
        cond = { ...key, payable: { $gte: credit - 1e-6 } };
      }
      if (credit <= 0) break;
      const taken = await VendorGameHold.findOneAndUpdate(cond, { $inc: { payable: -credit, won: credit } }, { new: true }).lean();
      if (taken) {
        credited = credit;
        doc = taken;
        break;
      }
      doc = await VendorGameHold.findOne(key).lean();
    }
    if (credited < winAmount) {
      console.warn(`[house-hold] ${gameId} win ${winAmount} capped to ${credited} for user ${userId} (vendor ${vendorKey})`);
    }
  }

  // Game Hold mode: collected the segment's amount → release; released it → house hold pool share, next segment.
  if (rules && doc) await syncCycle(key, rules, doc);
  await noteRecoverySpin(userId, betAmount, credited);
  return credited;
}

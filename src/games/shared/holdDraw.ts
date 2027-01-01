import type { HoldInfo } from "../../services/houseHold";
import { secureRandom as rand } from "../../utils/rng";

/**
 * Drawing a spin within the Vendor's house hold, on the server. A port of the browser's
 * frontEnd src/games/shared/houseHold.ts (drawWithinHold / steer — the games not moved to the server
 * yet still use that one): same odds, same steering toward the Game Hold / recovery / boost RTP.
 * Nothing here touches the database: services/gameRounds.ts draws with it, then sets the money aside.
 */

const MAX_DRAWS = 80;
const STEER_DRAWS = 30;
const RELEASE_WIN_MIN_X = 1;
const RELEASE_WIN_MAX_X = 4;
const RELEASE_MIN_SWAP = 0.6;
const BOOST_MIN_LOSS = 0.4;
const RECENT_WEIGHT = 1 / 400;
const CORRECTION_STEP = 0.02;
const MAX_CORRECTION = 80;
const MAX_KEYS = 5000;
/** Draws tried to find a free-spins round that fits a boost. */
const BONUS_SEARCH_DRAWS = 400;
/** A boost's free-spins round pays at most this share of the reward (so it comes over several rounds) —
 * but always room for BOOST_ROUND_MIN_X × the bet. */
const BOOST_ROUND_MAX_SHARE = 1 / 3;
const BOOST_ROUND_MIN_X = 5;

type SteerKey = "collect" | "pay" | "recovery" | "boost";

export interface DrawContext {
  info: HoldInfo;
  bet: number;
  gameId: string;
  /** The Vendor: its players' spins of a game tune the steering together. */
  vendorKey: string;
  userId: string;
}

/**
 * More bonus rounds (agreed 2026-12-24 for Zeus vs Hades, Fortune Luck and Top Dollar; 2027-01-01
 * for Sizzling 7s, Buffalo 777 and Vegas Hits): now and then
 * a losing spin becomes a real bonus round of the game instead, paying between `minX` and `maxX` × the
 * bet — about one losing spin in `releaseEvery` while the Game Hold releases, one in `holdEvery`
 * otherwise. Only when the pool can pay it (the spin's allowance), and never during a Player Reward
 * boost or a recovery. Capped at `maxX` so they come often without big jumps in what's paid out.
 */
export interface MoreBonus {
  releaseEvery: number;
  holdEvery: number;
  minX: number;
  maxX: number;
}
export const MORE_BONUS: MoreBonus = { releaseEvery: 12, holdEvery: 40, minX: 3, maxX: 20 };
/** Draws tried to find a real bonus round for MoreBonus. */
const MORE_BONUS_DRAWS = 1500;
/** The same for a game that starts its round directly (drawBonus): every try is a round. */
const DIRECT_BONUS_DRAWS = 200;

/** While a hold is released, a share of the wins handed out can be the game's bonus. */
export interface ReleaseBonus<R> {
  share: number;
  /** A bonus paying at most `cap`, or null when none fits. */
  make: (cap: number) => R | null;
}

interface Stats {
  draws: number;
  wins: number;
  releaseX: number;
}
const stats = new Map<string, Stats>();
const recent = new Map<string, { bet: number; won: number; correction: Record<SteerKey, number> }>();

function statsOf(ctx: DrawContext): Stats {
  const key = `${ctx.vendorKey}|${ctx.gameId}|${ctx.bet}`;
  let s = stats.get(key);
  if (!s) {
    if (stats.size > MAX_KEYS) stats.clear();
    s = { draws: 0, wins: 0, releaseX: (RELEASE_WIN_MIN_X + RELEASE_WIN_MAX_X) / 2 };
    stats.set(key, s);
  }
  return s;
}

function steerTarget(info: HoldInfo): { key: SteerKey; target: number } | null {
  if (info.boost) return { key: "boost", target: info.boost.rtpPercent };
  if (info.recovery) return { key: "recovery", target: info.recovery.rtpPercent };
  if (info.hold) return { key: info.hold.phase, target: info.hold.targetRtp };
  return null;
}

/** Recovery and boost are one player's; collect / release are the whole Vendor's. */
const recentKey = (ctx: DrawContext, key: SteerKey) =>
  `${key === "recovery" || key === "boost" ? ctx.userId : ctx.vendorKey}|${ctx.gameId}`;

function noteDraw(s: Stats, win: number): void {
  s.draws += 1;
  if (win > 0) s.wins += 1;
  if (s.draws > 2000) {
    s.draws /= 2;
    s.wins /= 2;
  }
}

/** A spin was really played (its money set aside): tracks the RTP paid, correcting the steering. */
export function notePlayed(ctx: DrawContext, win: number): void {
  const t = steerTarget(ctx.info);
  if (!t) return;
  const key = recentKey(ctx, t.key);
  if (!recent.has(key) && recent.size > MAX_KEYS) recent.clear();
  const r = recent.get(key) ?? { bet: 0, won: 0, correction: { collect: 0, pay: 0, recovery: 0, boost: 0 } };
  r.bet = r.bet * (1 - RECENT_WEIGHT) + ctx.bet;
  r.won = r.won * (1 - RECENT_WEIGHT) + win;
  if (r.bet > 0) {
    const c = r.correction[t.key] + CORRECTION_STEP * (t.target - (r.won / r.bet) * 100);
    r.correction[t.key] = Math.min(Math.max(c, -MAX_CORRECTION), MAX_CORRECTION);
  }
  recent.set(key, r);
}

/** The most this spin may pay. */
export function spinAllowance(info: HoldInfo, bet: number): number {
  const floor = (n: number) => Math.max(0, Math.floor(n * 100 + 1e-6) / 100);
  if (info.boost) return floor(bet + info.boost.left + bet * info.boost.overshootX);
  if (!info.hold) return floor(Math.max(info.payable, 0) + (bet * info.rtpPercent) / 100);
  const h = info.hold;
  const pool = Math.max(h.pool + bet, 0);
  if (h.phase !== "pay") return floor(pool);
  const release = h.stages[h.stage].release;
  const cap = Math.max((release * h.paySpinCapPercent) / 100, bet * h.paySpinMinBetX);
  const left = Math.min(release, Math.max(h.mark, 0)) - (h.mark - pool);
  return floor(Math.min(pool, cap, left));
}

/** Draws one spin: steered toward the hold's target RTP and never paying more than it can. `loss`
 * is the sure fallback. `winOf` is the most the outcome can pay (a bonus: its biggest offer). */
export function drawSpin<R>(
  ctx: DrawContext,
  draw: () => R,
  winOf: (r: R) => number,
  loss: () => R,
  opts: { isBonus?: (r: R) => boolean; releaseBonus?: ReleaseBonus<R>; moreBonus?: MoreBonus | null; drawBonus?: (cap: number) => R } = {}
): R {
  const { isBonus, releaseBonus, moreBonus, drawBonus } = opts;
  const { info, bet } = ctx;
  const s = statsOf(ctx);
  const allowance = spinAllowance(info, bet);
  const fits = (w: number) => w <= allowance + 1e-9;
  const next = () => {
    const r = draw();
    const w = winOf(r);
    noteDraw(s, w);
    return { r, w };
  };
  const hitRate = (max: number) => Math.min(Math.max(s.draws > 50 ? s.wins / s.draws : 0.3, 0.05), max);

  /** A winning draw that fits, as close to 1-4× the bet as found. */
  const smallWin = (): { r: R; w: number } | null => {
    const off = (x: number) => (x < RELEASE_WIN_MIN_X ? RELEASE_WIN_MIN_X - x : Math.max(x - RELEASE_WIN_MAX_X, 0));
    let pick: { r: R; w: number } | null = null;
    for (let i = 0; i < STEER_DRAWS; i++) {
      const n = next();
      if (n.w <= 0 || !fits(n.w)) continue;
      if (!pick || off(n.w / bet) < off(pick.w / bet)) pick = n;
      if (off(n.w / bet) === 0) break;
    }
    if (pick) s.releaseX = s.releaseX * 0.95 + (pick.w / bet) * 0.05;
    return pick;
  };

  /** A boost's last stretch: a win that finishes the reward with the least over, else the biggest. */
  const finishWin = (finish: number): { r: R; w: number } | null => {
    let pick: { r: R; w: number } | null = null;
    for (let i = 0; i < STEER_DRAWS * 2; i++) {
      const n = next();
      if (n.w <= bet || !fits(n.w)) continue;
      const finishes = n.w >= finish - 1e-9;
      const pickFinishes = !!pick && pick.w >= finish - 1e-9;
      if (!pick || (finishes && (!pickFinishes || n.w < pick.w)) || (!finishes && !pickFinishes && n.w > pick.w)) pick = n;
      if (finishes && n.w <= finish + bet * 0.25) break;
    }
    return pick;
  };

  /** A boost: a draw that starts the game's free-spins round and pays something, within `cap`. */
  const bonusWin = (cap: number): { r: R; w: number } | null => {
    for (let i = 0; i < BONUS_SEARCH_DRAWS; i++) {
      const n = next();
      if (n.w > 0 && n.w <= cap + 1e-9 && isBonus!(n.r)) return n;
    }
    return null;
  };

  const steer = (natural: { r: R; w: number }): { r: R; w: number } => {
    const goal = steerTarget(info);
    if (!goal) return natural;
    const base = Math.max(info.rtpPercent, 1);
    const target = Math.max(goal.target + (recent.get(recentKey(ctx, goal.key))?.correction[goal.key] ?? 0), 0);

    if (goal.key === "boost") {
      const boost = info.boost!;
      const tail = boost.left <= RELEASE_WIN_MAX_X * bet;
      // freeSpinsPercent % of the wins it gives are the game's free-spins round, each at most about a
      // third of the reward, so it comes over several rounds
      const roundCap = Math.min(allowance, Math.max(boost.amount * BOOST_ROUND_MAX_SHARE, bet * BOOST_ROUND_MIN_X));
      const wantRound = () => !!isBonus && rand() < Math.min(Math.max(boost.freeSpinsPercent / 100, 0), 1);
      const pickWin = () => (!tail && wantRound() ? bonusWin(roundCap) : null) ?? (tail ? finishWin(bet + boost.left) : null) ?? smallWin();
      if (!fits(natural.w)) return pickWin() ?? natural;
      // a natural round too big for one round of the reward: a smaller win instead
      if (isBonus && natural.w > roundCap + 1e-9 && isBonus(natural.r)) return pickWin() ?? natural;
      if (natural.w > 0) return tail && natural.w < bet ? pickWin() ?? natural : natural;
      const L = 1 - hitRate(0.95);
      const lossShare = Math.min(Math.max(boost.lossPercent / 100, 0), 1);
      const kLoss = L > lossShare ? (L - lossShare) / L : 0;
      const kRtp = (target - base) / (L * s.releaseX * 100);
      const kMax = L > BOOST_MIN_LOSS ? (L - BOOST_MIN_LOSS) / L : 0;
      if (rand() >= Math.min(Math.max(kLoss, kRtp, 0), kMax, 1)) return natural;
      return pickWin() ?? natural;
    }

    if (goal.key === "pay") {
      const releaseWin = (): { r: R; w: number } | null => {
        if (releaseBonus && rand() < releaseBonus.share) {
          const r = releaseBonus.make(allowance);
          if (r) return { r, w: winOf(r) };
        }
        return smallWin();
      };
      if (!fits(natural.w)) return releaseWin() ?? natural;
      if (natural.w > 0) return natural;
      const k = Math.min(Math.max((target - base) / ((1 - hitRate(0.9)) * s.releaseX * 100), RELEASE_MIN_SWAP), 1);
      if (rand() >= k) return natural;
      return releaseWin() ?? natural;
    }

    if (target < base) {
      if (natural.w <= 0 || rand() >= 1 - target / base) return natural;
      let best = natural;
      for (let i = 0; i < 6 && best.w > 0; i++) {
        const n = next();
        if (n.w < best.w) best = n;
      }
      return best;
    }
    if (target > base && natural.w <= 0) {
      const k = Math.min((target / base - 1) / (1 / hitRate(0.9) - 1), 1);
      if (rand() >= k) return natural;
      for (let i = 0; i < STEER_DRAWS; i++) {
        const n = next();
        if (n.w > 0 && fits(n.w)) return n;
      }
    }
    return natural;
  };

  /** MoreBonus: this losing spin becomes a real bonus round (at least minX × the bet, within the
   * allowance) — or null, and the spin goes on as usual. */
  const extraBonus = (natural: { r: R; w: number }): { r: R; w: number } | null => {
    if (!moreBonus || !isBonus || info.boost || info.recovery || natural.w > 0) return null;
    const every = info.hold?.phase === "pay" ? moreBonus.releaseEvery : moreBonus.holdEvery;
    if (!(every > 0) || rand() >= 1 / every) return null;
    const min = moreBonus.minX * bet;
    const cap = Math.min(allowance, moreBonus.maxX * bet);
    if (cap < min) return null;
    const ok = (w: number) => w >= min - 1e-9 && w <= cap + 1e-9;
    // a game that can make its bonus for an amount (Top Dollar's offers) does; the others: a real round found by drawing
    if (releaseBonus) {
      const r = releaseBonus.make(cap);
      if (r && ok(winOf(r))) return { r, w: winOf(r) };
    }
    for (let i = 0; i < (drawBonus ? DIRECT_BONUS_DRAWS : MORE_BONUS_DRAWS); i++) {
      // drawBonus: for games whose rounds start too rarely to be found by drawing whole spins. Not
      // noted in the stats: they measure the game's own win rate
      let n: { r: R; w: number };
      if (drawBonus) {
        const r = drawBonus(cap);
        n = { r, w: winOf(r) };
      } else n = next();
      if (ok(n.w) && isBonus(n.r)) return n;
    }
    return null;
  };

  const first = next();
  let best = extraBonus(first) ?? steer(first);
  for (let i = 0; i < MAX_DRAWS && !fits(best.w); i++) {
    const n = next();
    if (n.w < best.w) best = n;
  }
  return fits(best.w) ? best.r : loss();
}

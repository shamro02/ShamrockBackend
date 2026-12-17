import { DEFAULT_SLOT_TARGET_RTP_PERCENT, capLossPercent, capTargetRtp, fitFrequencies } from "../shared/rtpRules";
import type { PlayEngine } from "../shared/playEngine";
import { weighted } from "../shared/dollarBonusEngine";
import { cashMachineMeta } from "./meta";

/**
 * Cash Machine: the number on the reels is the prize. The bet decides how many reels play; a win band
 * is rolled first, then a board whose number is in that band. What's paid is always worked out from
 * the board itself. Same odds as when it ran in the browser (frontEnd src/games/CashMachine/api.ts,
 * which the admin RTP page still shows them with — change both together).
 *
 * The browser drew boards at random until one fitted (up to 300 tries, else the closest one seen). Here
 * every possible board and its exact chance under that rule is worked out once, then drawn directly:
 * the same odds without hundreds of draws per spin.
 */

type Sym = "null" | "0" | "1" | "2" | "5" | "10";
type TierKey = "loss" | "simpleWin" | "bigWin" | "megaWin" | "jackpot" | "zeroRespin";
interface TierRow {
  key: TierKey;
  frequencyPercent: number;
  payoutMultiplier: number | null;
}
interface Thresholds {
  simpleWinMax: number;
  bigWinMin: number;
  megaWinMin: number;
  jackpotMin: number;
  zeroRespinMin: number;
  zeroRespinMax: number;
}
interface CashConfig {
  targetRtpPercent: number;
  tiers: TierRow[];
  amountThresholds: Thresholds;
}
interface Board {
  symbols: Sym[];
  respunIndexes: number[];
  value: number;
  p: number;
}
interface CashOutcome {
  board: Pick<Board, "symbols" | "respunIndexes">;
  win: number;
}

const WEIGHTS: Record<Sym, number> = { null: 75, "0": 10, "1": 7, "2": 5, "5": 2, "10": 1 };
const MAX_ATTEMPTS = 300;

/** What's on the reels is the win (user's rule, 2026-12-16): the reels in play spell a number (blanks
 * skipped: 5 | 5 | 5 = 555, 5 | blank | 5 = 55). 0.10, 0.50 and 0.90 pay that number × 0.1; 1, 5 and
 * 10 pay the number itself. 0.10 and 1 play reel 1, 0.50 and 5 reels 1-2, 0.90 and 10 all 3. */
const BETS = [
  { bet: 0.1, reels: 1, share: 0.1 },
  { bet: 0.5, reels: 2, share: 0.1 },
  { bet: 0.9, reels: 3, share: 0.1 },
  { bet: 1, reels: 1, share: 1 },
  { bet: 5, reels: 2, share: 1 },
  { bet: 10, reels: 3, share: 1 },
];

const BASE_TIERS: TierRow[] = [
  { key: "loss", frequencyPercent: 53.38, payoutMultiplier: null },
  { key: "simpleWin", frequencyPercent: 40.15, payoutMultiplier: 0.68 },
  { key: "bigWin", frequencyPercent: 3.16, payoutMultiplier: 17.96 },
  { key: "megaWin", frequencyPercent: 0.3, payoutMultiplier: 144.16 },
  { key: "jackpot", frequencyPercent: 0.01, payoutMultiplier: 1221.45 },
  { key: "zeroRespin", frequencyPercent: 3.0, payoutMultiplier: 10.5 },
];
const BASE_THRESHOLDS: Thresholds = { simpleWinMax: 99, bigWinMin: 100, megaWinMin: 1000, jackpotMin: 10000, zeroRespinMin: 1, zeroRespinMax: 20 };

/** The board's number: the reels read left to right, blanks skipped (5 | 5 | 5 = 555). */
export function boardValue(symbols: readonly Sym[]): number {
  const text = symbols.filter((s) => s !== "null").join("");
  return text === "" ? 0 : parseInt(text, 10);
}

function rangeOf(key: TierKey, t: Thresholds): { min: number; max: number } {
  if (key === "simpleWin") return { min: 1, max: t.simpleWinMax };
  if (key === "bigWin") return { min: t.bigWinMin, max: t.megaWinMin - 1 };
  if (key === "megaWin") return { min: t.megaWinMin, max: t.jackpotMin - 1 };
  if (key === "jackpot") return { min: t.jackpotMin, max: Infinity };
  if (key === "zeroRespin") return { min: t.zeroRespinMin, max: t.zeroRespinMax };
  return { min: 0, max: 0 };
}

function probs(exclude: Sym[]): [Sym, number][] {
  const list = (Object.keys(WEIGHTS) as Sym[]).filter((s) => !exclude.includes(s));
  const total = list.reduce((s, k) => s + WEIGHTS[k], 0);
  return list.map((s) => [s, WEIGHTS[s] / total]);
}

function allBoards(perReel: [Sym, number][][], respunIndexes: number[]): Board[] {
  let out: { symbols: Sym[]; p: number }[] = [{ symbols: [], p: 1 }];
  for (const reel of perReel) out = out.flatMap((b) => reel.map(([s, p]) => ({ symbols: [...b.symbols, s], p: b.p * p })));
  return out.map(({ symbols, p }) => ({ symbols, respunIndexes, value: boardValue(symbols), p }));
}

/** The boards a band can land and their exact chances, under "try up to MAX_ATTEMPTS, else the closest". */
function fitBoards(boards: Board[], range: { min: number; max: number }): Board[] {
  const inside = boards.filter((b) => b.value >= range.min && b.value <= range.max);
  const pIn = inside.reduce((s, b) => s + b.p, 0);
  const pMissAll = Math.pow(Math.max(0, 1 - pIn), MAX_ATTEMPTS);
  const out = inside.map((b) => ({ ...b, p: (b.p / pIn) * (1 - pMissAll) }));
  if (pMissAll < 1e-15) return out;
  const groups = new Map<number, Board[]>();
  for (const b of boards) {
    if (b.value >= range.min && b.value <= range.max) continue;
    const d = b.value < range.min ? range.min - b.value : b.value - range.max;
    groups.set(d, [...(groups.get(d) ?? []), b]);
  }
  let atLeast = 1 - pIn;
  for (const [, g] of [...groups].sort((a, b) => a[0] - b[0])) {
    const pg = g.reduce((s, b) => s + b.p, 0);
    const best = Math.pow(Math.max(0, atLeast), MAX_ATTEMPTS) - Math.pow(Math.max(0, atLeast - pg), MAX_ATTEMPTS);
    for (const b of g) out.push({ ...b, p: (b.p / pg) * best });
    atLeast -= pg;
  }
  return out;
}

type Bands = Record<TierKey, Board[]>;
const bandCache = new Map<string, Bands>();
function bandsFor(t: Thresholds, reels: number): Bands {
  const key = `${reels}|${JSON.stringify(t)}`;
  const hit = bandCache.get(key);
  if (hit) return hit;
  const noZero = probs(["0"]);
  const plain = allBoards(Array.from({ length: reels }, () => noZero), []);
  const bands = {} as Bands;
  for (const k of ["loss", "simpleWin", "bigWin", "megaWin", "jackpot"] as TierKey[]) bands[k] = fitBoards(plain, rangeOf(k, t));
  const range = rangeOf("zeroRespin", t);
  if (reels === 1) bands.zeroRespin = fitBoards(plain, range);
  else {
    // a 0 lands on one reel, the others respin to a number
    const spots = Array.from({ length: reels }, (_, i) => i);
    bands.zeroRespin = spots.flatMap((at) => {
      const perReel = Array.from({ length: reels }, (_, i): [Sym, number][] => (i === at ? [["0", 1]] : probs(["null"])));
      const respun = Array.from({ length: reels }, (_, i) => i).filter((i) => i !== at);
      return fitBoards(allBoards(perReel, respun), range).map((b) => ({ ...b, p: b.p / spots.length }));
    });
  }
  if (bandCache.size > 60) bandCache.clear();
  bandCache.set(key, bands);
  return bands;
}

type BetRow = (typeof BETS)[number];
function rtpForBet(tiers: TierRow[], t: Thresholds, { bet, reels, share }: BetRow): number {
  const bands = bandsFor(t, reels);
  return (tiers.reduce((s, row) => s + row.frequencyPercent * (bands[row.key]?.reduce((v, b) => v + b.p * b.value, 0) ?? 0), 0) * share) / bet;
}

const averageRtp = (tiers: TierRow[], t: Thresholds) => BETS.reduce((s, b) => s + rtpForBet(tiers, t, b), 0) / BETS.length;

function rescale(tiers: TierRow[], scale: number): TierRow[] {
  const scaled = tiers.map((r) => (r.payoutMultiplier !== null ? { ...r, frequencyPercent: Math.max(0, r.frequencyPercent * scale) } : r));
  const wins = scaled.reduce((s, r) => (r.key === "loss" ? s : s + r.frequencyPercent), 0);
  return scaled.map((r) => (r.key === "loss" ? { ...r, frequencyPercent: Math.max(0, 100 - wins) } : r));
}

/** The bands each bet plays, by BETS index (re-fitted so every bet returns the target RTP). */
export interface CashPlayConfig {
  thresholds: Thresholds;
  tiersByBet: TierRow[][];
}

const betOf = (bet: number) => BETS.find((b) => Math.abs(b.bet - bet) < 1e-9)!;

export const cashMachineEngine: PlayEngine<CashPlayConfig, CashOutcome> & { rtpPercent: (c: CashPlayConfig, bet: number) => number } = {
  gameId: cashMachineMeta.id,
  betLevels: BETS.map((b) => b.bet),
  rtpPercent: (c, bet) => rtpForBet(c.tiersByBet[BETS.indexOf(betOf(bet))], c.thresholds, betOf(bet)),
  config(saved) {
    const v = saved as CashConfig | null;
    const valid = !!v && typeof v === "object" && typeof v.targetRtpPercent === "number" && Array.isArray(v.tiers) && v.tiers.length > 0 && !!v.amountThresholds;
    const c: CashConfig = valid ? v : { targetRtpPercent: DEFAULT_SLOT_TARGET_RTP_PERCENT, tiers: BASE_TIERS, amountThresholds: BASE_THRESHOLDS };
    const t = c.amountThresholds;
    const target = capTargetRtp(c.targetRtpPercent);
    const rtpOf = (rows: TierRow[]) => averageRtp(rows, t);
    const fitted = Math.abs(rtpOf(c.tiers) - target) < 0.05 ? c.tiers : fitFrequencies(c.tiers, rtpOf, rescale, target);
    const tiers = capLossPercent(fitted, rtpOf, target);
    return { thresholds: t, tiersByBet: BETS.map((b) => fitFrequencies(tiers, (rows) => rtpForBet(rows, t, b), rescale, target, 0.001)) };
  },
  draw(config, bet) {
    const row = betOf(bet);
    const { reels, share } = row;
    const tier = weighted(config.tiersByBet[BETS.indexOf(row)], (r) => r.frequencyPercent);
    const board = weighted(bandsFor(config.thresholds, reels)[tier.key], (b) => b.p);
    return { board, win: Math.round(board.value * share * 100) / 100 };
  },
  maxWin: (o) => o.win,
  loss: (_config, bet) => ({ board: { symbols: Array.from({ length: betOf(bet).reels }, (): Sym => "null"), respunIndexes: [] }, win: 0 }),
  build(o) {
    return {
      view: { symbols: o.board.symbols, activeReels: o.board.symbols.length, respunIndexes: o.board.respunIndexes },
      reelSymbols: [o.board.symbols],
      win: o.win,
    };
  },
};

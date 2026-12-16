import { secureRandomInt } from "../../utils/rng";

/**
 * The three Kenos' maths: paytables, the draw and the admin's settings. The same code as the browser's
 * admin Keno page measures with (frontEnd src/games/shared/keno.ts) — change both together.
 */

export const POOL_SIZE = 80;

export const DRAWN_COUNT = 20;

export const MIN_PICKS = 1;

export const MAX_PICKS = 10;

export type KenoGameId = "hexa-keno" | "super-keno-balls" | "supernova-keno";

/** SuperNova Keno pays a win this many times when its last ball is one of the matches. Fixed — its
 * art says "WIN X4" / "x4" — so the admin page doesn't let it be changed. */
export const SUPERNOVA_LAST_BALL_MULTIPLIER = 4;

export interface KenoGameSettings {
  targetRtpPercent: number;
  /** Pay in x bet, indexed [picks][matches]; row 0 unused. */
  paytable: number[][];
  /** Pay multiplier when the bonus (last) ball is one of the matches; null = no bonus ball (Hexa Keno). */
  bonusMultiplier: number | null;
  betLevels: number[];
}

export type KenoRtpConfig = Record<KenoGameId, KenoGameSettings>;

export const DEFAULT_KENO_TARGET_RTP_PERCENT = 85;

 // 90 until 2026-11-24, 75 until 2026-12-14 (the default paytables below are re-balanced to it). Same value in the backend: services/kenoRtp.ts

/** Fewest hits that can win for a pick count — fewer always pays nothing. 10 picks needs at
 * least 4 hits; every other pick count can win from any hit the paytable pays. */
const MIN_WINNING_HITS: Partial<Record<number, number>> = { 10: 4 };

export const minWinningHits = (picks: number): number => MIN_WINNING_HITS[picks] ?? 0;

const DEFAULT_BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

const SUPERNOVA_BET_LEVELS = [0.1, 0.2, 0.5, 1, 2, 5];

/** Default paytables, 90% RTP per pick count with whole-number pays (balanceAllRows). Each row's
 * fewest paying hits is set so its loss rate sits as close to 75-80% as that pick count allows —
 * keno's odds only offer a few loss rates per pick count (e.g. 2 picks loses 56% or 94%), noted
 * per row. 1 and 2 picks can't land exactly on 90% with whole pays, so they sit at the closest
 * value below it. */
const DEFAULT_PAYTABLES: Record<KenoGameId, number[][]> = {
  "hexa-keno": [
    [],
    [0, 3], // loss 75.0%
    [0, 0, 15], // loss 94.0%
    [0, 0, 2, 45], // loss 84.7%
    [0, 0, 2, 5, 84], // loss 74.1%
    [0, 0, 0, 4, 20, 500], // loss 90.3%
    [0, 0, 0, 2, 4, 96, 1772], // loss 83.8%
    [0, 0, 0, 1, 3, 14, 389, 6665], // loss 76.3%
    [0, 0, 0, 1, 3, 9, 49, 820, 6565], // loss 68.3%
    [0, 0, 0, 0, 3, 5, 32, 210, 2455, 9887], // loss 84.7%
    [0, 0, 0, 0, 2, 5, 17, 66, 309, 772, 2059], // loss 78.8%
  ],
  "super-keno-balls": [
    [],
    [0, 3], // loss 75.0%
    [0, 0, 11], // loss 94.0%
    [0, 0, 1, 36], // loss 84.7%
    [0, 0, 1, 4, 76], // loss 74.1%
    [0, 0, 0, 1, 8, 552], // loss 90.3%
    [0, 0, 0, 1, 2, 62, 1160], // loss 83.8%
    [0, 0, 0, 1, 1, 9, 178, 3572], // loss 76.3%
    [0, 0, 0, 1, 1, 2, 35, 578, 4852], // loss 68.3%
    [0, 0, 0, 0, 1, 2, 26, 146, 1828, 7378], // loss 84.7%
    [0, 0, 0, 0, 1, 4, 8, 25, 131, 526, 1003], // loss 78.8%
  ],
  // The pays the game was delivered with (its 100-entry bet = 1x), balanced to the target below.
  "supernova-keno": [
    [],
    [0, 3],
    [0, 0, 9],
    [0, 0, 2, 25],
    [0, 0, 1, 5, 100],
    [0, 0, 0, 2, 15, 500],
    [0, 0, 0, 1, 5, 50, 1500],
    [0, 0, 0, 1, 3, 20, 200, 2000],
    [0, 0, 0, 0, 2, 10, 50, 1000, 2000],
    [0, 0, 0, 0, 1, 5, 20, 200, 2000, 2000],
    [0, 0, 0, 0, 1, 4, 10, 24, 116, 2000, 2000],
  ],
};

function choose(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

/** Probability of exactly `matches` of `picks` numbers being drawn. */
export function matchProbability(picks: number, matches: number): number {
  return (choose(picks, matches) * choose(POOL_SIZE - picks, DRAWN_COUNT - matches)) / choose(POOL_SIZE, DRAWN_COUNT);
}

/** Average pay factor from the bonus ball given `matches` (1 when there's no bonus ball). */
function bonusFactor(settings: KenoGameSettings, matches: number): number {
  if (!settings.bonusMultiplier) return 1;
  return 1 + (matches / DRAWN_COUNT) * (settings.bonusMultiplier - 1);
}

/** Exact RTP percent for players who pick `picks` numbers. */
export function rowRtpPercent(settings: KenoGameSettings, picks: number): number {
  let ev = 0;
  const row = settings.paytable[picks] ?? [];
  for (let m = 0; m <= picks; m++) ev += matchProbability(picks, m) * (row[m] ?? 0) * bonusFactor(settings, m);
  return ev * 100;
}

export const round2 = (x: number) => Math.round(x * 100) / 100;

/** Pays are whole numbers (e.g. 4x) — no decimal rewards. */
export const roundPay = (x: number) => Math.round(x);

/** True when pays never drop as hits go up (the 0-hit pay, if any, is left out). */
function isNonDecreasing(row: number[]): boolean {
  for (let m = 2; m < row.length; m++) if (row[m] < row[m - 1]) return false;
  return true;
}

/**
 * Scales one row's pays so it returns the target RTP, keeping their proportions, rounded to whole
 * numbers. Rounding alone can leave a row a few percent off, so it then fine-tunes greedily: each
 * pass applies the single nudge (±1, or ±5% of the pay for big pays) that brings the row closest
 * to the target while pays still rise with hits, until nothing improves or it's within 0.05%.
 * Landing over the target counts double, so a row that can't be exact settles just below it
 * rather than above. Small pays may drop to 0 — whole numbers can't go between 0 and 1x.
 */
export function balanceRow(settings: KenoGameSettings, picks: number): number[] {
  const minHits = minWinningHits(picks);
  const row = settings.paytable[picks].map((v, m) => (m < minHits ? 0 : v));
  const withRow = (r: number[]) => ({ ...settings, paytable: settings.paytable.map((x, p) => (p === picks ? r : x)) });
  const rtp = rowRtpPercent(withRow(row), picks);
  if (!(rtp > 0)) return row;
  const scale = settings.targetRtpPercent / rtp;
  let best = row.map((v) => roundPay(v * scale));
  const errorOf = (r: number[]) => {
    const diff = rowRtpPercent(withRow(r), picks) - settings.targetRtpPercent;
    return diff > 0 ? 2 * diff : -diff;
  };
  let bestErr = errorOf(best);

  for (let pass = 0; pass < 2000 && bestErr > 0.05; pass++) {
    let moved = false;
    let candidate = best;
    let candidateErr = bestErr;
    best.forEach((v, m) => {
      if (row[m] === 0) return; // keep pays the admin set to nothing at nothing
      for (const step of new Set([1, Math.max(1, Math.round(v * 0.05))])) {
        for (const next of [v + step, v - step]) {
          if (next < 0) continue;
          const trial = best.map((x, k) => (k === m ? next : x));
          if (!isNonDecreasing(trial)) continue;
          const err = errorOf(trial);
          if (err < candidateErr - 1e-9) {
            candidate = trial;
            candidateErr = err;
            moved = true;
          }
        }
      }
    });
    if (!moved) break;
    best = candidate;
    bestErr = candidateErr;
  }
  return best;
}

/** Every row scaled to the target — each pick count is a separate bet the player chooses, so
 * each must pay back the target on its own. */
export function balanceAllRows(settings: KenoGameSettings): number[][] {
  return settings.paytable.map((row, picks) => (picks === 0 ? row : balanceRow(settings, picks)));
}

/** The default paytables (written for 90%) re-balanced to DEFAULT_KENO_TARGET_RTP_PERCENT. */
let balancedDefault: KenoRtpConfig | null = null;

export function getKenoDefaultConfig(): KenoRtpConfig {
  if (!balancedDefault) {
    balancedDefault = rawKenoDefaultConfig();
    for (const s of Object.values(balancedDefault)) s.paytable = balanceAllRows(s);
  }
  return JSON.parse(JSON.stringify(balancedDefault)) as KenoRtpConfig;
}

function rawKenoDefaultConfig(): KenoRtpConfig {
  return {
    "hexa-keno": {
      targetRtpPercent: DEFAULT_KENO_TARGET_RTP_PERCENT,
      paytable: DEFAULT_PAYTABLES["hexa-keno"].map((r) => [...r]),
      bonusMultiplier: null,
      betLevels: [...DEFAULT_BET_LEVELS],
    },
    "super-keno-balls": {
      targetRtpPercent: DEFAULT_KENO_TARGET_RTP_PERCENT,
      paytable: DEFAULT_PAYTABLES["super-keno-balls"].map((r) => [...r]),
      bonusMultiplier: 4,
      betLevels: [...DEFAULT_BET_LEVELS],
    },
    "supernova-keno": {
      targetRtpPercent: DEFAULT_KENO_TARGET_RTP_PERCENT,
      paytable: DEFAULT_PAYTABLES["supernova-keno"].map((r) => [...r]),
      bonusMultiplier: SUPERNOVA_LAST_BALL_MULTIPLIER,
      betLevels: [...SUPERNOVA_BET_LEVELS],
    },
  };
}

const isWholePay = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0;

function isValidSettings(v: unknown, hasBonus: boolean): v is KenoGameSettings {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  const table = s.paytable as unknown[] | undefined;
  const bets = s.betLevels as unknown[] | undefined;
  return (
    typeof s.targetRtpPercent === "number" &&
    Array.isArray(table) &&
    table.length === MAX_PICKS + 1 &&
    table.every((row, picks) => picks === 0 || (Array.isArray(row) &&
          row.length === picks + 1 &&
          row.every((v, m) => isWholePay(v) && (m >= minWinningHits(picks) || v === 0)))) &&
    Array.isArray(bets) &&
    bets.length > 0 &&
    bets.every((b) => typeof b === "number" && b > 0) &&
    (hasBonus ? typeof s.bonusMultiplier === "number" && s.bonusMultiplier >= 1 : s.bonusMultiplier === null)
  );
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function parseKenoRtpConfig(saved: unknown): KenoRtpConfig {
  if (!saved || typeof saved !== "object") return getKenoDefaultConfig();
  const parsed = { ...(saved as Record<string, unknown>) };
  if (!isValidSettings(parsed["hexa-keno"], false) || !isValidSettings(parsed["super-keno-balls"], true)) {
    return getKenoDefaultConfig();
  }
  // Configs saved before SuperNova Keno was added don't have it: it starts on its defaults, and
  // the other games keep what the admin saved.
  const nova = parsed["supernova-keno"];
  if (!isValidSettings(nova, true) || nova.bonusMultiplier !== SUPERNOVA_LAST_BALL_MULTIPLIER) {
    parsed["supernova-keno"] = getKenoDefaultConfig()["supernova-keno"];
  }
  return parsed as unknown as KenoRtpConfig;
}

/** Draws DRAWN_COUNT unique numbers from 1..POOL_SIZE (partial Fisher-Yates — the last one
 * drawn is uniform over all drawn numbers, which the bonus-ball math relies on). */
export function drawNumbers(): number[] {
  const pool = Array.from({ length: POOL_SIZE }, (_, i) => i + 1);
  for (let i = 0; i < DRAWN_COUNT; i++) {
    const j = i + secureRandomInt(pool.length - i);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, DRAWN_COUNT);
}

/** Returns an error message if `picks` is malformed, otherwise null. */
export function validatePicks(picks: number[]): string | null {
  if (picks.length < MIN_PICKS || picks.length > MAX_PICKS) return `Pick between ${MIN_PICKS} and ${MAX_PICKS} numbers`;
  if (!picks.every((p) => Number.isInteger(p) && p >= 1 && p <= POOL_SIZE)) {
    return `Picks must be whole numbers between 1 and ${POOL_SIZE}`;
  }
  if (new Set(picks).size !== picks.length) return "Picks must be unique";
  return null;
}

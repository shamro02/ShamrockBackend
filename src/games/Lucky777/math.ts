/**
 * Lucky 777: the game's rules and odds. COPY in backEnd / frontEnd src/games/Lucky777/math.ts (the admin RTP
 * page and the game's pay screen use the frontEnd one; the server plays with the other): change both
 * together. No imports, no randomness of its own.
 *
 * - 3 reels, 3 rows, 9 fixed lines: 3 of a kind on a line pays. The wild stands in for every symbol.
 * - Each reel stops in one of two ways: FULL, two whole symbols (top and bottom row), or STAGGERED, one whole
 *   symbol in the middle row between two halves. Only whole symbols count for a line.
 * - Pays are x the LINE BET (bet / 9), each line's win rounded to a whole cent.
 *
 * The odds are real reels: `reelCounts` says how many of each symbol sit on each reel, and every stop is
 * equally likely. The target RTP is met by playing a share of the spins on them and making the others lose
 * (`playShare`), so pays never change. Everything is added up exactly, at every bet.
 */

/** Best paying first. */
export const SYMBOL_IDS = ["WILD", "RED7", "WHITE7", "BLUE7", "BAR3", "BAR2", "BAR1"] as const;
export type SymbolId = (typeof SYMBOL_IDS)[number];
export const SYMBOL_NAMES: Record<SymbolId, string> = {
  WILD: "Wild",
  RED7: "Red 7",
  WHITE7: "Silver 7",
  BLUE7: "Blue 7",
  BAR3: "Triple BAR",
  BAR2: "Double BAR",
  BAR1: "Single BAR",
};

/** Three on a line, x the line bet. */
export const LINE_PAYS: Record<SymbolId, number> = { WILD: 300, RED7: 77, WHITE7: 40, BLUE7: 25, BAR3: 15, BAR2: 8, BAR1: 4 };

export const REELS = 3;
export const ROWS = 3;
/** The row each line uses on the three reels (0 is the top one). */
export const PAYLINES: readonly (readonly [number, number, number])[] = [
  [0, 0, 0], [1, 1, 1], [2, 2, 2], [0, 1, 2], [2, 1, 0], [0, 1, 0], [1, 2, 1], [1, 0, 1], [2, 1, 2],
];
export const LINES = PAYLINES.length;

/** The whole bet per spin. */
export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9, 10];

/** How often each reel makes the staggered stop. */
export const STAGGER_CHANCE: readonly number[] = [0.25, 0.75, 0.25];

export type Rng = () => number;
export type Strips = readonly (readonly SymbolId[])[];
/** How one reel came to rest. Full: two whole symbols, [top, bottom]. Staggered: one whole symbol between two
 * halves, [half above, middle, half below]. */
export interface ReelStop {
  staggered: boolean;
  symbols: SymbolId[];
}
export interface LineWin {
  /** 0-based line. */
  line: number;
  symbol: SymbolId;
  /** Money. */
  amount: number;
}
export interface PlayedSpin {
  stops: ReelStop[];
  wins: LineWin[];
  win: number;
}

const toCents = (money: number) => Math.round(money * 100);
/** What three of a symbol on one line pays, for a whole bet. */
export const lineWin = (symbol: SymbolId, bet: number) => Math.round((LINE_PAYS[symbol] * toCents(bet)) / LINES) / 100;

// --- The admin's settings ----------------------------------------------------------------------------------

/** How many of each symbol sit on reels 1-3. */
export type ReelCounts = Record<SymbolId, number[]>;
export interface Lucky777RtpConfig {
  targetRtpPercent: number;
  reelCounts: ReelCounts;
}

/** Table 1: these reels return 94.9% by themselves and pay on 1 spin in 3. */
export const BASE_REEL_COUNTS: ReelCounts = {
  WILD: [6, 2, 6],
  RED7: [2, 2, 2],
  WHITE7: [2, 2, 2],
  BLUE7: [2, 2, 2],
  BAR3: [3, 4, 2],
  BAR2: [2, 2, 2],
  BAR1: [9, 10, 9],
};

/** Table 2: much the same return, in more and smaller wins (2 spins in 5). */
export const MORE_WINS_REEL_COUNTS: ReelCounts = {
  WILD: [2, 5, 5],
  RED7: [1, 1, 1],
  WHITE7: [1, 1, 2],
  BLUE7: [2, 1, 2],
  BAR3: [2, 1, 1],
  BAR2: [2, 1, 2],
  BAR1: [10, 10, 10],
};

export const MAX_SYMBOL_COUNT = 60;
export const cloneCounts = (counts: ReelCounts): ReelCounts => Object.fromEntries(SYMBOL_IDS.map((id) => [id, [...counts[id]]])) as ReelCounts;

/** What's wrong with the reels, or null. */
export function reelCountsProblem(value: unknown): string | null {
  if (!value || typeof value !== "object") return "The reels are missing";
  const counts = value as Record<string, unknown>;
  for (const id of SYMBOL_IDS) {
    const row = counts[id];
    if (!Array.isArray(row) || row.length !== REELS) return `${SYMBOL_NAMES[id]} needs a number for each of the 3 reels`;
    if (!row.every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_SYMBOL_COUNT)) return `${SYMBOL_NAMES[id]}: use whole numbers from 0 to ${MAX_SYMBOL_COUNT}`;
  }
  const ok = counts as ReelCounts;
  for (let reel = 0; reel < REELS; reel++) {
    // fewer than this and a losing spin may not exist
    if (SYMBOL_IDS.filter((id) => id !== "WILD" && ok[id][reel] > 0).length < 3) return `Reel ${reel + 1} needs at least 3 different symbols besides the Wild`;
  }
  return null;
}

export function isValidConfig(value: unknown): value is Lucky777RtpConfig {
  if (!value || typeof value !== "object") return false;
  const c = value as Record<string, unknown>;
  return typeof c.targetRtpPercent === "number" && Number.isFinite(c.targetRtpPercent) && reelCountsProblem(c.reelCounts) === null;
}

// --- Reels -------------------------------------------------------------------------------------------------

/** The same numbers every time, everywhere. */
function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Lays a reel out with equal symbols spread apart. The same counts always give the same reel. */
function buildStrip(reel: number, counts: ReelCounts): SymbolId[] {
  const rng = seeded(7770 + reel * 97);
  const placed: { id: SymbolId; at: number }[] = [];
  for (const id of SYMBOL_IDS) {
    const n = counts[id][reel];
    const offset = rng();
    for (let i = 0; i < n; i++) placed.push({ id, at: (i + offset + rng() * 0.35) / n });
  }
  return placed.sort((a, b) => a.at - b.at).map((p) => p.id);
}
export const buildStrips = (counts: ReelCounts): Strips => Array.from({ length: REELS }, (_, reel) => buildStrip(reel, counts));

const stopAt = (strip: readonly SymbolId[], at: number, staggered: boolean): ReelStop => ({
  staggered,
  symbols: Array.from({ length: staggered ? 3 : 2 }, (_, i) => strip[(at + i) % strip.length]),
});
export const drawStops = (strips: Strips, rng: Rng): ReelStop[] =>
  strips.map((strip, reel) => stopAt(strip, Math.floor(rng() * strip.length), rng() < STAGGER_CHANCE[reel]));

/** Which of the stop's symbols rests in a row, or -1. The halves at the edge are in no row and never pay. */
export const symbolInRow = ({ staggered }: ReelStop, row: number) => (staggered ? [-1, 1, -1] : [0, -1, 1])[row];

/** The symbol three cells pay as, or null (also when one is empty). Three wilds pay as the wild. */
export function lineSymbol(cells: readonly (SymbolId | undefined)[]): SymbolId | null {
  const target = cells.find((s) => s !== "WILD");
  if (target === undefined) return cells.includes(undefined) ? null : "WILD";
  return cells.every((s) => s === target || s === "WILD") ? target : null;
}

/** Everything the stops pay for a whole bet of `bet`. */
export function playStops(stops: ReelStop[], bet: number): PlayedSpin {
  const wins = PAYLINES.flatMap((rows, line): LineWin[] => {
    const symbol = lineSymbol(rows.map((row, reel) => stops[reel].symbols[symbolInRow(stops[reel], row)]));
    return symbol ? [{ line, symbol, amount: lineWin(symbol, bet) }] : [];
  });
  return { stops, wins, win: wins.reduce((sum, w) => sum + toCents(w.amount), 0) / 100 };
}

/** Pays nothing, whatever the reels. Also what the reels show before the first spin. */
export const SAFE_LOSS: readonly ReelStop[] = [
  { staggered: false, symbols: ["RED7", "BAR2"] },
  { staggered: true, symbols: ["BAR3", "WILD", "WHITE7"] },
  { staggered: false, symbols: ["BLUE7", "BAR1"] },
];
const LOSS_TRIES = 300;

/** A spin of the reels that pays nothing. */
export function losingSpin(strips: Strips, rng: Rng, bet: number): PlayedSpin {
  for (let i = 0; i < LOSS_TRIES; i++) {
    const spin = playStops(drawStops(strips, rng), bet);
    if (!spin.wins.length) return spin;
  }
  return playStops(SAFE_LOSS.map((stop) => ({ ...stop, symbols: [...stop.symbols] })), bet);
}

// --- What the reels return ---------------------------------------------------------------------------------

export interface Measured {
  /** How many lines each symbol wins per spin, on average. */
  lineRate: Record<SymbolId, number>;
  /** Share of the spins that pay something. */
  hitRate: number;
}

/** Adds up every way the reels can stop. Exact. */
export function measureReels(counts: ReelCounts): Measured {
  // stops that look the same are counted once, with their chances added up
  const looks = buildStrips(counts).map((strip, reel) => {
    const chances = new Map<string, { stop: ReelStop; chance: number }>();
    for (const staggered of [false, true]) {
      const chance = (staggered ? STAGGER_CHANCE[reel] : 1 - STAGGER_CHANCE[reel]) / strip.length;
      strip.forEach((_, at) => {
        const stop = stopAt(strip, at, staggered);
        const key = staggered ? stop.symbols[1] : stop.symbols.join();
        const same = chances.get(key);
        if (same) same.chance += chance;
        else chances.set(key, { stop, chance });
      });
    }
    return [...chances.values()].map(({ stop, chance }) => ({ rows: [0, 1, 2].map((row): SymbolId | undefined => stop.symbols[symbolInRow(stop, row)]), chance }));
  });
  const lineRate = Object.fromEntries(SYMBOL_IDS.map((id) => [id, 0])) as Record<SymbolId, number>;
  let hitRate = 0;
  for (const a of looks[0]) {
    for (const b of looks[1]) {
      for (const c of looks[2]) {
        const chance = a.chance * b.chance * c.chance;
        let won = false;
        for (const [x, y, z] of PAYLINES) {
          const symbol = lineSymbol([a.rows[x], b.rows[y], c.rows[z]]);
          if (!symbol) continue;
          lineRate[symbol] += chance;
          won = true;
        }
        if (won) hitRate += chance;
      }
    }
  }
  return { lineRate, hitRate };
}

const measured = new Map<string, Measured>();
export function measure(counts: ReelCounts): Measured {
  const key = SYMBOL_IDS.map((id) => counts[id].join()).join("|");
  let m = measured.get(key);
  if (!m) {
    m = measureReels(counts);
    if (measured.size > 200) measured.clear();
    measured.set(key, m);
  }
  return m;
}

/** What each symbol returns (%) by itself. With a `bet`: as paid at that bet, its wins rounded to cents. */
export function symbolRtpPercent(counts: ReelCounts, id: SymbolId, bet?: number): number {
  return 100 * measure(counts).lineRate[id] * (bet === undefined ? LINE_PAYS[id] / LINES : lineWin(id, bet) / bet);
}
/** What the reels return (%) by themselves. */
export const reelsRtpPercent = (counts: ReelCounts, bet?: number) => SYMBOL_IDS.reduce((sum, id) => sum + symbolRtpPercent(counts, id, bet), 0);
/** The share of the spins played on the reels: the others are made to lose, to land on the target. */
export const playShare = (c: Lucky777RtpConfig, bet?: number) => Math.min(1, c.targetRtpPercent / reelsRtpPercent(c.reelCounts, bet));
export const canReachTarget = (c: Lucky777RtpConfig) => reelsRtpPercent(c.reelCounts) >= c.targetRtpPercent - 0.005;

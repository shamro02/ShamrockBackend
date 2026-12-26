/**
 * Golden Dragon: the game's rules and odds. COPY in backEnd / frontEnd src/games/GoldenDragon/math.ts
 * (the admin RTP page and the game's pay screen use the frontEnd one; the server plays with the other):
 * change both together. No imports, no randomness of its own.
 *
 * - 5 reels x 3 rows, 64 fixed lines. A line pays when its symbol runs from reel 1 across 3, 4 or 5 reels.
 * - Pays are x the whole bet, per line, with at most one decimal: on bets in steps of $0.10 every win is
 *   whole cents. Wins on different lines add up.
 * - The Lucky Coin (wild) stands in for every symbol. It sits on reels 2-4 only and never pays by itself.
 *
 * The odds are real reels: `reelCounts` says how many of each symbol sit on each reel, and every stop is
 * equally likely. The reels alone return `reelsRtpPercent` (exact, no simulation); the target RTP is met by
 * playing that share of the spins on them and making the rest lose (`playShare`), so pays never change.
 */

export type SymbolId = "dragon" | "phoenix" | "tiger" | "pig" | "jade" | "K" | "Q" | "J" | "8" | "wild";
/** grid[reel][row], 5 reels by 3 rows (0 = top). */
export type Grid = SymbolId[][];
/** [reel, row]. */
export type Cell = [reel: number, row: number];

export interface SymbolDef {
  name: string;
  /** Pays for 3, 4 and 5 in a row on one line, x the whole bet. [] = never pays by itself (the wild). */
  pays: number[];
}

export interface LineWin {
  /** 1-based line number, as on the pay screen. */
  line: number;
  symbol: SymbolId;
  /** Reels in a row from reel 1 (3-5). */
  count: number;
  /** x the whole bet. */
  pay: number;
  /** Money. */
  amount: number;
  cells: Cell[];
}

export const REELS = 5;
export const ROWS = 3;

/** Whole bet per spin, in dollars. Steps of $0.10 keep every win in whole cents. */
export const BET_LEVELS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];

export const WILD: SymbolId = "wild";

/** Highest pay first. */
export const SYMBOLS: Record<SymbolId, SymbolDef> = {
  dragon: { name: "Dragon", pays: [1, 4, 16] },
  phoenix: { name: "Phoenix", pays: [0.8, 2.4, 10] },
  tiger: { name: "Tiger", pays: [0.6, 1.6, 6] },
  pig: { name: "Golden Pig", pays: [0.5, 1.2, 4] },
  jade: { name: "Jade", pays: [0.4, 1, 3] },
  K: { name: "K", pays: [0.3, 0.6, 2.4] },
  Q: { name: "Q", pays: [0.3, 0.6, 2] },
  J: { name: "J", pays: [0.2, 0.5, 1.6] },
  "8": { name: "8", pays: [0.2, 0.4, 1.2] },
  wild: { name: "Lucky Coin (Wild)", pays: [] },
};
/** In this order everywhere (an object's own order would put "8" first). */
export const SYMBOL_IDS: SymbolId[] = ["dragon", "phoenix", "tiger", "pig", "jade", "K", "Q", "J", "8", "wild"];

/** The row (0 top, 1 middle, 2 bottom) each line uses on reels 1-5. Line 1 is index 0. */
export const LINES: number[][] = [
  [1, 1, 1, 1, 1], //  1
  [0, 0, 0, 0, 0], //  2
  [2, 2, 2, 2, 2], //  3
  [0, 1, 2, 1, 0], //  4
  [2, 1, 0, 1, 2], //  5
  [1, 0, 0, 0, 1], //  6
  [1, 2, 2, 2, 1], //  7
  [0, 0, 1, 2, 2], //  8
  [2, 2, 1, 0, 0], //  9
  [1, 2, 1, 0, 1], // 10
  [1, 0, 1, 2, 1], // 11
  [0, 1, 1, 1, 0], // 12
  [2, 1, 1, 1, 2], // 13
  [0, 1, 0, 1, 0], // 14
  [2, 1, 2, 1, 2], // 15
  [1, 1, 0, 1, 1], // 16
  [1, 1, 2, 1, 1], // 17
  [1, 0, 1, 0, 1], // 18
  [1, 2, 1, 2, 1], // 19
  [0, 0, 1, 0, 0], // 20
  [2, 2, 1, 2, 2], // 21
  [0, 1, 2, 2, 2], // 22
  [2, 1, 0, 0, 0], // 23
  [0, 0, 0, 1, 2], // 24
  [2, 2, 2, 1, 0], // 25
  [0, 0, 0, 0, 1], // 26
  [0, 0, 0, 1, 1], // 27
  [0, 0, 1, 1, 1], // 28
  [0, 1, 1, 1, 1], // 29
  [1, 0, 0, 0, 0], // 30
  [1, 1, 0, 0, 0], // 31
  [1, 1, 1, 0, 0], // 32
  [1, 1, 1, 1, 0], // 33
  [1, 1, 1, 1, 2], // 34
  [1, 1, 1, 2, 2], // 35
  [1, 1, 2, 2, 2], // 36
  [1, 2, 2, 2, 2], // 37
  [2, 1, 1, 1, 1], // 38
  [2, 2, 1, 1, 1], // 39
  [2, 2, 2, 1, 1], // 40
  [2, 2, 2, 2, 1], // 41
  [0, 0, 1, 1, 2], // 42
  [0, 1, 1, 1, 2], // 43
  [0, 1, 1, 2, 2], // 44
  [2, 1, 1, 0, 0], // 45
  [2, 1, 1, 1, 0], // 46
  [2, 2, 1, 1, 0], // 47
  [0, 0, 0, 1, 0], // 48
  [0, 0, 1, 1, 0], // 49
  [0, 1, 0, 0, 0], // 50
  [0, 1, 1, 0, 0], // 51
  [1, 0, 0, 1, 1], // 52
  [1, 0, 1, 1, 1], // 53
  [1, 1, 0, 0, 1], // 54
  [1, 1, 1, 0, 1], // 55
  [1, 1, 1, 2, 1], // 56
  [1, 1, 2, 2, 1], // 57
  [1, 2, 1, 1, 1], // 58
  [1, 2, 2, 1, 1], // 59
  [2, 1, 1, 2, 2], // 60
  [2, 1, 2, 2, 2], // 61
  [2, 2, 1, 1, 2], // 62
  [2, 2, 2, 1, 2], // 63
  [0, 0, 1, 2, 1], // 64
];

// --- The admin's settings ----------------------------------------------------------------------------

/** How many of each symbol sit on reels 1-5. */
export type ReelCounts = Record<SymbolId, number[]>;

export interface GoldenDragonRtpConfig {
  targetRtpPercent: number;
  reelCounts: ReelCounts;
}

/** Table 1: the delivered game's 92% reels. */
export const BASE_REEL_COUNTS: ReelCounts = {
  dragon: [2, 2, 2, 2, 2],
  phoenix: [3, 3, 3, 3, 3],
  tiger: [3, 3, 3, 3, 3],
  pig: [4, 3, 4, 4, 4],
  jade: [5, 4, 5, 5, 5],
  K: [8, 8, 8, 8, 8],
  Q: [9, 9, 9, 9, 9],
  J: [10, 10, 10, 10, 10],
  "8": [11, 11, 11, 12, 11],
  wild: [0, 3, 3, 3, 0],
};

/** Table 2: reels that also return 92%, but win on 57% of their spins instead of 45% (smaller wins). */
export const MORE_WINS_REEL_COUNTS: ReelCounts = {
  dragon: [1, 1, 2, 3, 5],
  phoenix: [2, 3, 3, 6, 5],
  tiger: [2, 3, 2, 4, 2],
  pig: [2, 3, 4, 5, 9],
  jade: [3, 2, 9, 9, 10],
  K: [11, 10, 12, 16, 9],
  Q: [11, 8, 4, 8, 17],
  J: [11, 12, 15, 8, 10],
  "8": [11, 12, 15, 20, 14],
  wild: [0, 3, 3, 1, 0],
};

export const MAX_SYMBOL_COUNT = 40;
/** The wild may not sit on the first or the last reel. */
export const wildAllowed = (reel: number) => reel > 0 && reel < REELS - 1;

export const cloneCounts = (counts: ReelCounts): ReelCounts =>
  Object.fromEntries(SYMBOL_IDS.map((id) => [id, [...counts[id]]])) as ReelCounts;

/** What's wrong with the reels, or null. */
export function reelCountsProblem(v: unknown): string | null {
  if (!v || typeof v !== "object") return "The reels are missing";
  const counts = v as Record<string, unknown>;
  for (const id of SYMBOL_IDS) {
    const row = counts[id];
    if (!Array.isArray(row) || row.length !== REELS) return `${SYMBOLS[id].name} needs a number for each of the 5 reels`;
    if (!row.every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_SYMBOL_COUNT)) return `${SYMBOLS[id].name}: use whole numbers from 0 to ${MAX_SYMBOL_COUNT}`;
  }
  const ok = counts as ReelCounts;
  if (ok.wild.some((n, reel) => n > 0 && !wildAllowed(reel))) return "The wild can only sit on reels 2, 3 and 4";
  for (let reel = 0; reel < REELS; reel++) {
    // fewer than this and a losing spin may not exist
    if (SYMBOL_IDS.filter((id) => id !== WILD && ok[id][reel] > 0).length < 4) return `Reel ${reel + 1} needs at least 4 different symbols`;
  }
  return null;
}

export function isValidConfig(v: unknown): v is GoldenDragonRtpConfig {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  return typeof c.targetRtpPercent === "number" && Number.isFinite(c.targetRtpPercent) && reelCountsProblem(c.reelCounts) === null;
}

// --- Reels -------------------------------------------------------------------------------------------

/** The order equal counts are laid out in. It decides which symbols sit next to each other, and with that
 * how often the reels win (not what they return): kept as delivered, "8" first. */
const LAYOUT_ORDER: SymbolId[] = ["8", ...SYMBOL_IDS.filter((id) => id !== "8")];

/** Lays one reel out evenly (smooth weighted round-robin): copies of a symbol are spread around it. The
 * same counts always give the same reel. */
export function buildStrip(counts: ReelCounts, reel: number): SymbolId[] {
  const entries = LAYOUT_ORDER.map((id) => ({ id, n: counts[id][reel], current: 0 })).filter((e) => e.n > 0);
  const total = entries.reduce((sum, e) => sum + e.n, 0);
  const strip: SymbolId[] = [];
  for (let step = 0; step < total; step++) {
    let best = entries[0];
    for (const e of entries) {
      e.current += e.n;
      if (e.current > best.current) best = e;
    }
    best.current -= total;
    strip.push(best.id);
  }
  return strip;
}

export const buildStrips = (counts: ReelCounts): SymbolId[][] => Array.from({ length: REELS }, (_, reel) => buildStrip(counts, reel));

/** What the reels alone return, exactly. Every line has the same odds: on it, each reel shows a symbol as
 * often as that symbol sits on the reel. Reel 1 has no wild, so its symbol is the line's. */
export function reelsRtpPercent(counts: ReelCounts): number {
  const size = Array.from({ length: REELS }, (_, r) => SYMBOL_IDS.reduce((sum, id) => sum + counts[id][r], 0));
  let line = 0;
  for (const id of SYMBOL_IDS) {
    if (id === WILD) continue;
    const p = size.map((n, r) => (counts[id][r] + counts.wild[r]) / n);
    const [x3, x4, x5] = SYMBOLS[id].pays;
    line += p[0] * p[1] * p[2] * ((1 - p[3]) * x3 + p[3] * ((1 - p[4]) * x4 + p[4] * x5));
  }
  return line * LINES.length * 100;
}

/** The share of the reels' spins that win (0-1), exactly: every stop of reels 1-3 is tried. */
export function reelsHitRate(counts: ReelCounts): number {
  const strips = buildStrips(counts).slice(0, 3);
  const starts = new Set(LINES.map((l) => l[0] * 9 + l[1] * 3 + l[2]));
  /** joins[r1][rows on reel 2][rows on reel 3]: some line joins them (rows as a 3-bit mask). */
  const joins = [0, 1, 2].map((r1) =>
    Array.from({ length: 64 }, (_, m) => {
      for (let r2 = 0; r2 < ROWS; r2++)
        for (let r3 = 0; r3 < ROWS; r3++) if ((m >> (3 + r2)) & 1 && (m >> r3) & 1 && starts.has(r1 * 9 + r2 * 3 + r3)) return true;
      return false;
    })
  );
  const windows = (reel: number) => strips[reel].map((_, stop) => Array.from({ length: ROWS }, (_, k) => strips[reel][(stop + k) % strips[reel].length]));
  const masks = (reel: number) =>
    windows(reel).map((w) => Object.fromEntries(SYMBOL_IDS.map((id) => [id, w.reduce((m, s, row) => (s === id || s === WILD ? m | (1 << row) : m), 0)])) as Record<SymbolId, number>);
  const [first, second, third] = [windows(0), masks(1), masks(2)];
  let hits = 0;
  for (const a of first) for (const b of second) for (const c of third) if (a.some((id, r1) => joins[r1][(b[id] << 3) | c[id]])) hits++;
  return hits / (first.length * second.length * third.length);
}

/** The share of spins played on the reels (the others lose), so the game returns the target. */
export const playShare = (config: GoldenDragonRtpConfig): number => Math.min(1, config.targetRtpPercent / reelsRtpPercent(config.reelCounts));

/** The target can be up to this many points over what the reels return (the default reels return 92.0008%). */
export const RTP_SLACK = 0.01;
export const canReachTarget = (config: GoldenDragonRtpConfig): boolean => reelsRtpPercent(config.reelCounts) >= config.targetRtpPercent - RTP_SLACK;

/** What the game returns with this config. */
export const rtpPercentOf = (config: GoldenDragonRtpConfig): number => reelsRtpPercent(config.reelCounts) * playShare(config);

// --- A spin ------------------------------------------------------------------------------------------

/** Spins the five reels. `rand` gives numbers in [0, 1). */
export function spinGrid(strips: readonly SymbolId[][], rand: () => number): Grid {
  return strips.map((strip) => {
    const stop = Math.floor(rand() * strip.length);
    return Array.from({ length: ROWS }, (_, row) => strip[(stop + row) % strip.length]);
  });
}

export const toCents = (amount: number): number => Math.round(amount * 100) / 100;

/** What one line's symbols pay (reel 1 first), or null. */
export function scoreLine(symbols: readonly SymbolId[]): { symbol: SymbolId; count: number; pay: number } | null {
  const symbol = symbols.find((s) => s !== WILD);
  if (!symbol) return null;
  let count = 0;
  while (count < symbols.length && (symbols[count] === symbol || symbols[count] === WILD)) count++;
  return count >= 3 ? { symbol, count, pay: SYMBOLS[symbol].pays[count - 3] } : null;
}

/** Every winning line (biggest first) and the total, for a whole bet of `bet`. */
export function scoreGrid(grid: Grid, bet: number): { wins: LineWin[]; totalWin: number } {
  const wins: LineWin[] = [];
  LINES.forEach((rows, i) => {
    const hit = scoreLine(rows.map((row, reel) => grid[reel][row]));
    if (!hit) return;
    wins.push({ line: i + 1, ...hit, amount: toCents(hit.pay * bet), cells: rows.slice(0, hit.count).map((row, reel): Cell => [reel, row]) });
  });
  wins.sort((a, b) => b.amount - a.amount || a.line - b.line);
  return { wins, totalWin: toCents(wins.reduce((sum, w) => sum + w.amount, 0)) };
}

/** A losing grid that always works, whatever the reels. */
export const SAFE_LOSS: Grid = [
  ["jade", "pig", "Q"],
  ["tiger", "J", "K"],
  ["8", "dragon", "jade"],
  ["Q", "phoenix", "8"],
  ["K", "J", "pig"],
];
const LOSS_TRIES = 200;

/** A spin of the reels that pays nothing. */
export function losingGrid(strips: readonly SymbolId[][], rand: () => number): Grid {
  for (let i = 0; i < LOSS_TRIES; i++) {
    const grid = spinGrid(strips, rand);
    if (scoreGrid(grid, 1).wins.length === 0) return grid;
  }
  return SAFE_LOSS.map((column) => [...column]);
}

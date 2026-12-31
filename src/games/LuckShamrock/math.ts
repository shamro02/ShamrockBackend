/**
 * Luck Shamrock: the game's rules and odds. COPY in backEnd / frontEnd src/games/LuckShamrock/math.ts (the
 * admin RTP page and the game's pay screen use the frontEnd one; the server plays with the other): change
 * both together. No imports, no randomness of its own.
 *
 * - 5 reels x 3 rows, 25 fixed lines, 3 or more from the left. Pays are x the LINE BET (bet / 25); bets are
 *   steps of $0.25, so every win is whole cents.
 * - WILD RAINBOW: a Rainbow landing on reel 2, 3 or 4 turns that whole reel wild, each reel on its own.
 * - 3 / 4 / 5 Rainbows anywhere pay 2 / 10 / 50 x the bet and give 10 / 15 / 20 Free Games, played on reels
 *   that hold only five Special Symbols (picked when they start), the wild and the Rainbow.
 * - Pot of Gold: a spin with a wild in a win, or with 2 or more Rainbows, counts. Every third one also pays
 *   1 to 25 x the average bet of those three. The server keeps the count between spins.
 *
 * The odds are real reels: `reelCounts` says how many of each symbol sit on each reel, and every stop is
 * equally likely. The target RTP is met by playing a share of the paid spins on them and making the others
 * lose (`playShare`), so pays never change.
 */

export type SymbolId = "wild" | "scatter" | "leprechaun" | "clover" | "harp" | "horseshoe" | "beer" | "A" | "K" | "Q" | "J" | "10";
/** Every symbol that pays on lines. */
export type RegularSymbol = Exclude<SymbolId, "wild" | "scatter">;
/** grid[reel][row], row 0 is the top one. */
export type Grid = SymbolId[][];
export type Strips = readonly (readonly SymbolId[])[];
export interface Cell {
  reel: number;
  row: number;
}

export const REELS = 5;
export const ROWS = 3;

/** The order the reels are laid out in: it is part of the odds. */
const LAYOUT_ORDER: readonly SymbolId[] = ["wild", "scatter", "leprechaun", "clover", "beer", "horseshoe", "harp", "A", "K", "Q", "J", "10"];
/** Best paying first. */
export const REGULAR_SYMBOLS: readonly RegularSymbol[] = ["leprechaun", "clover", "harp", "horseshoe", "beer", "A", "K", "Q", "J", "10"];
export const SYMBOL_IDS: readonly SymbolId[] = ["wild", "scatter", ...REGULAR_SYMBOLS];
export const SYMBOL_NAMES: Record<SymbolId, string> = {
  wild: "Wild",
  scatter: "Rainbow",
  leprechaun: "Leprechaun",
  clover: "Golden Clover",
  harp: "Harp",
  horseshoe: "Horseshoe",
  beer: "Beer Mug",
  A: "Ace",
  K: "King",
  Q: "Queen",
  J: "Jack",
  "10": "Ten",
};

/** For 3 / 4 / 5 on a line, x the line bet. The wild has no pay of its own (wilds alone pay as Leprechauns). */
export const LINE_PAYS: Record<RegularSymbol, readonly [number, number, number]> = {
  leprechaun: [250, 2500, 25000],
  clover: [100, 1000, 10000],
  harp: [60, 600, 6000],
  horseshoe: [45, 450, 4500],
  beer: [30, 300, 3000],
  A: [8, 250, 2000],
  K: [8, 150, 1000],
  Q: [7, 75, 750],
  J: [8, 50, 500],
  "10": [5, 15, 250],
};

/** The row each line uses on the five reels. */
export const PAYLINES: readonly (readonly number[])[] = [
  [1, 1, 1, 1, 1], [0, 0, 0, 0, 0], [2, 2, 2, 2, 2], [0, 1, 2, 1, 0], [2, 1, 0, 1, 2],
  [1, 0, 0, 0, 1], [1, 2, 2, 2, 1], [0, 0, 1, 2, 2], [2, 2, 1, 0, 0], [1, 2, 1, 0, 1],
  [1, 0, 1, 2, 1], [0, 1, 1, 1, 0], [2, 1, 1, 1, 2], [0, 1, 0, 1, 0], [2, 1, 2, 1, 2],
  [1, 1, 0, 1, 1], [1, 1, 2, 1, 1], [0, 0, 2, 0, 0], [2, 2, 0, 2, 2], [0, 2, 2, 2, 0],
  [2, 0, 0, 0, 2], [1, 2, 0, 2, 1], [1, 0, 2, 0, 1], [0, 2, 0, 2, 0], [2, 0, 2, 0, 2],
];
export const LINES = PAYLINES.length;

/** The whole bet per spin: 25 lines at 1¢ to 20¢ a line. */
export const BET_LEVELS = [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 5];

/** 3 / 4 / 5 Rainbows anywhere, x the whole bet. */
export const SCATTER_PAYS: readonly [number, number, number] = [2, 10, 50];
export const FREE_GAMES_FROM = 3;
export const freeGames = (rainbows: number) => (rainbows < FREE_GAMES_FROM ? 0 : 10 + (Math.min(rainbows, REELS) - FREE_GAMES_FROM) * 5);
/** A round never grows past this many (it almost never gets near). */
export const MAX_FREE_GAMES = 100;

/** The reels (0-based) a Rainbow turns wild. */
export const RAINBOW_REELS: readonly number[] = [1, 2, 3];

export const SPECIAL_SYMBOLS = 5;
/** Chance of each symbol being picked as a Special Symbol. */
const SPECIAL_WEIGHTS: Record<RegularSymbol, number> = { leprechaun: 1, clover: 2, harp: 3, horseshoe: 3, beer: 4, A: 8, K: 8, Q: 8, J: 8, "10": 8 };
/** The Free Games' reels: `special` counts the five picked symbols, best paying first. */
const FREE_REEL_COUNTS: readonly { wild: number; scatter: number; special: readonly number[] }[] = [
  { wild: 0, scatter: 1, special: [4, 7, 10, 12, 13] },
  { wild: 2, scatter: 1, special: [20, 8, 14, 24, 26] },
  { wild: 2, scatter: 1, special: [12, 24, 8, 20, 28] },
  { wild: 2, scatter: 1, special: [4, 8, 20, 28, 32] },
  { wild: 1, scatter: 1, special: [1, 2, 7, 14, 22] },
];

/** Spins that fill the Pot of Gold. */
export const POT_SPINS = 3;
export const POT_PRIZES: readonly { mult: number; weight: number }[] = [
  { mult: 1, weight: 93.4 },
  { mult: 2, weight: 5 },
  { mult: 3, weight: 1 },
  { mult: 5, weight: 0.4 },
  { mult: 10, weight: 0.15 },
  { mult: 25, weight: 0.05 },
];

export type Rng = () => number;
export const cents = (n: number) => Math.round(n * 100) / 100;
/** What one line plays, for a whole bet. */
export const lineBet = (bet: number) => cents(bet / LINES);

// --- The admin's settings ----------------------------------------------------------------------------------

/** How many of each symbol sit on reels 1-5. */
export type ReelCounts = Record<SymbolId, number[]>;
export interface LuckShamrockRtpConfig {
  targetRtpPercent: number;
  reelCounts: ReelCounts;
}

/** Table 1: the delivered game's reels. */
export const BASE_REEL_COUNTS: ReelCounts = {
  wild: [0, 2, 2, 2, 1],
  scatter: [5, 1, 1, 1, 4],
  leprechaun: [1, 2, 2, 9, 4],
  clover: [1, 2, 9, 10, 5],
  harp: [2, 8, 3, 10, 4],
  horseshoe: [2, 9, 3, 12, 6],
  beer: [2, 12, 3, 13, 6],
  A: [3, 3, 27, 3, 10],
  K: [20, 3, 3, 8, 13],
  Q: [19, 3, 16, 7, 4],
  J: [18, 24, 12, 3, 3],
  "10": [6, 37, 29, 14, 3],
};

/** Table 2: reels that also return more than any target, but win on 66% of their spins instead of 38%
 * (smaller wins). */
export const MORE_WINS_REEL_COUNTS: ReelCounts = {
  wild: [0, 2, 2, 2, 1],
  scatter: [5, 1, 1, 1, 4],
  leprechaun: [1, 3, 2, 5, 3],
  clover: [2, 2, 4, 6, 7],
  harp: [1, 4, 5, 11, 5],
  horseshoe: [1, 5, 2, 19, 6],
  beer: [2, 13, 3, 18, 4],
  A: [2, 2, 25, 9, 5],
  K: [22, 4, 2, 7, 17],
  Q: [8, 11, 17, 5, 5],
  J: [16, 24, 13, 2, 4],
  "10": [19, 36, 33, 6, 2],
};

export const MAX_SYMBOL_COUNT = 60;
export const cloneCounts = (counts: ReelCounts): ReelCounts => Object.fromEntries(SYMBOL_IDS.map((id) => [id, [...counts[id]]])) as ReelCounts;

/** What's wrong with the reels, or null. */
export function reelCountsProblem(value: unknown): string | null {
  if (!value || typeof value !== "object") return "The reels are missing";
  const counts = value as Record<string, unknown>;
  for (const id of SYMBOL_IDS) {
    const row = counts[id];
    if (!Array.isArray(row) || row.length !== REELS) return `${SYMBOL_NAMES[id]} needs a number for each of the 5 reels`;
    if (!row.every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_SYMBOL_COUNT)) return `${SYMBOL_NAMES[id]}: use whole numbers from 0 to ${MAX_SYMBOL_COUNT}`;
  }
  const ok = counts as ReelCounts;
  for (let reel = 0; reel < REELS; reel++) {
    // fewer than this and a losing spin may not exist
    if (REGULAR_SYMBOLS.filter((id) => ok[id][reel] > 0).length < 4) return `Reel ${reel + 1} needs at least 4 different symbols besides the Wild and the Rainbow`;
  }
  if (ok.wild[0] > 0) return "The Wild can't sit on reel 1";
  const crowded = buildStrips(ok).findIndex((strip) => strip.some((id, i) => id === "scatter" && [1, 2].some((k) => strip[(i + k) % strip.length] === "scatter")));
  // two on one reel at once would count twice
  if (crowded >= 0) return `Reel ${crowded + 1} has too many Rainbows for its length: two could show at once`;
  return null;
}

export function isValidConfig(value: unknown): value is LuckShamrockRtpConfig {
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
function buildStrip(reel: number, counts: Partial<Record<SymbolId, number>>): SymbolId[] {
  const rng = seeded(7001 + reel * 97);
  const placed: { id: SymbolId; at: number }[] = [];
  for (const id of LAYOUT_ORDER) {
    const n = counts[id] ?? 0;
    const offset = rng();
    for (let i = 0; i < n; i++) placed.push({ id, at: (i + offset + rng() * 0.35) / n });
  }
  placed.sort((a, b) => a.at - b.at);
  const strip = placed.map((p) => p.id);
  // the same symbol twice in a row (the end and the start included): swapped apart where that works
  const n = strip.length;
  for (let i = 0; i < n; i++) {
    if (strip[i] !== strip[(i + 1) % n]) continue;
    for (let k = 2; k < n - 1; k++) {
      const a = (i + 1) % n;
      const b = (i + k) % n;
      if (strip[b] !== strip[i] && strip[b] !== strip[(a + 1) % n] && strip[(b + n - 1) % n] !== strip[a] && strip[(b + 1) % n] !== strip[a]) {
        [strip[a], strip[b]] = [strip[b], strip[a]];
        break;
      }
    }
  }
  return strip;
}

export const buildStrips = (counts: ReelCounts): Strips =>
  Array.from({ length: REELS }, (_, reel) => buildStrip(reel, Object.fromEntries(SYMBOL_IDS.map((id) => [id, counts[id][reel]]))));

/** The Free Games' reels: nothing but the five Special Symbols, the wild and the Rainbow. */
export const freeStrips = (specials: readonly RegularSymbol[]): Strips =>
  FREE_REEL_COUNTS.map(({ wild, scatter, special }, reel) => buildStrip(reel, { wild, scatter, ...Object.fromEntries(specials.map((id, i) => [id, special[i]])) }));

function weightedPick<T extends { weight: number }>(rng: Rng, items: readonly T[]): T {
  let r = rng() * items.reduce((sum, i) => sum + i.weight, 0);
  for (const item of items) {
    r -= item.weight;
    if (r < 0) return item;
  }
  return items[items.length - 1];
}

/** Picks the five Special Symbols of a round, best paying first. */
export function pickSpecials(rng: Rng): RegularSymbol[] {
  const pool = REGULAR_SYMBOLS.map((id) => ({ id, weight: SPECIAL_WEIGHTS[id] }));
  while (pool.length > REGULAR_SYMBOLS.length - SPECIAL_SYMBOLS) pool.splice(pool.indexOf(weightedPick(rng, pool)), 1);
  return REGULAR_SYMBOLS.filter((id) => !pool.some((p) => p.id === id));
}

const windowAt = (strip: readonly SymbolId[], stop: number) => Array.from({ length: ROWS }, (_, row) => strip[(stop + row) % strip.length]);
export const drawGrid = (strips: Strips, rng: Rng): Grid => strips.map((strip) => windowAt(strip, Math.floor(rng() * strip.length)));

/** The reels a Rainbow turns wild. */
export const rainbowReels = (landed: Grid): number[] => RAINBOW_REELS.filter((reel) => landed[reel].includes("scatter"));
/** The board that is paid: the landed one with those reels wild. */
export const expandWilds = (landed: Grid, reels: readonly number[]): Grid =>
  landed.map((column, reel) => (reels.includes(reel) ? column.map((): SymbolId => "wild") : [...column]));

// --- A spin ------------------------------------------------------------------------------------------------

export interface LineWin {
  /** 0-based line. */
  line: number;
  symbol: RegularSymbol;
  count: number;
  /** Money. */
  amount: number;
  cells: Cell[];
}
export interface ScatterWin {
  count: number;
  amount: number;
  cells: Cell[];
}
export interface PlayedSpin {
  /** What the reels stop on, before a Rainbow turns any wild. */
  landed: Grid;
  /** The reels turned wild. */
  expanded: number[];
  lines: LineWin[];
  /** 3 or more Rainbows. */
  scatter: ScatterWin | null;
  /** The Pot of Gold's prize, when this spin filled it. */
  pot: number;
  /** Lines, Rainbows and pot. */
  win: number;
}

const BEST = REGULAR_SYMBOLS[0];

/** What one line's five symbols pay (reel 1 first), x the line bet, or null. */
export function scoreLine(symbols: readonly SymbolId[]): { symbol: RegularSymbol; count: number; pay: number } | null {
  let wilds = 0;
  while (wilds < REELS && symbols[wilds] === "wild") wilds++;
  const asWild = wilds >= 3 ? { symbol: BEST, count: wilds, pay: LINE_PAYS[BEST][wilds - 3] } : null;
  if (wilds === REELS) return asWild;
  const symbol = symbols[wilds];
  if (symbol === "scatter" || symbol === "wild") return asWild;
  let count = wilds;
  while (count < REELS && (symbols[count] === symbol || symbols[count] === "wild")) count++;
  if (count < 3) return asWild;
  const pay = LINE_PAYS[symbol][count - 3];
  // wilds in a row can be worth more than the longer run they start
  return asWild && asWild.pay > pay ? asWild : { symbol, count, pay };
}

/** Everything a landed board pays for a whole bet of `bet`, but the Pot of Gold. */
export function playGrid(landed: Grid, bet: number): PlayedSpin {
  const expanded = rainbowReels(landed);
  const grid = expandWilds(landed, expanded);
  const line = lineBet(bet);
  const lines: LineWin[] = [];
  PAYLINES.forEach((rows, i) => {
    const hit = scoreLine(rows.map((row, reel) => grid[reel][row]));
    if (hit) lines.push({ line: i, symbol: hit.symbol, count: hit.count, amount: cents(hit.pay * line), cells: rows.slice(0, hit.count).map((row, reel) => ({ reel, row })) });
  });
  // counted as they landed: one that turned its reel wild still counts
  const cells = landed.flatMap((column, reel) => column.flatMap((id, row) => (id === "scatter" ? [{ reel, row }] : [])));
  const scatter = cells.length >= FREE_GAMES_FROM ? { count: cells.length, cells, amount: cents(SCATTER_PAYS[Math.min(cells.length, REELS) - 3] * bet) } : null;
  return { landed, expanded, lines, scatter, pot: 0, win: cents(lines.reduce((sum, l) => sum + l.amount, 0) + (scatter?.amount ?? 0)) };
}

/** The spin counts towards the Pot of Gold: a wild took part in a win, or 2 or more Rainbows landed. */
export function countsForPot(spin: PlayedSpin): boolean {
  if (spin.landed.reduce((n, column) => n + column.filter((id) => id === "scatter").length, 0) >= 2) return true;
  return spin.lines.some((l) => l.cells.some((c) => spin.expanded.includes(c.reel) || spin.landed[c.reel][c.row] === "wild"));
}

/** The Pot of Gold between spins: how many counted so far, and their bets added up in cents. */
export interface Pot {
  spins: number;
  betCents: number;
}
export const EMPTY_POT: Pot = { spins: 0, betCents: 0 };

/** Counts a played spin towards the pot; the one that fills it also pays the pot. Changes neither argument. */
export function withPot(spin: PlayedSpin, bet: number, pot: Pot, rng: Rng): { spin: PlayedSpin; pot: Pot } {
  if (!countsForPot(spin)) return { spin, pot };
  const next = { spins: pot.spins + 1, betCents: pot.betCents + Math.round(bet * 100) };
  if (next.spins < POT_SPINS) return { spin, pot: next };
  const prize = Math.round((weightedPick(rng, POT_PRIZES).mult * next.betCents) / POT_SPINS) / 100;
  return { spin: { ...spin, pot: prize, win: cents(spin.win + prize) }, pot: EMPTY_POT };
}

/** A losing board that always works, whatever the reels. */
export const SAFE_LOSS: Grid = [
  ["A", "harp", "J"],
  ["K", "beer", "10"],
  ["Q", "horseshoe", "A"],
  ["J", "A", "Q"],
  ["10", "K", "beer"],
];
const LOSS_TRIES = 200;

/** A spin of the reels that pays nothing and doesn't count towards the pot. */
export function losingSpin(strips: Strips, rng: Rng, bet: number): PlayedSpin {
  for (let i = 0; i < LOSS_TRIES; i++) {
    const spin = playGrid(drawGrid(strips, rng), bet);
    if (spin.win === 0 && !countsForPot(spin)) return spin;
  }
  return playGrid(SAFE_LOSS.map((column) => [...column]), bet);
}

export interface Round {
  spin: PlayedSpin;
  /** The Free Games it started, with their Special Symbols (empty: none). */
  specials: RegularSymbol[];
  free: PlayedSpin[];
  pot: Pot;
}

/** A paid spin on the reels with all the Free Games it starts. */
export function playRound(strips: Strips, bet: number, pot: Pot, rng: Rng): Round {
  const paid = withPot(playGrid(drawGrid(strips, rng), bet), bet, pot, rng);
  const round: Round = { spin: paid.spin, specials: [], free: [], pot: paid.pot };
  let left = freeGames(paid.spin.scatter?.count ?? 0);
  if (!left) return round;
  round.specials = pickSpecials(rng);
  const reels = freeStrips(round.specials);
  while (left > 0) {
    const free = withPot(playGrid(drawGrid(reels, rng), bet), bet, round.pot, rng);
    round.free.push(free.spin);
    round.pot = free.pot;
    left = Math.min(left - 1 + freeGames(free.spin.scatter?.count ?? 0), MAX_FREE_GAMES - round.free.length);
  }
  return round;
}

// --- What the reels return ---------------------------------------------------------------------------------

/** What one reel shows in each row: rows[row][symbol] = chance. */
type RowOdds = Record<SymbolId, number>[];

const ALL_WILD: RowOdds = Array.from({ length: ROWS }, () => ({ ...(Object.fromEntries(SYMBOL_IDS.map((id) => [id, 0])) as Record<SymbolId, number>), wild: 1 }));

/** Each row's odds over the reel's stops (`clear`: only those showing no Rainbow). */
function rowOdds(strip: readonly SymbolId[], clear: boolean): RowOdds {
  const windows = strip.map((_, stop) => windowAt(strip, stop)).filter((w) => !clear || !w.includes("scatter"));
  return Array.from({ length: ROWS }, (_, row) => {
    const odds = Object.fromEntries(SYMBOL_IDS.map((id) => [id, 0])) as Record<SymbolId, number>;
    for (const w of windows) odds[w[row]] += 1 / windows.length;
    return odds;
  });
}

/** What the 25 lines pay on average, x the whole bet. Exact. */
function linesReturn(reels: readonly RowOdds[]): number {
  let sum = 0;
  for (const rows of PAYLINES) {
    const p = rows.map((row, reel) => reels[reel][row]);
    let start = 1;
    // `wilds` wilds first, then a symbol, then more of it (or wilds) up to `count` in a row
    for (let wilds = 0; wilds <= REELS && start > 0; wilds++) {
      const asWild = wilds >= 3 ? LINE_PAYS[BEST][wilds - 3] : 0;
      if (wilds === REELS) {
        sum += start * asWild;
        break;
      }
      sum += start * p[wilds].scatter * asWild;
      for (const id of REGULAR_SYMBOLS) {
        let run = start * p[wilds][id];
        for (let count = wilds + 1; count <= REELS && run > 0; count++) {
          const more = count < REELS ? p[count][id] + p[count].wild : 0;
          sum += run * (1 - more) * Math.max(asWild, count >= 3 ? LINE_PAYS[id][count - 3] : 0);
          run *= more;
        }
      }
      start *= p[wilds].wild;
    }
  }
  return sum / LINES;
}

export interface ReelsReturn {
  /** x the bet: line wins without / with a reel turned wild, and what the Rainbows pay themselves. */
  lines: number;
  rainbow: number;
  scatter: number;
  /** Chance that at least one reel turns wild. */
  rainbowRate: number;
  /** Chance that Free Games start, and how many a spin gives on average. */
  freeRate: number;
  freeGames: number;
}

/** What a set of reels returns by itself, exactly. */
export function reelsReturn(strips: Strips): ReelsReturn {
  const shows = strips.map((strip) => strip.filter((_, stop) => windowAt(strip, stop).includes("scatter")).length / strip.length);
  const any = strips.map((strip) => rowOdds(strip, false));
  const clear = strips.map((strip) => rowOdds(strip, true));
  let lines = 0;
  let rainbow = 0;
  let none = 1;
  for (let mask = 0; mask < 1 << RAINBOW_REELS.length; mask++) {
    const on = RAINBOW_REELS.filter((_, i) => (mask >> i) & 1);
    const chance = RAINBOW_REELS.reduce((c, reel) => c * (on.includes(reel) ? shows[reel] : 1 - shows[reel]), 1);
    if (!chance) continue;
    const pays = chance * linesReturn(strips.map((_, reel) => (on.includes(reel) ? ALL_WILD : RAINBOW_REELS.includes(reel) ? clear[reel] : any[reel])));
    if (mask === 0) {
      lines = pays;
      none = chance;
    } else rainbow += pays;
  }
  let count = [1];
  for (const p of shows) count = Array.from({ length: count.length + 1 }, (_, n) => (count[n] ?? 0) * (1 - p) + (count[n - 1] ?? 0) * p);
  const from3 = count.slice(FREE_GAMES_FROM);
  return {
    lines,
    rainbow,
    scatter: from3.reduce((sum, p, i) => sum + p * SCATTER_PAYS[i], 0),
    rainbowRate: 1 - none,
    freeRate: from3.reduce((sum, p) => sum + p, 0),
    freeGames: from3.reduce((sum, p, i) => sum + p * freeGames(FREE_GAMES_FROM + i), 0),
  };
}

/** What each Free Game a paid spin gives returns, x the bet: more games won in the round and the Pot of Gold
 * included. The Free Games' own reels are fixed, so this is too (worked out once, over all 252 sets of
 * Special Symbols). */
export const FREE_GAME_X = 6.171;
/** What a spin that counts towards the Pot of Gold is worth on average, x the bet. */
export const POT_SPIN_X = POT_PRIZES.reduce((sum, p) => sum + p.mult * p.weight, 0) / POT_PRIZES.reduce((sum, p) => sum + p.weight, 0) / POT_SPINS;

const MEASURE_SPINS = 300_000;

export interface Measured extends ReelsReturn {
  /** Share of the spins that pay something on lines or Rainbows. */
  hitRate: number;
  /** Share of the spins that count towards the Pot of Gold. */
  potRate: number;
}

/** A fixed series of spins, for the two rates that can't be added up line by line. Plain numbers instead of
 * the objects above, as it has to be quick. */
function simulate(strips: Strips): { hitRate: number; potRate: number } {
  const rng = seeded(20261231);
  const reels = strips.map((strip) => strip.map((id) => SYMBOL_IDS.indexOf(id))); // wild 0, Rainbow 1
  const grid = new Uint8Array(REELS * ROWS);
  let hits = 0;
  let counted = 0;
  for (let n = 0; n < MEASURE_SPINS; n++) {
    let rainbows = 0;
    for (let reel = 0; reel < REELS; reel++) {
      const strip = reels[reel];
      const stop = (rng() * strip.length) | 0;
      let shows = false;
      for (let row = 0; row < ROWS; row++) {
        const id = strip[(stop + row) % strip.length];
        grid[reel * ROWS + row] = id;
        if (id === 1) shows = true;
      }
      if (!shows) continue;
      rainbows++;
      if (RAINBOW_REELS.includes(reel)) grid.fill(0, reel * ROWS, (reel + 1) * ROWS);
    }
    let won = rainbows >= FREE_GAMES_FROM;
    let counts = rainbows >= 2;
    for (const rows of PAYLINES) {
      let symbol = 0;
      let wild = false;
      let count = 0;
      for (; count < REELS; count++) {
        const id = grid[count * ROWS + rows[count]];
        if (id === 0) wild = true;
        else if (id === 1 || (symbol && id !== symbol)) break;
        else symbol = id;
      }
      if (count < 3) continue;
      won = true;
      if (wild) counts = true;
      if (counts) break;
    }
    if (won) hits++;
    if (counts) counted++;
  }
  return { hitRate: hits / MEASURE_SPINS, potRate: counted / MEASURE_SPINS };
}

const measured = new Map<string, Measured>();
export function measure(counts: ReelCounts): Measured {
  const key = SYMBOL_IDS.map((id) => counts[id].join()).join("|");
  let m = measured.get(key);
  if (!m) {
    const strips = buildStrips(counts);
    m = { ...reelsReturn(strips), ...simulate(strips) };
    if (measured.size > 200) measured.clear();
    measured.set(key, m);
  }
  return m;
}

export interface RtpParts {
  lines: number;
  rainbow: number;
  scatter: number;
  freeGames: number;
  pot: number;
  total: number;
}
/** What the game returns (%) with `share` of the paid spins played on the reels and the rest losing. */
export function rtpParts(counts: ReelCounts, share: number): RtpParts {
  const m = measure(counts);
  const k = 100 * share;
  const parts = { lines: k * m.lines, rainbow: k * m.rainbow, scatter: k * m.scatter, freeGames: k * m.freeGames * FREE_GAME_X, pot: k * m.potRate * POT_SPIN_X };
  return { ...parts, total: parts.lines + parts.rainbow + parts.scatter + parts.freeGames + parts.pot };
}

/** What the reels return by themselves, %. */
export const reelsRtpPercent = (counts: ReelCounts) => rtpParts(counts, 1).total;
/** The share of the paid spins played on the reels: the others are made to lose, to land on the target. */
export const playShare = (c: LuckShamrockRtpConfig) => Math.min(1, c.targetRtpPercent / reelsRtpPercent(c.reelCounts));
export const canReachTarget = (c: LuckShamrockRtpConfig) => reelsRtpPercent(c.reelCounts) >= c.targetRtpPercent - 0.005;

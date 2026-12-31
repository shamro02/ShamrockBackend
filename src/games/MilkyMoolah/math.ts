/**
 * Milky Moolah: the game's rules and odds. COPY in backEnd / frontEnd src/games/MilkyMoolah/math.ts
 * (the admin RTP page and the game's pay screen use the frontEnd one; the server plays with the other):
 * change both together. No imports, no randomness of its own.
 *
 * - 5 reels x 3 rows, 15 fixed lines, 3 or more from the left. Pays are x the LINE PLAY (bet / 15), so
 *   on whole-cent line plays every win is whole cents.
 * - Combos: winning symbols go, the ones above fall and new ones drop in, until nothing wins.
 * - FREE % meter: every winning line of a paid spin fills it by 14%. Full: 4 Free Spins. A paid spin
 *   without a win empties it. Each bet has its own meter (a losing spin empties them all).
 * - Treasure Run: 3 tractors on the reels once a paid spin has settled. Three times the player picks one of
 *   3 lanes of fruit; every prize on the lane is theirs, then the pile behind the barrier.
 *
 * The odds are the symbols' weights, the same on every reel. What they return is measured with a fixed
 * series of spins (`measure`: same weights, same numbers, on the server and the admin page). The target RTP
 * is met by making a share of the paid spins lose (`playShare`), so pays never change.
 */

export type PaySymbol = "wild" | "cow" | "pig" | "turkey" | "grapes" | "pepper" | "watermelon" | "strawberry";
/** `bonus` is the tractor: it pays nothing on lines. */
export type SymbolId = PaySymbol | "bonus";
/** grid[col][row], row 0 is the top one. */
export type Grid = SymbolId[][];
export interface Cell {
  col: number;
  row: number;
}
export interface LineWin {
  /** 0-based line. */
  line: number;
  symbol: PaySymbol;
  count: number;
  amount: number;
  cells: Cell[];
}
export interface Cascade {
  /** 1-based combo number. */
  combo: number;
  wins: LineWin[];
  /** The winning cells, each once. */
  cells: Cell[];
  amount: number;
  /** Per column: how the symbols left fall, and the new ones (top to bottom). */
  drops: { moves: { from: number; to: number }[]; spawned: SymbolId[] }[];
  next: Grid;
}
export interface SpinResult {
  grid: Grid;
  cascades: Cascade[];
  total: number;
  /** The tractors, when enough are left on the settled reels to start Treasure Run; else empty. */
  bonusCells: Cell[];
}

export const COLS = 5;
export const ROWS = 3;

export const SYMBOL_IDS: SymbolId[] = ["wild", "cow", "pig", "turkey", "grapes", "strawberry", "pepper", "watermelon", "bonus"];
export const SYMBOL_NAMES: Record<SymbolId, string> = {
  wild: "Scarecrow (Wild)",
  cow: "Cow",
  pig: "Pig",
  turkey: "Turkey",
  grapes: "Grapes",
  strawberry: "Strawberry",
  pepper: "Pepper",
  watermelon: "Watermelon",
  bonus: "Tractor (Bonus)",
};

/** For 3 / 4 / 5 on a line, x the line play. */
export const PAYTABLE: Record<PaySymbol, readonly [number, number, number]> = {
  wild: [50, 200, 1000],
  cow: [15, 100, 500],
  pig: [14, 80, 300],
  turkey: [12, 50, 200],
  grapes: [10, 30, 100],
  strawberry: [8, 25, 80],
  pepper: [5, 10, 80],
  watermelon: [3, 8, 50],
};

/** The row each line uses on the five reels. */
export const PAYLINES: readonly (readonly number[])[] = [
  [1, 1, 1, 1, 1], [0, 0, 0, 0, 0], [2, 2, 2, 2, 2],
  [0, 1, 2, 1, 0], [2, 1, 0, 1, 2],
  [0, 0, 1, 0, 0], [2, 2, 1, 2, 2],
  [1, 0, 0, 0, 1], [1, 2, 2, 2, 1],
  [1, 0, 1, 0, 1], [1, 2, 1, 2, 1],
  [0, 1, 0, 1, 0], [2, 1, 2, 1, 2],
  [0, 1, 1, 1, 0], [2, 1, 1, 1, 2],
];
export const LINES = PAYLINES.length;

/** The whole bet per spin: 15 lines at 1¢ to 60¢ a line. */
export const BET_LEVELS = [0.15, 0.3, 0.45, 0.6, 0.75, 1.5, 2.25, 3, 4.5, 6, 7.5, 9];

export const METER_PER_LINE = 14;
export const METER_FULL = 100;
export const FREE_SPINS = 4;

export const BONUS_TRIGGER = 3;
export const BONUS_STAGES = 3;
export const BONUS_LANES = 3;
export const BONUS_SLOTS = 16;
export type BonusFruit = "strawberry" | "pepper" | "grapes" | "watermelon";
export const BONUS_FRUITS: BonusFruit[] = ["strawberry", "pepper", "grapes", "watermelon"];
/** x the line play. */
export const BONUS_FRUIT: Record<BonusFruit, number> = { strawberry: 1, pepper: 2, grapes: 5, watermelon: 10 };
/** Chance of each fruit on a lane slot (else it's empty). */
export const BONUS_CHANCE: Record<BonusFruit, number> = { strawberry: 0.42, pepper: 0.13, grapes: 0.15, watermelon: 0.055 };
/** The pile behind the barrier: one of these, x the line play. */
export const BONUS_PILE: readonly number[] = [10, 15, 20, 25, 35];

export type Rng = () => number;
export const cents = (n: number) => Math.round(n * 100) / 100;
/** What one line plays, for a whole bet. */
export const linePlay = (bet: number) => cents(bet / LINES);

// --- The odds ------------------------------------------------------------------------------------------

export type Weights = Record<SymbolId, number>;
export interface MilkyMoolahRtpConfig {
  targetRtpPercent: number;
  weights: Weights;
}
export const MAX_WEIGHT = 200;

/** The delivered game's own odds. */
export const BASE_WEIGHTS: Weights = { wild: 5, cow: 8, pig: 10, turkey: 12, grapes: 14, strawberry: 15, pepper: 17, watermelon: 19, bonus: 3 };
/** Table 2, "more wins": more of the low symbols, so more spins win and the meter fills more often, with
 * smaller wins. */
export const MORE_WINS_WEIGHTS: Weights = { wild: 2, cow: 6, pig: 7, turkey: 8, grapes: 11, strawberry: 16, pepper: 27, watermelon: 31, bonus: 3 };

/** Why these weights can't be played (null: they can). */
export function weightsProblem(value: unknown): string | null {
  if (!value || typeof value !== "object") return "The symbol weights are missing";
  const w = value as Record<string, unknown>;
  for (const id of SYMBOL_IDS) {
    const n = w[id];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_WEIGHT) return `${SYMBOL_NAMES[id]} must be a whole number from 0 to ${MAX_WEIGHT}`;
  }
  const weights = value as Weights;
  const total = SYMBOL_IDS.reduce((s, id) => s + weights[id], 0);
  if (total < 10) return "The weights must add up to at least 10";
  // combos end, and a losing board exists, only while no symbol rules the reels
  const biggest = Math.max(...SYMBOL_IDS.map((id) => weights[id]));
  if ((biggest + weights.wild) / total > 0.45) return "One symbol together with the wild can't be more than 45% of the reels";
  if (weights.bonus / total > 0.06) return "The tractor can't be more than 6% of the reels";
  return null;
}

export function isValidConfig(value: unknown): value is MilkyMoolahRtpConfig {
  const c = value as MilkyMoolahRtpConfig | null;
  return !!c && typeof c === "object" && Number.isFinite(c.targetRtpPercent) && weightsProblem(c.weights) === null;
}

// --- Spins ----------------------------------------------------------------------------------------------

export type Picker = (rng: Rng) => SymbolId;

/** Draws symbols by weight. Tractors stay off the reels in Free Spins (`withBonus` false). */
export function picker(weights: Weights, withBonus: boolean): Picker {
  const ids = SYMBOL_IDS.filter((id) => weights[id] > 0 && (withBonus || id !== "bonus"));
  const total = ids.reduce((s, id) => s + weights[id], 0);
  return (rng) => {
    let r = rng() * total;
    for (const id of ids) if ((r -= weights[id]) < 0) return id;
    return ids[ids.length - 1];
  };
}

export const randomGrid = (pick: Picker, rng: Rng): Grid => Array.from({ length: COLS }, () => Array.from({ length: ROWS }, () => pick(rng)));

/** The best win on each line, from the left: the wild stands in for every symbol but the tractor. */
export function evaluate(grid: Grid, line: number): LineWin[] {
  const wins: LineWin[] = [];
  PAYLINES.forEach((rows, index) => {
    let wilds = 0;
    while (wilds < COLS && grid[wilds][rows[wilds]] === "wild") wilds++;
    const symbol = wilds < COLS ? grid[wilds][rows[wilds]] : "wild";
    let count = wilds;
    for (; count < COLS; count++) {
      const id = grid[count][rows[count]];
      if (id !== symbol && id !== "wild") break;
    }
    const asWild = wilds >= 3 ? PAYTABLE.wild[wilds - 3] : 0;
    const asSymbol = symbol === "bonus" || count < 3 ? 0 : PAYTABLE[symbol][count - 3];
    if (!asWild && !asSymbol) return;
    const useWild = asWild > asSymbol;
    const length = useWild ? wilds : count;
    wins.push({
      line: index,
      symbol: useWild ? "wild" : (symbol as PaySymbol),
      count: length,
      amount: cents((useWild ? asWild : asSymbol) * line),
      cells: rows.slice(0, length).map((row, col) => ({ col, row })),
    });
  });
  return wins;
}

function uniqueCells(wins: LineWin[]): Cell[] {
  const seen = new Map<number, Cell>();
  for (const w of wins) for (const c of w.cells) seen.set(c.col * ROWS + c.row, c);
  return [...seen.values()];
}

function tumble(grid: Grid, cells: Cell[], pick: Picker, rng: Rng): Pick<Cascade, "drops" | "next"> {
  const next: Grid = [];
  const drops = grid.map((column, col) => {
    const gone = new Set(cells.filter((c) => c.col === col).map((c) => c.row));
    const kept = column.map((_, row) => row).filter((row) => !gone.has(row));
    const spawned = Array.from({ length: gone.size }, () => pick(rng));
    next.push([...spawned, ...kept.map((row) => column[row])]);
    return { moves: kept.map((from, i) => ({ from, to: gone.size + i })), spawned };
  });
  return { drops, next };
}

/** A whole spin with its combos. `line`: the line play. */
export function playSpin(pick: Picker, line: number, rng: Rng, start?: Grid): SpinResult {
  const grid = start ?? randomGrid(pick, rng);
  const cascades: Cascade[] = [];
  let current = grid;
  let total = 0;
  for (;;) {
    const wins = evaluate(current, line);
    if (!wins.length) break;
    const cells = uniqueCells(wins);
    const amount = cents(wins.reduce((s, w) => s + w.amount, 0));
    total = cents(total + amount);
    const fallen = tumble(current, cells, pick, rng);
    cascades.push({ combo: cascades.length + 1, wins, cells, amount, ...fallen });
    current = fallen.next;
  }
  const tractors: Cell[] = [];
  current.forEach((column, col) => column.forEach((id, row) => id === "bonus" && tractors.push({ col, row })));
  return { grid, cascades, total, bonusCells: tractors.length >= BONUS_TRIGGER ? tractors : [] };
}

/** A losing board that always works, whatever the weights. */
export const SAFE_LOSS: Grid = [
  ["cow", "pepper", "grapes"],
  ["turkey", "watermelon", "strawberry"],
  ["pig", "grapes", "pepper"],
  ["strawberry", "cow", "turkey"],
  ["watermelon", "pig", "grapes"],
];

/** A spin that pays nothing and starts nothing. */
export function losingSpin(pick: Picker, rng: Rng): SpinResult {
  let grid = SAFE_LOSS.map((c) => [...c]);
  for (let i = 0; i < 200; i++) {
    const g = randomGrid(pick, rng);
    if (g.flat().filter((s) => s === "bonus").length < BONUS_TRIGGER && evaluate(g, 1).length === 0) {
      grid = g;
      break;
    }
  }
  return { grid, cascades: [], total: 0, bonusCells: [] };
}

export const winLines = (spin: SpinResult) => spin.cascades.reduce((n, c) => n + c.wins.length, 0);
/** The meter after a paid spin with this many winning lines. */
export const nextMeter = (percent: number, lines: number) => (lines > 0 ? Math.min(percent + METER_PER_LINE * lines, METER_FULL) : 0);

// --- Treasure Run -----------------------------------------------------------------------------------------

export type Lane = (BonusFruit | null)[];
export interface Bonus {
  /** stages[stage][lane]: decided before the player picks, so every lane on screen is real. */
  stages: Lane[][];
  /** Money. */
  pile: number;
  linePlay: number;
}

export function createBonus(line: number, rng: Rng): Bonus {
  const slot = (): BonusFruit | null => {
    let r = rng();
    for (const f of BONUS_FRUITS) if ((r -= BONUS_CHANCE[f]) < 0) return f;
    return null;
  };
  const lane = () => Array.from({ length: BONUS_SLOTS }, slot);
  return {
    stages: Array.from({ length: BONUS_STAGES }, () => Array.from({ length: BONUS_LANES }, lane)),
    pile: cents(BONUS_PILE[Math.min(Math.floor(rng() * BONUS_PILE.length), BONUS_PILE.length - 1)] * line),
    linePlay: line,
  };
}

export const fruitPrize = (fruit: BonusFruit, line: number) => cents(BONUS_FRUIT[fruit] * line);
export const lanePrize = (lane: Lane, line: number) => cents(lane.reduce((s, f) => s + (f ? fruitPrize(f, line) : 0), 0));
export const bonusTotal = (b: Bonus, picks: readonly number[]) =>
  cents(b.pile + picks.reduce((s, lane, stage) => s + lanePrize(b.stages[stage][lane], b.linePlay), 0));

/** Every way to pick the lanes, in the order the server numbers them. */
export const BONUS_PICKS: number[][] = Array.from({ length: BONUS_LANES ** BONUS_STAGES }, (_, i) =>
  Array.from({ length: BONUS_STAGES }, (_s, stage) => Math.floor(i / BONUS_LANES ** (BONUS_STAGES - 1 - stage)) % BONUS_LANES)
);
export const pickIndex = (picks: readonly number[]) => picks.reduce((i, lane) => i * BONUS_LANES + lane, 0);

// --- What the odds return -----------------------------------------------------------------------------------

export interface Measured {
  /** What the lines and combos of a paid spin return, x the bet. */
  lines: number;
  /** The same for a free spin (no tractors on the reels). */
  freeSpin: number;
  hitRate: number;
  /** Chance that a paid spin starts Treasure Run. */
  bonusRate: number;
  /** Chance of each number of winning lines in a paid spin ([0] = none; the last one: that many or more). */
  lineCounts: number[];
}

/** Lines that fill the meter from empty. */
const LINES_TO_FULL = Math.ceil(METER_FULL / METER_PER_LINE);
const MEASURE_SPINS = 400_000;

/** The same numbers every time, everywhere. */
function seeded(seed: number): Rng {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** What one line pays on average on a fresh board, x the line play. Exact. */
function freshLinePay(weights: Weights, withBonus: boolean): number {
  const ids = SYMBOL_IDS.filter((id) => withBonus || id !== "bonus");
  const total = ids.reduce((s, id) => s + weights[id], 0);
  const p = (id: SymbolId) => weights[id] / total;
  const w = p("wild");
  let sum = w ** COLS * PAYTABLE.wild[2];
  for (const id of ids) {
    if (id === "wild") continue;
    // `wilds` wilds first, then the symbol, then more of it (or wilds) up to `count` in a row
    for (let wilds = 0; wilds < COLS; wilds++) {
      const asWild = wilds >= 3 ? PAYTABLE.wild[wilds - 3] : 0;
      for (let count = wilds + 1; count <= COLS; count++) {
        const chance = w ** wilds * p(id) * (p(id) + w) ** (count - wilds - 1) * (count < COLS ? 1 - p(id) - w : 1);
        const asSymbol = id === "bonus" || count < 3 ? 0 : PAYTABLE[id as PaySymbol][count - 3];
        sum += chance * Math.max(asWild, asSymbol);
      }
    }
  }
  return sum;
}

/** A fixed series of spins: the first boards' pays are known exactly, so only the combos after them are
 * estimated. Plain numbers instead of the objects above, as it has to be quick. */
function simulate(weights: Weights, withBonus: boolean): { lines: number; hitRate: number; bonusRate: number; lineCounts: number[] } {
  const rng = seeded(20261230);
  const BONUS = SYMBOL_IDS.indexOf("bonus"); // the wild is 0
  const pays = SYMBOL_IDS.map((id) => (id === "bonus" ? [0, 0, 0] : [...PAYTABLE[id]]));
  // a table instead of a search
  const SIZE = 1 << 16;
  const table = new Uint8Array(SIZE);
  const total = SYMBOL_IDS.reduce((s, id) => s + (withBonus || id !== "bonus" ? weights[id] : 0), 0);
  let at = 0;
  let upTo = 0;
  SYMBOL_IDS.forEach((id, i) => {
    if (!withBonus && id === "bonus") return;
    upTo += weights[id];
    const end = Math.round((upTo / total) * SIZE);
    while (at < end) table[at++] = i;
  });
  const pick = () => table[(rng() * SIZE) | 0];
  const grid = new Uint8Array(COLS * ROWS);
  const gone = new Uint8Array(COLS * ROWS);
  const counts = new Array<number>(LINES_TO_FULL + 1).fill(0);
  let later = 0;
  let bonuses = 0;
  for (let n = 0; n < MEASURE_SPINS; n++) {
    for (let i = 0; i < grid.length; i++) grid[i] = pick();
    let won = 0;
    for (let combo = 0; ; combo++) {
      let any = false;
      gone.fill(0);
      for (const rows of PAYLINES) {
        let wilds = 0;
        while (wilds < COLS && grid[wilds * ROWS + rows[wilds]] === 0) wilds++;
        const symbol = wilds < COLS ? grid[wilds * ROWS + rows[wilds]] : 0;
        let count = wilds;
        for (; count < COLS; count++) {
          const id = grid[count * ROWS + rows[count]];
          if (id !== symbol && id !== 0) break;
        }
        if (count < 3) continue;
        const asWild = wilds >= 3 ? pays[0][wilds - 3] : 0;
        const asSymbol = pays[symbol][count - 3];
        if (!asWild && !asSymbol) continue;
        const length = asWild > asSymbol ? wilds : count;
        for (let c = 0; c < length; c++) gone[c * ROWS + rows[c]] = 1;
        if (combo > 0) later += Math.max(asWild, asSymbol);
        won++;
        any = true;
      }
      if (!any) break;
      for (let c = 0; c < COLS; c++) {
        let to = ROWS - 1;
        for (let r = ROWS - 1; r >= 0; r--) if (!gone[c * ROWS + r]) grid[c * ROWS + to--] = grid[c * ROWS + r];
        while (to >= 0) grid[c * ROWS + to--] = pick();
      }
    }
    counts[Math.min(won, LINES_TO_FULL)]++;
    let tractors = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === BONUS) tractors++;
    if (tractors >= BONUS_TRIGGER) bonuses++;
  }
  return {
    lines: freshLinePay(weights, withBonus) + later / MEASURE_SPINS / LINES,
    hitRate: 1 - counts[0] / MEASURE_SPINS,
    bonusRate: bonuses / MEASURE_SPINS,
    lineCounts: counts.map((c) => c / MEASURE_SPINS),
  };
}

const measured = new Map<string, Measured>();
export function measure(weights: Weights): Measured {
  const key = SYMBOL_IDS.map((id) => weights[id]).join();
  let m = measured.get(key);
  if (!m) {
    m = { ...simulate(weights, true), freeSpin: simulate(weights, false).lines };
    if (measured.size > 200) measured.clear();
    measured.set(key, m);
  }
  return m;
}

/** An average Treasure Run, x the bet, for a player who picks the best lane every time (one who picks
 * without looking gets 7.73x). */
export const BONUS_AVERAGE_X = 9.46;

/** How often a paid spin fills the meter, when `share` of them are played (the others lose). */
export function freeSpinsRate(lineCounts: readonly number[], share: number): number {
  // the meter as winning lines (0 to 7), spin after spin until it settles
  let state = [1, ...new Array<number>(LINES_TO_FULL - 1).fill(0)];
  let rate = 0;
  for (let i = 0; i < 300; i++) {
    const next = new Array<number>(LINES_TO_FULL).fill(0);
    let full = 0;
    state.forEach((chance, lines) => {
      next[0] += chance * (1 - share + share * lineCounts[0]);
      for (let won = 1; won <= LINES_TO_FULL; won++) {
        const p = chance * share * lineCounts[won];
        if (lines + won >= LINES_TO_FULL) full += p;
        else next[lines + won] += p;
      }
    });
    next[0] += full; // used by the Free Spins
    const settled = Math.abs(full - rate) < 1e-12;
    state = next;
    rate = full;
    if (settled) break;
  }
  return rate;
}

export interface RtpParts {
  lines: number;
  freeSpins: number;
  bonus: number;
  total: number;
}
/** What the game returns (%) with `share` of the paid spins played on the reels and the rest losing. */
export function rtpParts(weights: Weights, share: number): RtpParts {
  const m = measure(weights);
  const lines = 100 * share * m.lines;
  const freeSpins = 100 * freeSpinsRate(m.lineCounts, share) * FREE_SPINS * m.freeSpin;
  const bonus = 100 * share * m.bonusRate * BONUS_AVERAGE_X;
  return { lines, freeSpins, bonus, total: lines + freeSpins + bonus };
}

/** What the weights return by themselves, %. */
export const reelsRtpPercent = (weights: Weights) => rtpParts(weights, 1).total;

/** The share of the paid spins played on the reels: the others are made to lose, to land on the target. */
export function playShare(c: MilkyMoolahRtpConfig): number {
  if (reelsRtpPercent(c.weights) <= c.targetRtpPercent) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (rtpParts(c.weights, mid).total < c.targetRtpPercent) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export const canReachTarget = (c: MilkyMoolahRtpConfig) => reelsRtpPercent(c.weights) >= c.targetRtpPercent - 0.005;

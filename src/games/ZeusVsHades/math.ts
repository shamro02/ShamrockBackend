/**
 * Zeus vs Hades: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/ZeusVsHades/): change both together.
 */
import { MinRange, minimumWeights } from "../shared/bonusRoundMinimum";
import { DEFAULT_SLOT_TARGET_RTP_PERCENT, isTargetRtpInBand } from "../shared/rtpRules";
import { secureRandom } from "../../utils/rng";

export const REELS = 5;

export const ROWS = 5;

export const COINS_PER_BET = 10;

/** Round rules the admin page can change (games/ZeusVsHades/api.ts applies the saved values). */
export const RULES = {
  freeSpinsAwarded: 10,
  /** Max win per round in x total bet. */
  maxWinX: 3000,
  /** Free spins won in normal play pay at least a minimum drawn from this table (x of the bet,
   * weights in %). Same default as every other game (shared/bonusRoundMinimum.ts's
   * BONUS_ROUND_MIN_WEIGHTS); api.ts sets it from the admin's range. Empty = no minimum.
   * Bought free spins don't use it. */
  freeSpinMinWeights: [
    { minX: 4, weight: 30 },
    { minX: 5, weight: 22 },
    { minX: 6, weight: 16 },
    { minX: 7, weight: 12 },
    { minX: 8, weight: 9 },
    { minX: 9, weight: 6 },
    { minX: 10, weight: 5 },
  ] as { minX: number; weight: number }[],
  /**
   * Bought standard free spins: what the round pays back, as a share of the buy price — a band is
   * drawn by weight (%) and a real round paying inside it is played (playBuyRound). The lowest band
   * starts at 75%, so a buy always returns at least 75% of its price. api.ts sets this from the
   * admin page. Empty = the old behaviour (a plain round, no floor).
   */
  buyBands: [
    { lowX: 0.75, highX: 0.9, weight: 84 },
    { lowX: 1, highX: 1.5, weight: 12 },
    { lowX: 1.5, highX: 2.5, weight: 3 },
    { lowX: 2.5, highX: 5, weight: 0.8 },
    { lowX: 5, highX: 10, weight: 0.2 },
  ] as BuyBand[],
};

/** A slice of a bought round's payback, in x of the buy price (e.g. 1-1.5 = 100%-150%). */
export interface BuyBand {
  lowX: number;
  highX: number;
  weight: number;
}

export const SCATTER = 1;

export const WILD = 2;

export const EXPANDING_WILD = 13;

/** Paying symbols, highest first. */
export const PAY_SYMBOLS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

export type Profile = "olympus" | "hades";

export type BuyOption = "standard" | "super";

export type SpecialBet = "none" | "super1" | "super2";

/** Cost per spin in coins (one normal bet = 10 coins). The special bets' prices are admin-set. */
export const SPECIAL_BET_COINS: Record<SpecialBet, number> = { none: 10, super1: 260, super2: 10100 };

/** Multiplier of the guaranteed wild in SUPER SPIN 2. */
export const SUPER2_MULTIPLIER = 250;

export type Paytable = Record<number, [number, number, number]>;

/** PAYTABLES[profile][symbol] = [pays for 3, 4, 5 of a kind] in coins. Both profiles start
 * with the original game's shared paytable; the admin page can set each one separately. */
// Every symbol pays its own amount, rising from the ten (12) to the top symbol (2), on the scale of
// the original pays (2026-12-08: the 2026-11-30 pays, 100/250/500 down to 10/20/50, paid too much).
// The smallest win is 1.5 coins = 0.15x the bet (0.30 at the default 2.00 bet). Bump PAYS_VERSION
// in api.ts whenever these change, so saved configs pick them up.
const DEFAULT_PAYTABLE: Paytable = {
  2: [20, 100, 200],
  3: [15, 75, 150],
  4: [10, 50, 100],
  5: [8, 40, 80],
  6: [6, 25, 50],
  7: [5, 20, 40],
  8: [4, 12, 25],
  9: [3, 10, 20],
  10: [2.5, 8, 16],
  11: [2, 7, 14],
  12: [1.5, 6, 12],
};

export const PAYTABLES: Record<Profile, Paytable> = {
  olympus: JSON.parse(JSON.stringify(DEFAULT_PAYTABLE)) as Paytable,
  hades: JSON.parse(JSON.stringify(DEFAULT_PAYTABLE)) as Paytable,
};

/** Row index on each reel, per payline. */
export const PAYLINES: number[][] = [
  [0, 0, 0, 0, 0],
  [1, 1, 1, 1, 1],
  [2, 2, 2, 2, 2],
  [3, 3, 3, 3, 3],
  [4, 4, 4, 4, 4],
  [0, 1, 2, 1, 0],
  [4, 3, 2, 3, 4],
  [1, 2, 3, 2, 1],
  [3, 2, 1, 2, 3],
  [1, 2, 1, 2, 1],
  [3, 2, 3, 2, 3],
  [0, 1, 0, 1, 0],
  [4, 3, 4, 3, 4],
  [2, 1, 2, 1, 2],
  [2, 3, 2, 3, 2],
];

export const MULTIPLIER_VALUES = [2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 25, 50, 100] as const;

/** Buy-feature cost in x total bet. */
export const BUY_COST_X: Record<Profile, Record<BuyOption, number>> = {
  olympus: { standard: 10, super: 208 },
  hades: { standard: 15, super: 255 },
};

/** How a reel set's strips are built: counts of each special symbol per reel, plus scale
 * factors on the base high/low symbol counts. Scatters only go on reels 1, 3, 5 and WILD never
 * on reel 1 (so a line can't open on a plain wild run too easily). */
export interface StripParams {
  scatter: number;
  wild: number;
  exWild: number;
  highs: number;
  lows: number;
}

const HIGH_COUNTS: [number, number][] = [
  [3, 3],
  [4, 4],
  [5, 4],
  [6, 6],
  [7, 6],
];

const LOW_COUNTS: [number, number][] = [
  [8, 9],
  [9, 9],
  [10, 9],
  [11, 9],
  [12, 9],
];

const REEL_SET_NAMES = [
  "olympusBase",
  "olympusCold",
  "hadesBase",
  "hadesCold",
  "freeSpins",
  "freeSpinsCold",
  "special",
  "specialCold",
] as const;

export type ReelSetName = (typeof REEL_SET_NAMES)[number];

export const STRIP_PARAMS: Record<ReelSetName, StripParams> = {
  olympusBase: { scatter: 4, wild: 1, exWild: 1, highs: 1, lows: 2 },
  olympusCold: { scatter: 4, wild: 0, exWild: 0, highs: 1, lows: 2 },
  hadesBase: { scatter: 3, wild: 1, exWild: 1, highs: 1, lows: 2 },
  hadesCold: { scatter: 3, wild: 0, exWild: 0, highs: 1, lows: 2 },
  freeSpins: { scatter: 0, wild: 1, exWild: 1, highs: 1, lows: 2 },
  freeSpinsCold: { scatter: 0, wild: 0, exWild: 0, highs: 1, lows: 2 },
  special: { scatter: 0, wild: 3, exWild: 0, highs: 3, lows: 0.5 },
  specialCold: { scatter: 0, wild: 0, exWild: 0, highs: 1, lows: 2 },
};

/** Weighted multiplier tables (same order as MULTIPLIER_VALUES). */
export const MULTIPLIER_WEIGHTS: Record<Profile, number[]> = {
  olympus: [300, 220, 160, 120, 90, 70, 55, 45, 40, 18, 12, 4, 1.5],
  hades: [200, 160, 130, 110, 90, 75, 60, 50, 45, 26, 20, 8, 3],
};

/**
 * Losing share, like the other games' forced losses: the share (0-1) of normal base spins whose
 * whole win is under 1x the bet (and that start nothing) which are re-landed as a losing board.
 * Small wins are most of the hit rate but very little of the RTP, so this lifts the losing spins
 * to the casino's usual level while the base dial keeps the RTP on target. Set per profile;
 * saved with the admin's tuning (rtpSolver.ts).
 */
export const SMALL_WIN_LOSS: Record<"olympus" | "hades", number> = { olympus: 0.3, hades: 0.3 };

/**
 * Probability that a spin uses the hot reel set instead of its cold partner, per mode. These
 * are the RTP dials the simulator solves for.
 */
export const TUNING = {
  base: { olympus: 0.8873, hades: 0.7215 },
  /** Free spins, per how the round was entered (natural trigger uses "standard"). */
  freeSpins: {
    olympus: { standard: 0.1197, super: 0.0024 },
    hades: { standard: 0.1424, super: 0.0152 },
  } as Record<Profile, Record<BuyOption, number>>,
  super1: { olympus: 0.6865, hades: 0.5287 },
  super2: { olympus: 0.3943, hades: 0.3943 },
};

export type Rng = () => number;

function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Builds one reel's strip with a fixed seed, so strips are identical on every load. Special
 * symbols are spread at least a window apart, so one reel never shows two of them at once. */
function buildStrip(params: StripParams, reel: number, seed: number): number[] {
  const rng = mulberry32(seed);
  const pool: number[] = [];
  const add = (sym: number, count: number) => {
    for (let i = 0; i < Math.round(count); i++) pool.push(sym);
  };
  for (const [sym, n] of HIGH_COUNTS) add(sym, n * params.highs);
  for (const [sym, n] of LOW_COUNTS) add(sym, n * params.lows);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  const specials: number[] = [];
  if (reel % 2 === 0) for (let i = 0; i < params.scatter; i++) specials.push(SCATTER);
  if (reel !== 0) for (let i = 0; i < params.wild; i++) specials.push(WILD);
  for (let i = 0; i < params.exWild; i++) specials.push(EXPANDING_WILD);
  if (specials.length === 0) return pool;

  // Insert specials at evenly spaced slots (with jitter), shuffled so kinds interleave.
  for (let i = specials.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [specials[i], specials[j]] = [specials[j], specials[i]];
  }
  const gap = pool.length / specials.length;
  const out: number[] = [];
  let next = 0;
  for (let i = 0; i < pool.length; i++) {
    out.push(pool[i]);
    while (next < specials.length && i + 1 >= Math.floor(next * gap + gap / 2)) out.push(specials[next++]);
  }
  while (next < specials.length) out.push(specials[next++]);
  return out;
}

/** reelSet -> reel -> strip. Rebuilt in place by rebuildReelSets() (the simulator uses that
 * after changing STRIP_PARAMS). */
export const REEL_SETS = {} as Record<ReelSetName, number[][]>;

export function rebuildReelSets(): void {
  REEL_SET_NAMES.forEach((name, setIdx) => {
    REEL_SETS[name] = [0, 1, 2, 3, 4].map((reel) => buildStrip(STRIP_PARAMS[name], reel, 1000 + setIdx * 17 + reel));
  });
}
rebuildReelSets();

/** board[reel][row] */
export type Board = number[][];

export interface WildReel {
  reel: number;
  /** Row where the expanding wild landed (-1 for sticky reels carried over, or a forced one). */
  row: number;
  multiplier: number;
}

export interface LineWin {
  line: number;
  symbol: number;
  count: number;
  /** [reel, row] of every cell that forms the win. */
  cells: [number, number][];
  multiplier: number;
  /** Coins. */
  coins: number;
}

export interface SpinResult {
  reelSet: ReelSetName;
  /** Where each reel stopped on its strip — lets the client scroll the real strip. */
  stops: number[];
  /** The board as it landed, before any expansion. */
  landed: Board;
  /** Wild reels newly expanded on this spin. */
  expansions: WildReel[];
  /** All wild reels active on this spin (sticky + new), for evaluation/display. */
  wildReels: WildReel[];
  lineWins: LineWin[];
  scatterCells: [number, number][];
  /** Coins won on this spin. */
  coins: number;
}

function pickWeighted<T>(values: readonly T[], weights: readonly number[], rng: Rng): T {
  let total = 0;
  for (const w of weights) total += w;
  let roll = rng() * total;
  for (let i = 0; i < values.length; i++) {
    roll -= weights[i];
    if (roll < 0) return values[i];
  }
  return values[values.length - 1];
}

export function rollMultiplier(profile: Profile, rng: Rng): number {
  return pickWeighted(MULTIPLIER_VALUES, MULTIPLIER_WEIGHTS[profile], rng);
}

function landBoard(setName: ReelSetName, rng: Rng): { board: Board; stops: number[] } {
  const set = REEL_SETS[setName];
  const stops: number[] = [];
  const board: Board = set.map((strip) => {
    const stop = Math.floor(rng() * strip.length);
    stops.push(stop);
    const col: number[] = [];
    for (let row = 0; row < ROWS; row++) col.push(strip[(stop + row) % strip.length]);
    return col;
  });
  return { board, stops };
}

/** Evaluates every payline given the active wild reels. Single (unexpanded) WILD/EXPANDING_WILD
 * cells substitute with no multiplier. */
export function evaluateLines(board: Board, wildReels: WildReel[], profile: Profile): LineWin[] {
  const paytable = PAYTABLES[profile];
  const reelMult: number[] = new Array(REELS).fill(0);
  for (const w of wildReels) reelMult[w.reel] = w.multiplier;
  const isWild = (reel: number, row: number) => {
    if (reelMult[reel] > 0) return true;
    const s = board[reel][row];
    return s === WILD || s === EXPANDING_WILD;
  };

  const wins: LineWin[] = [];
  for (let li = 0; li < PAYLINES.length; li++) {
    const rows = PAYLINES[li];

    // Leading run of wilds (pays as WILD on its own).
    let wildRun = 0;
    while (wildRun < REELS && isWild(wildRun, rows[wildRun])) wildRun++;

    // Symbol run: first non-wild symbol, extended through wilds.
    let symbol = -1;
    let count = 0;
    if (wildRun < REELS) {
      symbol = board[wildRun][rows[wildRun]];
      if (symbol !== SCATTER) {
        count = wildRun + 1;
        while (count < REELS && (isWild(count, rows[count]) || board[count][rows[count]] === symbol)) count++;
      }
    }

    const multFor = (n: number) => {
      let m = 0;
      for (let r = 0; r < n; r++) m += reelMult[r];
      return m > 0 ? m : 1;
    };
    const wildBase = wildRun >= 3 ? paytable[WILD][wildRun - 3] : 0;
    const symBase = count >= 3 && paytable[symbol] ? paytable[symbol][count - 3] : 0;
    const wildCoins = wildBase * multFor(wildRun);
    const symCoins = symBase * multFor(count);
    if (wildCoins <= 0 && symCoins <= 0) continue;

    const useWild = wildCoins >= symCoins;
    const n = useWild ? wildRun : count;
    const cells: [number, number][] = [];
    for (let r = 0; r < n; r++) cells.push([r, rows[r]]);
    wins.push({
      line: li,
      symbol: useWild ? WILD : symbol,
      count: n,
      cells,
      multiplier: multFor(n),
      coins: useWild ? wildCoins : symCoins,
    });
  }
  return wins;
}

function findScatters(board: Board): [number, number][] {
  const cells: [number, number][] = [];
  for (let r = 0; r < REELS; r++) for (let row = 0; row < ROWS; row++) if (board[r][row] === SCATTER) cells.push([r, row]);
  return cells;
}

function findExpandingWilds(board: Board, exclude: Set<number>): { reel: number; row: number }[] {
  const out: { reel: number; row: number }[] = [];
  for (let r = 0; r < REELS; r++) {
    if (exclude.has(r)) continue;
    const row = board[r].indexOf(EXPANDING_WILD);
    if (row >= 0) out.push({ reel: r, row });
  }
  return out;
}

interface SpinOptions {
  profile: Profile;
  setName: ReelSetName;
  sticky: WildReel[];
  /** Free spins: expand unconditionally. Base game: expand only if it produces a win. */
  alwaysExpand: boolean;
  /** Force one expanding wild onto a random cell (super free spins' first spin, super spins).
   * `multiplier` fixes its multiplier (SUPER SPIN 2), null rolls it as usual. */
  forcedWild?: { multiplier: number | null };
  rng: Rng;
}

function playSpin(opts: SpinOptions): SpinResult {
  const { profile, setName, sticky, alwaysExpand, forcedWild, rng } = opts;
  const { board, stops } = landBoard(setName, rng);
  const stickyReels = new Set(sticky.map((w) => w.reel));

  const forcedMult = new Map<number, number>();
  if (forcedWild) {
    const free = [0, 1, 2, 3, 4].filter((r) => !stickyReels.has(r));
    if (free.length > 0) {
      const reel = free[Math.floor(rng() * free.length)];
      const row = Math.floor(rng() * ROWS);
      for (let rr = 0; rr < ROWS; rr++) if (board[reel][rr] === EXPANDING_WILD) board[reel][rr] = WILD;
      board[reel][row] = EXPANDING_WILD;
      if (forcedWild.multiplier !== null) forcedMult.set(reel, forcedWild.multiplier);
    }
  }

  const candidates = findExpandingWilds(board, stickyReels).map((c) => ({
    ...c,
    multiplier: forcedMult.get(c.reel) ?? rollMultiplier(profile, rng),
  }));

  let expansions: WildReel[] = candidates;
  if (!alwaysExpand && candidates.length > 0) {
    // Keep only wild reels that take part in at least one winning line; repeat until stable
    // because removing one can change which lines the others win on.
    for (;;) {
      const wins = evaluateLines(board, [...sticky, ...expansions], profile);
      const used = new Set<number>();
      for (const w of wins) for (const [r] of w.cells) used.add(r);
      const kept = expansions.filter((e) => used.has(e.reel));
      if (kept.length === expansions.length) break;
      expansions = kept;
    }
  }

  const wildReels = [...sticky, ...expansions];
  const lineWins = evaluateLines(board, wildReels, profile);
  const coins = lineWins.reduce((s, w) => s + w.coins, 0);
  return {
    reelSet: setName,
    stops,
    landed: board,
    expansions,
    wildReels,
    lineWins,
    scatterCells: findScatters(board),
    coins,
  };
}

export interface FreeSpinsRound {
  spins: SpinResult[];
  /** Coins, capped. */
  coins: number;
  /** True if the round ended early because the max win was reached. */
  capped: boolean;
  /** Free spins won in normal play: the minimum this round had to pay (x of the bet). */
  minimumX?: number;
}

export interface RoundResult {
  profile: Profile;
  /** Total cost in coins (10 = one normal bet). */
  costCoins: number;
  /** Undefined for a buy-feature round (it goes straight to free spins). */
  base?: SpinResult;
  freeSpins?: FreeSpinsRound;
  /** Total coins won this round, capped at RULES.maxWinX * 10. */
  coins: number;
  capped: boolean;
}

const maxWinCoins = () => RULES.maxWinX * COINS_PER_BET;

function chooseSet(pHit: number, hit: ReelSetName, cold: ReelSetName, rng: Rng): ReelSetName {
  return rng() < pHit ? hit : cold;
}

/**
 * @param hotChance chance each spin uses the hot reel set; defaults to the admin-tuned dial
 *   (TUNING.freeSpins). Bought rounds searching for a band pass their own (see playBuyRound).
 */
export function playFreeSpins(
  profile: Profile,
  kind: BuyOption,
  alreadyWonCoins: number,
  rng: Rng,
  hotChance: number = TUNING.freeSpins[profile][kind]
): FreeSpinsRound {
  const spins: SpinResult[] = [];
  let sticky: WildReel[] = [];
  let coins = 0;
  let capped = false;
  for (let i = 0; i < RULES.freeSpinsAwarded; i++) {
    const setName = chooseSet(hotChance, "freeSpins", "freeSpinsCold", rng);
    const spin = playSpin({
      profile,
      setName,
      sticky,
      alwaysExpand: true,
      forcedWild: i === 0 && kind === "super" ? { multiplier: null } : undefined,
      rng,
    });
    spins.push(spin);
    sticky = spin.wildReels;
    coins += spin.coins;
    if (alreadyWonCoins + coins >= maxWinCoins()) {
      coins = maxWinCoins() - alreadyWonCoins;
      capped = true;
      break;
    }
  }
  return { spins, coins, capped };
}

/** Real free spins rounds tried for one that meets the minimum (one is found within ~50 on
 * average: about 1 natural round in 5 pays 4x or more). */
const MINIMUM_TRIES = 80;

/** A replacement this close above the minimum (x of the bet) is taken at once. */
const MINIMUM_SLACK_X = 1.5;

/** A round picked to meet a minimum or a bought band must win on at least this many of its spins,
 * so the win is spread at random through the round — not all on one spin with the rest empty.
 * About 80% of real rounds near the minimum already do. */
export const MIN_WINNING_SPINS = 3;

/** How many of a round's spins win something. */
export function winningSpins(round: FreeSpinsRound): number {
  return round.spins.reduce((n, s) => n + (s.coins > 0 ? 1 : 0), 0);
}

/** True if a round's wins are spread over enough spins (or it's too short to have that many). */
const spreadOk = (round: FreeSpinsRound) => winningSpins(round) >= Math.min(MIN_WINNING_SPINS, round.spins.length);

/** Weighted-random minimum (x of the bet) from RULES.freeSpinMinWeights; 0 if there's none. */
export function rollFreeSpinsMinimumX(rng: Rng): number {
  const table = RULES.freeSpinMinWeights;
  const total = table.reduce((s, w) => s + w.weight, 0);
  if (table.length === 0 || total <= 0) return 0;
  let roll = rng() * total;
  for (const w of table) {
    roll -= w.weight;
    if (roll < 0) return w.minX;
  }
  return table[table.length - 1].minX;
}

/**
 * Free spins won in normal play pay at least a random minimum (default 4x-10x of the bet), like
 * every other game. A round that already pays it is kept as it is. One that falls short is
 * swapped for another *real* round of the same free spins — the one paying closest above the
 * minimum among up to MINIMUM_TRIES, with wins on at least MIN_WINNING_SPINS of its spins — so
 * every board the player sees is a genuine one, the wins come at random through the round, and it
 * pays about the minimum, not a lucky jackpot. Only if none of the tries reaches it (never
 * seen in testing) is the best one's shortfall added to its biggest line win.
 */
export function guaranteeFreeSpinsMinimum(
  profile: Profile,
  natural: FreeSpinsRound,
  alreadyWonCoins: number,
  rng: Rng
): FreeSpinsRound {
  const minimumX = rollFreeSpinsMinimumX(rng);
  const minCoins = Math.min(minimumX * COINS_PER_BET, maxWinCoins() - alreadyWonCoins);
  if (minimumX <= 0 || natural.capped) return { ...natural, minimumX };
  const metMinimum = natural.coins >= minCoins;
  if (metMinimum && spreadOk(natural)) return { ...natural, minimumX };
  // Met the minimum but all on one or two spins: look for a real round paying at least as much
  // with its wins spread out (kept as it is if none turns up — the player never gets less).
  const target = metMinimum ? natural.coins : minCoins;

  let best: FreeSpinsRound | null = null;
  /** Best one that meets the minimum but with its wins on too few spins — only if nothing better. */
  let bunched: FreeSpinsRound | null = null;
  let under: FreeSpinsRound | null = null;
  for (let i = 0; i < MINIMUM_TRIES; i++) {
    const fs = playFreeSpins(profile, "standard", alreadyWonCoins, rng);
    if (fs.coins >= target) {
      if (!spreadOk(fs)) {
        if (!bunched || fs.coins < bunched.coins) bunched = fs;
        continue;
      }
      if (!best || fs.coins < best.coins) best = fs;
      if (fs.coins <= target + MINIMUM_SLACK_X * COINS_PER_BET) break;
    } else if (fs.spins.some((s) => s.lineWins.length > 0) && (!under || fs.coins > under.coins)) {
      under = fs;
    }
  }
  if (best) return { ...best, minimumX };
  if (metMinimum) return { ...natural, minimumX };
  if (bunched) return { ...bunched, minimumX };

  // Fallback: the closest real round, its shortfall riding on its biggest line win.
  const round = under ?? natural;
  const missing = minCoins - round.coins;
  let host = round.spins[round.spins.length - 1];
  let top: LineWin | null = null;
  for (const spin of round.spins) {
    for (const w of spin.lineWins) {
      if (!top || w.coins > top.coins) {
        top = w;
        host = spin;
      }
    }
  }
  if (top) top.coins += missing;
  if (host) host.coins += missing;
  return { ...round, coins: minCoins, minimumX };
}

/**
 * @param applyMinimum false only for the RTP solver's line-win / trigger-rate measurements, which
 *   value free spins separately (rtpSolver.ts) and would otherwise spend most of their time here.
 */
export function playRound(
  profile: Profile,
  special: SpecialBet = "none",
  rng: Rng = secureRandom,
  applyMinimum = true
): RoundResult {
  let base: SpinResult;
  if (special === "none") {
    const hitSet: ReelSetName = profile === "olympus" ? "olympusBase" : "hadesBase";
    const coldSet: ReelSetName = profile === "olympus" ? "olympusCold" : "hadesCold";
    base = playSpin({
      profile,
      setName: chooseSet(TUNING.base[profile], hitSet, coldSet, rng),
      sticky: [],
      alwaysExpand: false,
      rng,
    });
  } else {
    base = playSpin({
      profile,
      setName: chooseSet(TUNING[special][profile], "special", "specialCold", rng),
      sticky: [],
      alwaysExpand: false,
      forcedWild: { multiplier: special === "super2" ? SUPER2_MULTIPLIER : null },
      rng,
    });
  }

  // Losing share (SMALL_WIN_LOSS): a small win that starts nothing becomes a losing board.
  if (
    special === "none" &&
    base.coins > 0 &&
    base.coins < COINS_PER_BET &&
    base.scatterCells.length < 3 &&
    rng() < SMALL_WIN_LOSS[profile]
  ) {
    const coldSet: ReelSetName = profile === "olympus" ? "olympusCold" : "hadesCold";
    for (let attempt = 0; attempt < 40; attempt++) {
      const next = playSpin({ profile, setName: coldSet, sticky: [], alwaysExpand: false, rng });
      if (next.coins === 0 && next.scatterCells.length < 3) {
        base = next;
        break;
      }
    }
  }

  let coins = Math.min(base.coins, maxWinCoins());
  let capped = base.coins >= maxWinCoins();
  let freeSpins: FreeSpinsRound | undefined;
  if (!capped && special === "none" && base.scatterCells.length >= 3) {
    freeSpins = playFreeSpins(profile, "standard", coins, rng);
    if (applyMinimum) freeSpins = guaranteeFreeSpinsMinimum(profile, freeSpins, coins, rng);
    coins += freeSpins.coins;
    capped = freeSpins.capped;
  }
  return { profile, costCoins: SPECIAL_BET_COINS[special], base, freeSpins, coins, capped };
}

/**
 * Cosmetic spin shown before a bought feature, as in the original: a base-game board with a
 * SCATTER on reels 1, 3 and 5 (the trigger pattern). It pays nothing and has no wilds, so it
 * never affects the round's result or RTP.
 */
export function triggerSpin(profile: Profile, rng: Rng): SpinResult {
  const setName: ReelSetName = profile === "olympus" ? "olympusCold" : "hadesCold";
  const { board, stops } = landBoard(setName, rng);
  for (let r = 0; r < REELS; r++) {
    for (let row = 0; row < ROWS; row++) if (board[r][row] === SCATTER) board[r][row] = PAY_SYMBOLS[5 + ((r + row) % 5)];
  }
  for (const r of [0, 2, 4]) board[r][Math.floor(rng() * ROWS)] = SCATTER;
  return { reelSet: setName, stops, landed: board, expansions: [], wildReels: [], lineWins: [], scatterCells: findScatters(board), coins: 0 };
}

/** Hot-reel chance used while searching for a round in a bought band: every band from 75% to 10x
 * the price is then hit about once in 15-30 real rounds. */
export const BUY_SEARCH_HOT = 0.5;

/** Real rounds tried for one inside the drawn band (~1 in 70 hit the narrowest one). */
const BUY_TRIES = 1500;

/** Weighted-random band from RULES.buyBands, or null if there are none. */
export function rollBuyBand(rng: Rng): BuyBand | null {
  const bands = RULES.buyBands.filter((b) => b.weight > 0 && b.highX >= b.lowX);
  const total = bands.reduce((s, b) => s + b.weight, 0);
  if (total <= 0) return null;
  let roll = rng() * total;
  for (const b of bands) {
    roll -= b.weight;
    if (roll < 0) return b;
  }
  return bands[bands.length - 1];
}

/**
 * A bought standard round that pays inside `band` (x of the price): real rounds are played until
 * one lands in it, so every board is genuine. If none does within BUY_TRIES (practically never),
 * the closest one under it gets the shortfall on its biggest line win, so the floor still holds.
 */
function buyRoundInBand(profile: Profile, band: BuyBand, priceCoins: number, rng: Rng): FreeSpinsRound {
  const lo = Math.min(band.lowX * priceCoins, maxWinCoins());
  const hi = Math.min(band.highX * priceCoins, maxWinCoins());
  let under: FreeSpinsRound | null = null;
  let over: FreeSpinsRound | null = null;
  let bunched: FreeSpinsRound | null = null;
  for (let i = 0; i < BUY_TRIES; i++) {
    const fs = playFreeSpins(profile, "standard", 0, rng, BUY_SEARCH_HOT);
    if (fs.coins >= lo - 1e-9 && fs.coins <= hi + 1e-9) {
      // in the band: taken if its wins are spread over the round (MIN_WINNING_SPINS)
      if (spreadOk(fs)) return fs;
      bunched ??= fs;
      continue;
    }
    if (fs.coins > hi) {
      if (!over || fs.coins < over.coins) over = fs;
    } else if (fs.spins.some((s) => s.lineWins.length > 0) && (!under || fs.coins > under.coins)) {
      under = fs;
    }
  }
  if (bunched) return bunched;
  if (!under) return over ?? playFreeSpins(profile, "standard", 0, rng, BUY_SEARCH_HOT);
  const missing = lo - under.coins;
  let host = under.spins[under.spins.length - 1];
  let top: LineWin | null = null;
  for (const spin of under.spins) {
    for (const w of spin.lineWins) {
      if (!top || w.coins > top.coins) {
        top = w;
        host = spin;
      }
    }
  }
  if (top) top.coins += missing;
  host.coins += missing;
  return { ...under, coins: lo };
}

export function playBuyRound(profile: Profile, option: BuyOption, rng: Rng = secureRandom): RoundResult {
  const costCoins = BUY_COST_X[profile][option] * COINS_PER_BET;
  // Standard buy: what it pays back is drawn from RULES.buyBands (at least 75% of the price).
  const band = option === "standard" ? rollBuyBand(rng) : null;
  const freeSpins = band ? buyRoundInBand(profile, band, costCoins, rng) : playFreeSpins(profile, option, 0, rng);
  return { profile, costCoins, base: triggerSpin(profile, rng), freeSpins, coins: freeSpins.coins, capped: freeSpins.capped };
}

/** Default payback bands of a bought standard round (engine.ts), captured before any saved config. */
export const DEFAULT_BUY_BANDS: BuyBand[] = RULES.buyBands.map((b) => ({ ...b }));

/** Puts the admin's bought-round payback bands into the engine (missing = the default). */
export function applyBuyBands(bands: BuyBand[] | undefined): void {
  const ok = Array.isArray(bands) && bands.length > 0 && bands.every((b) => b && b.lowX >= 0.75 && b.highX >= b.lowX && b.weight >= 0);
  RULES.buyBands = (ok ? bands! : DEFAULT_BUY_BANDS).map((b) => ({ lowX: b.lowX, highX: b.highX, weight: b.weight }));
}

/** This game's free spins minimum when the admin hasn't saved one: 3x-10x (agreed 2026-12-24; the
 * other games keep 4x-10x). */
export const ZEUS_DEFAULT_MIN_RANGE: MinRange = { minX: 3, maxX: 10 };

/** Puts the admin's free spins minimum range (default ZEUS_DEFAULT_MIN_RANGE) into the engine. */
export function applyMinRange(range: MinRange | undefined): void {
  RULES.freeSpinMinWeights = minimumWeights(range ?? ZEUS_DEFAULT_MIN_RANGE).map((w) => ({ minX: w.minX, weight: w.weight }));
}

/** [3, 4, 5 of a kind] pays in x total bet. */
export type PaysX = [number, number, number];

/** Everything the admin page can change: every price, pay and round rule, plus the RTP dials
 * that keep each paid mode at the target RTP whatever those are set to. */
export type ZeusTuning = {
  /** Buy-feature prices, x total bet. */
  buyCostX: Record<Profile, Record<BuyOption, number>>;
  /** Special-bet prices per spin, x total bet. */
  specialBetX: { super1: number; super2: number };
  /** Line pays per profile and symbol (wild + the 10 paying symbols). */
  paysX: Record<Profile, Record<number, PaysX>>;
  freeSpinsAwarded: number;
  maxWinX: number;
  /** Losing share (0-1): base-game small wins (under 1x) turned into losing spins. */
  smallWinLoss: Record<Profile, number>;
  // RTP dials: chance a spin uses the hot reel set, per mode.
  base: Record<Profile, number>;
  freeSpins: Record<Profile, Record<BuyOption, number>>;
  super1: Record<Profile, number>;
  super2: Record<Profile, number>;
};

/** One row per independently-tuned game mode. */
export type ModeKey =
  | "base.olympus"
  | "base.hades"
  | "super1.olympus"
  | "super1.hades"
  | "super2.olympus"
  | "super2.hades"
  | "buyStandard.olympus"
  | "buyStandard.hades"
  | "buySuper.olympus"
  | "buySuper.hades";

/** RTP percent per mode, as last measured. */
export type ZeusMeasured = Record<ModeKey, number>;

export function cloneTuning(t: ZeusTuning): ZeusTuning {
  return JSON.parse(JSON.stringify(t)) as ZeusTuning;
}

/** Copies a tuning into the engine's live objects (prices, paytables, rules and dials). */
export function applyTuning(t: ZeusTuning): void {
  BUY_COST_X.olympus = { ...t.buyCostX.olympus };
  BUY_COST_X.hades = { ...t.buyCostX.hades };
  SPECIAL_BET_COINS.super1 = t.specialBetX.super1 * COINS_PER_BET;
  SPECIAL_BET_COINS.super2 = t.specialBetX.super2 * COINS_PER_BET;
  for (const profile of ["olympus", "hades"] as const) {
    const pays = {} as Record<number, PaysX>;
    for (const [sym, x] of Object.entries(t.paysX[profile])) {
      pays[Number(sym)] = x.map((v) => v * COINS_PER_BET) as PaysX;
    }
    PAYTABLES[profile] = pays;
  }
  RULES.freeSpinsAwarded = t.freeSpinsAwarded;
  RULES.maxWinX = t.maxWinX;
  SMALL_WIN_LOSS.olympus = t.smallWinLoss.olympus;
  SMALL_WIN_LOSS.hades = t.smallWinLoss.hades;
  TUNING.base = { ...t.base };
  TUNING.freeSpins = {
    olympus: { ...t.freeSpins.olympus },
    hades: { ...t.freeSpins.hades },
  };
  TUNING.super1 = { ...t.super1 };
  TUNING.super2 = { ...t.super2 };
}

export function readTuning(): ZeusTuning {
  const paysX = (profile: Profile) => {
    const out = {} as Record<number, PaysX>;
    for (const [sym, coins] of Object.entries(PAYTABLES[profile])) {
      out[Number(sym)] = coins.map((c) => c / COINS_PER_BET) as PaysX;
    }
    return out;
  };
  return cloneTuning({
    ...TUNING,
    buyCostX: BUY_COST_X,
    specialBetX: { super1: SPECIAL_BET_COINS.super1 / COINS_PER_BET, super2: SPECIAL_BET_COINS.super2 / COINS_PER_BET },
    paysX: { olympus: paysX("olympus"), hades: paysX("hades") },
    freeSpinsAwarded: RULES.freeSpinsAwarded,
    maxWinX: RULES.maxWinX,
    smallWinLoss: { ...SMALL_WIN_LOSS },
  });
}

export const BET_LEVELS = [0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10];

export function coinValueFor(bet: number): number {
  return bet / COINS_PER_BET;
}

export interface ZeusRtpConfig {
  /** Which default paytable the config's pays were made from (see PAYS_VERSION); missing = 1. */
  paysVersion?: number;
  targetRtpPercent: number;
  tuning: ZeusTuning;
  /** RTP per mode as measured for `tuning`, or null if the dials changed since. */
  measured: ZeusMeasured | null;
  /** Free spins won in normal play pay at least a random min-max x of the bet (lower amounts
   * more often), like every other game. Missing = ZEUS_DEFAULT_MIN_RANGE (3x-10x). */
  freeSpinMinRange?: MinRange;
  /** Bought standard free spins: payback bands (x of the price) and their weights. Missing = the
   * default, which always returns at least 75% of the price. */
  buyBands?: BuyBand[];
}

export const DEFAULT_ZEUS_TARGET_RTP_PERCENT = DEFAULT_SLOT_TARGET_RTP_PERCENT;

/** The dials and prices engine.ts ships with, captured before any saved config is applied. */
const DEFAULT_TUNING = readTuning();

/** Version of engine.ts's DEFAULT_PAYTABLE. A saved config (localStorage / the server) from an older
 * version gets the current pays on load (its other settings kept), so the change reaches every
 * player and the admin page without anyone having to re-save. 2 = the original pays restored;
 * 3 = every symbol its own pays, smallest 0.15x the bet. */
const PAYS_VERSION = 3;

/** Puts a config's tuning and free spins minimum range into the engine. */
export function applyConfig(config: ZeusRtpConfig): void {
  applyTuning(config.tuning);
  applyMinRange(config.freeSpinMinRange);
  applyBuyBands(config.buyBands);
}

export function getZeusDefaultConfig(): ZeusRtpConfig {
  return {
    paysVersion: PAYS_VERSION,
    targetRtpPercent: DEFAULT_ZEUS_TARGET_RTP_PERCENT,
    tuning: JSON.parse(JSON.stringify(DEFAULT_TUNING)) as ZeusTuning,
    measured: null,
  };
}

/** True if `value` has every numeric field `shape` has (extra fields are ignored), all finite
 * and not negative. */
function matchesShape(shape: unknown, value: unknown): boolean {
  if (typeof shape === "number") return typeof value === "number" && Number.isFinite(value) && value >= 0;
  if (!shape || typeof shape !== "object") return true;
  if (!value || typeof value !== "object") return false;
  return Object.entries(shape).every(([k, v]) => matchesShape(v, (value as Record<string, unknown>)[k]));
}

function isValidConfig(value: unknown): value is ZeusRtpConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (typeof v.targetRtpPercent !== "number" || !matchesShape(DEFAULT_TUNING, v.tuning)) return false;
  const t = v.tuning as ZeusTuning;
  const dials = [t.base, t.super1, t.super2, t.freeSpins.olympus, t.freeSpins.hades].flatMap((o) => Object.values(o));
  const prices = [t.specialBetX, t.buyCostX.olympus, t.buyCostX.hades].flatMap((o) => Object.values(o));
  // A max win below 10x the dearest price would leave that feature unable to pay its RTP.
  const maxWinOk = t.maxWinX >= Math.max(...prices) * 10;
  return dials.every((d) => d <= 1) && prices.every((p) => p > 0) && t.freeSpinsAwarded >= 1 && t.maxWinX > 0 && maxWinOk;
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getZeusRtpConfig(saved: unknown): ZeusRtpConfig {
  try {
    const raw = saved === null || saved === undefined ? null : JSON.stringify(saved);
    if (raw === null) return getZeusDefaultConfig();
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidConfig(parsed) || !isTargetRtpInBand(parsed.targetRtpPercent)) return getZeusDefaultConfig();
    if (parsed.paysVersion !== PAYS_VERSION) {
      // saved with older pays: switch to the current ones (the RTP measured for them no longer holds)
      const tuning = { ...parsed.tuning, paysX: JSON.parse(JSON.stringify(DEFAULT_TUNING.paysX)) as ZeusTuning["paysX"] };
      return { ...parsed, paysVersion: PAYS_VERSION, tuning, measured: null };
    }
    return parsed;
  } catch {
    return getZeusDefaultConfig();
  }
}

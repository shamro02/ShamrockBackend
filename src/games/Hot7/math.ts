/**
 * Hot 7: the game's rules and odds. COPY in backEnd / frontEnd src/games/Hot7/math.ts (the admin RTP page
 * and the game's info screen use the frontEnd one; the server plays with the other): change both together.
 * No imports, no randomness of its own.
 *
 * - 5 reels x 3 rows, 50 fixed lines. A line pays when its symbol runs from reel 1 across 3, 4 or 5 reels.
 *   There are no wilds on these reels. Wins on different lines add up.
 * - Pays are x the whole bet with at most one decimal: on bets in steps of $0.10 every win is whole cents.
 * - Every reel has a feature symbol of its own (reel 1 FIRE, 2 RUBY SQUARE, 3 DOUBLE, 4 TRIPLE, 5 WILD FIRE).
 *   3 or more in view start the Fire Reels: 5 to 20 spins (FEATURE_SPINS) of ONE of the features in view,
 *   picked at random. FIRE counts, but has no Fire Reels of its own.
 * - Fire Reels are 3 reels with their own symbols and pays (FEATURES). They can also be bought, at a fixed
 *   price (BUY_PRICE_X). A whole feature always pays 80% of its price or more, up to 10x (FEATURE_PAYS).
 *
 * The odds are real reels: `reelCounts` says how many of each symbol sit on each reel, and every stop is
 * equally likely. The reels alone return `reelsRtpPercent` (exact, no simulation); the target RTP is met by
 * playing that share of the spins on them and making the rest lose (`playShare`), so pays never change. A
 * bought feature is apart from that: it returns FEATURE_RETURN of its price whatever the target.
 */

export type PaySymbol = "purple7" | "red7" | "bar3" | "bar2" | "bell" | "diamond" | "bar1";
export type FeatureSymbol = "featureFire" | "featureRuby" | "featureDouble" | "featureTriple" | "featureWildfire";
export type FireSymbol = PaySymbol | "flaming7x2" | "flaming7x3" | "cherry" | "double" | "triple" | "wildfire" | "wheel";
export type SymbolId = FireSymbol | FeatureSymbol;
/** The features with Fire Reels. */
export type FeatureType = "ruby" | "double" | "triple" | "wildfire";
/** grid[reel][row], row 0 = top. */
export type Grid = SymbolId[][];
/** [reel, row]. */
export type Cell = [reel: number, row: number];

export const REELS = 5;
export const ROWS = 3;

/** Whole bet per spin, in dollars. Steps of $0.10 keep every win in whole cents. */
export const BET_LEVELS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];

export const SYMBOL_NAMES: Record<SymbolId, string> = {
  purple7: "Flaming Purple 7",
  red7: "Red 7",
  bar3: "Red Triple BAR",
  bar2: "Green Double BAR",
  bell: "Golden Bell",
  diamond: "Blue Diamond",
  bar1: "Blue Single BAR",
  flaming7x2: "Double Flaming 7",
  flaming7x3: "Triple Flaming 7",
  cherry: "Cherry",
  double: "Double",
  triple: "Triple",
  wildfire: "Wild Fire",
  wheel: "Jackpot Wheel",
  featureFire: "FIRE feature",
  featureRuby: "RUBY SQUARE feature",
  featureDouble: "DOUBLE feature",
  featureTriple: "TRIPLE feature",
  featureWildfire: "WILD FIRE feature",
};

/** Pays for 3, 4 and 5 in a row on one line, x the whole bet. Highest first. */
export const PAYS: Record<PaySymbol, [number, number, number]> = {
  purple7: [1, 10, 20],
  red7: [0.5, 2, 5],
  bar3: [0.3, 1, 2],
  bar2: [0.2, 0.5, 1.5],
  bell: [0.2, 0.4, 1],
  diamond: [0.1, 0.3, 0.6],
  bar1: [0.1, 0.3, 0.5],
};
export const PAY_SYMBOLS = Object.keys(PAYS) as PaySymbol[];

/** The feature symbol of each reel. */
export const REEL_FEATURES: FeatureSymbol[] = ["featureFire", "featureRuby", "featureDouble", "featureTriple", "featureWildfire"];
const FEATURE_OF: Record<FeatureSymbol, FeatureType | null> = {
  featureFire: null,
  featureRuby: "ruby",
  featureDouble: "double",
  featureTriple: "triple",
  featureWildfire: "wildfire",
};
const isFeatureSymbol = (s: SymbolId): s is FeatureSymbol => s in FEATURE_OF;

/** Feature symbols needed to start the Fire Reels. */
export const TRIGGER_COUNT = 3;
/** Free spins on the Fire Reels, bought or started by the reels. */
export const FEATURE_SPINS: Record<FeatureType, number> = { ruby: 5, double: 10, triple: 15, wildfire: 20 };
/** The price of a bought feature, x the bet. */
export const BUY_PRICE_X: Record<FeatureType, number> = { ruby: 10, double: 20, triple: 25, wildfire: 30 };

/** The row (0 top, 1 middle, 2 bottom) each line uses on reels 1-5. Line 1 is index 0. */
export const LINES: number[][] = [
  [1, 1, 1, 1, 1], //  1
  [0, 0, 0, 0, 0], //  2
  [2, 2, 2, 2, 2], //  3
  [0, 1, 2, 1, 0], //  4
  [2, 1, 0, 1, 2], //  5
  [0, 0, 1, 2, 2], //  6
  [2, 2, 1, 0, 0], //  7
  [1, 2, 0, 2, 1], //  8
  [1, 0, 2, 0, 1], //  9
  [0, 1, 0, 1, 0], // 10
  [2, 1, 2, 1, 2], // 11
  [1, 0, 1, 2, 1], // 12
  [1, 2, 1, 0, 1], // 13
  [0, 1, 1, 1, 0], // 14
  [2, 1, 1, 1, 2], // 15
  [1, 0, 0, 0, 1], // 16
  [1, 2, 2, 2, 1], // 17
  [0, 2, 2, 2, 0], // 18
  [2, 0, 0, 0, 2], // 19
  [0, 0, 2, 0, 0], // 20
  [2, 2, 0, 2, 2], // 21
  [1, 1, 0, 1, 1], // 22
  [1, 1, 2, 1, 1], // 23
  [0, 2, 0, 2, 0], // 24
  [2, 0, 2, 0, 2], // 25
  [2, 0, 1, 2, 0], // 26
  [0, 2, 1, 0, 2], // 27
  [0, 2, 1, 2, 0], // 28
  [2, 0, 1, 0, 2], // 29
  [2, 1, 0, 0, 1], // 30
  [0, 1, 2, 2, 1], // 31
  [0, 1, 0, 1, 2], // 32
  [2, 1, 2, 1, 0], // 33
  [1, 0, 2, 1, 2], // 34
  [1, 2, 0, 1, 0], // 35
  [2, 2, 0, 0, 0], // 36
  [0, 0, 2, 2, 2], // 37
  [0, 0, 1, 1, 2], // 38
  [2, 2, 1, 1, 0], // 39
  [0, 1, 1, 2, 2], // 40
  [2, 1, 1, 0, 0], // 41
  [2, 1, 0, 0, 0], // 42
  [0, 1, 2, 2, 2], // 43
  [1, 0, 0, 1, 1], // 44
  [1, 2, 2, 1, 1], // 45
  [1, 1, 0, 0, 1], // 46
  [1, 1, 2, 2, 1], // 47
  [2, 1, 0, 0, 2], // 48
  [0, 1, 2, 2, 0], // 49
  [0, 1, 1, 1, 2], // 50
];

// --- Fire Reels --------------------------------------------------------------------------------------

/** One way a Fire Reels line pays, x the whole bet. `wilds`: every symbol is the wild; `of`: every real
 * symbol is one of these (`needs`: at least one of these too); `count`: exactly this many, wilds included;
 * `any`: always; `combo`: the centre line and the ruby square both full of it; `jackpot`: the wheel. */
export interface FeatureRule {
  id: string;
  label: string;
  pay: number;
  wilds?: boolean;
  of?: SymbolId[];
  needs?: SymbolId[];
  count?: [SymbolId, number];
  any?: boolean;
  combo?: SymbolId;
  jackpot?: boolean;
  /** Shown on the pay list. */
  icons: SymbolId[];
}

export interface FeatureDef {
  name: string;
  strips: SymbolId[][];
  /** RUBY SQUARE has a second line: the ruby square. */
  square?: boolean;
  wild?: SymbolId;
  /** What 0, 1 or 2 wilds on a win multiply it by. */
  factors?: [number, number, number];
  jackpotSymbol?: SymbolId;
  table: FeatureRule[];
  rules: string[];
}

const CODES: Record<string, SymbolId> = {
  P: "purple7", E: "flaming7x2", F: "flaming7x3", R: "red7", T: "bar3", D: "bar2", S: "bar1",
  B: "bell", G: "diamond", C: "cherry", d: "double", t: "triple", w: "wildfire", J: "wheel",
};
const strip = (s: string): SymbolId[] => [...s].map((c) => CODES[c]);

const SEVENS: SymbolId[] = ["purple7", "flaming7x2", "flaming7x3", "red7"];
const BARS: SymbolId[] = ["bar3", "bar2", "bar1"];

export const FEATURE_TYPES: FeatureType[] = ["ruby", "double", "triple", "wildfire"];

export const FEATURES: Record<FeatureType, FeatureDef> = {
  ruby: {
    name: "RUBY SQUARE",
    strips: [strip("PTRPDPRGTPSRDPRTPS"), strip("PPPTRRRSDPPPRRRTDS"), strip("RPSTPDRGPTRPSPDRTP")],
    square: true,
    table: [
      { id: "p7combo", label: "Flaming 7 combo", pay: 30, combo: "purple7", icons: ["purple7"] },
      { id: "p7", label: "3× Flaming 7", pay: 15, of: ["purple7"], icons: ["purple7"] },
      { id: "r7combo", label: "Red 7 combo", pay: 10, combo: "red7", icons: ["red7"] },
      { id: "r7", label: "3× Red 7", pay: 7, of: ["red7"], icons: ["red7"] },
      { id: "any7", label: "Any Seven", pay: 5, of: SEVENS, icons: ["purple7", "red7"] },
      { id: "b3", label: "3× Red Triple BAR", pay: 4, of: ["bar3"], icons: ["bar3"] },
      { id: "b2", label: "3× Green Double BAR", pay: 3, of: ["bar2"], icons: ["bar2"] },
      { id: "b1", label: "3× Blue Single BAR", pay: 2, of: ["bar1"], icons: ["bar1"] },
      { id: "anybar", label: "Any BAR", pay: 1, of: BARS, icons: BARS },
    ],
    rules: [
      "Two paylines: the center line, and the ruby square through the center of reels 1 and 3 and the top and bottom of reel 2.",
      "A line pays when every position on it matches. Both lines can pay on one spin.",
      "A combo fills both lines with the same 7 and pays the combo award instead of the two line awards.",
    ],
  },
  double: {
    name: "DOUBLE",
    strips: [strip("EdPFTEPGERdSFGPBPT"), strip("PTdEFGPSFDERdGTPSE"), strip("FEPdGPSFdRSEGPDTFS")],
    wild: "double",
    factors: [1, 2, 4],
    table: [
      { id: "wild3", label: "3× DOUBLE", pay: 75, wilds: true, icons: ["double"] },
      { id: "f3", label: "Triple Flaming 7", pay: 15, of: ["flaming7x3"], icons: ["flaming7x3"] },
      { id: "f2", label: "Double Flaming 7", pay: 12, of: ["flaming7x2"], icons: ["flaming7x2"] },
      { id: "f1", label: "Single Flaming 7", pay: 10, of: ["purple7"], icons: ["purple7"] },
      { id: "any7", label: "Any Seven", pay: 7, of: SEVENS, icons: ["purple7", "red7"] },
      { id: "gembar", label: "Diamond / Blue BAR", pay: 5, of: ["diamond", "bar1"], needs: ["diamond"], icons: ["diamond", "bar1"] },
      { id: "b1", label: "3× Blue BAR", pay: 3, of: ["bar1"], icons: ["bar1"] },
      { id: "anybar", label: "Any BAR", pay: 2, of: BARS, icons: BARS },
      { id: "any", label: "Any Symbol", pay: 1, any: true, icons: [] },
    ],
    rules: [
      "One center payline. Every spin pays.",
      "DOUBLE substitutes for all symbols. One DOUBLE on the line multiplies the win by 2, two multiply it by 4.",
      "Diamond / Blue BAR pays for any mix of the two with at least one Diamond.",
    ],
  },
  triple: {
    name: "TRIPLE",
    strips: [strip("PStFTBFtEPTERBPDFE"), strip("DtBPFSEPtBFPDRETBF"), strip("FTBtPSEFDBRPtFTEBP")],
    wild: "triple",
    factors: [1, 3, 9],
    table: [
      { id: "wild3", label: "3× TRIPLE", pay: 150, wilds: true, icons: ["triple"] },
      { id: "f3", label: "Triple Flaming 7", pay: 15, of: ["flaming7x3"], icons: ["flaming7x3"] },
      { id: "f2", label: "Double Flaming 7", pay: 10, of: ["flaming7x2"], icons: ["flaming7x2"] },
      { id: "f1", label: "Single Flaming 7", pay: 7, of: ["purple7"], icons: ["purple7"] },
      { id: "any7", label: "Any Seven", pay: 5, of: SEVENS, icons: ["purple7", "red7"] },
      { id: "bell", label: "3× Bell", pay: 4, of: ["bell"], icons: ["bell"] },
      { id: "b1", label: "3× Blue BAR", pay: 3, of: ["bar1"], icons: ["bar1"] },
      { id: "anybar", label: "Any BAR", pay: 2, of: BARS, icons: BARS },
      { id: "any", label: "Any Symbol", pay: 1, any: true, icons: [] },
    ],
    rules: [
      "One center payline. Every spin pays.",
      "TRIPLE substitutes for all symbols. One TRIPLE on the line multiplies the win by 3, two multiply it by 9.",
    ],
  },
  wildfire: {
    name: "WILD FIRE",
    strips: [strip("CTDSPwTDSCDTPSDTJSDT"), strip("TPDSCTwDSTPDSTDSTDPS"), strip("DSPTCDSTwPDTSDCTSPDT")],
    wild: "wildfire",
    factors: [1, 4, 16],
    jackpotSymbol: "wheel",
    table: [
      { id: "jackpot", label: "Jackpot Wheel", pay: 0, jackpot: true, icons: ["wheel"] },
      { id: "wild3", label: "3× WILD FIRE", pay: 180, wilds: true, icons: ["wildfire"] },
      { id: "p7", label: "3× Flaming Purple 7", pay: 10, of: ["purple7"], icons: ["purple7"] },
      { id: "b3", label: "3× Red Triple BAR", pay: 8, of: ["bar3"], icons: ["bar3"] },
      { id: "b2", label: "3× Green Double BAR", pay: 6, of: ["bar2"], icons: ["bar2"] },
      { id: "b1", label: "3× Blue Single BAR", pay: 5, of: ["bar1"], icons: ["bar1"] },
      { id: "c3", label: "3× Cherry", pay: 3, count: ["cherry", 3], icons: ["cherry"] },
      { id: "c2", label: "2× Cherry", pay: 2, count: ["cherry", 2], icons: ["cherry"] },
      { id: "c1", label: "Any One Cherry", pay: 1, count: ["cherry", 1], icons: ["cherry"] },
      { id: "anybar", label: "Any BAR", pay: 1, of: BARS, icons: BARS },
    ],
    rules: [
      "One center payline.",
      "WILD FIRE substitutes for all symbols except the Jackpot Wheel, and needs at least one real symbol to complete a win. One WILD FIRE multiplies the win by 4, two multiply it by 16.",
      "A Jackpot Wheel anywhere in the window starts the JACKPOT GAME: one spin of the wheel, paid on top of any line win.",
    ],
  },
};

/** The Jackpot Wheel's segments in order, x the whole bet. Every segment is equally likely. */
export const JACKPOT_SEGMENTS = [200, 5, 15, 10, 30, 5, 20, 7.5, 50, 5, 15, 10];

export interface FeatureLineWin {
  kind: "center" | "square" | "combo";
  cells: Cell[];
  /** FeatureRule id. */
  rule: string;
  /** x the whole bet, before the wilds. */
  pay: number;
  /** What the wilds on the line multiply it by. */
  factor: number;
  /** Money. */
  amount: number;
}

function ruleMatches(rule: FeatureRule, real: SymbolId[], wilds: number): boolean {
  if (rule.wilds) return real.length === 0;
  if (real.length === 0) return false;
  if (rule.any) return true;
  const { of, needs, count } = rule;
  if (of) return real.every((s) => of.includes(s)) && (!needs || real.some((s) => needs.includes(s)));
  if (count) {
    const found = real.filter((s) => s === count[0]).length;
    return found > 0 && found + wilds === count[1];
  }
  return false; // combo and jackpot: see scoreWindow
}

/** The best paying rule for the symbols on one Fire Reels line, or null. */
export function scoreFeatureLine(type: FeatureType, symbols: SymbolId[]): { rule: string; pay: number; factor: number } | null {
  const { table, wild, factors } = FEATURES[type];
  const real = symbols.filter((s) => s !== wild);
  const wilds = symbols.length - real.length;
  let best: FeatureRule | null = null;
  for (const rule of table) if (rule.pay > (best?.pay ?? 0) && ruleMatches(rule, real, wilds)) best = rule;
  if (!best) return null;
  return { rule: best.id, pay: best.pay, factor: best.wilds || !factors ? 1 : factors[wilds] };
}

export const CENTER_CELLS: Cell[] = [[0, 1], [1, 1], [2, 1]];
export const SQUARE_CELLS: Cell[] = [[0, 1], [1, 0], [2, 1], [1, 2]];

/** What one Fire Reels window (3 reels x 3 rows) pays, the wheel apart. */
export function scoreWindow(type: FeatureType, window: Grid, bet: number): { lines: FeatureLineWin[]; jackpot: boolean } {
  const { square, table, jackpotSymbol } = FEATURES[type];
  const read = (cells: Cell[]) => cells.map(([c, r]) => window[c][r]);
  const lines: FeatureLineWin[] = [];
  const add = (kind: "center" | "square", cells: Cell[]) => {
    const hit = scoreFeatureLine(type, read(cells));
    if (hit) lines.push({ kind, cells, ...hit, amount: toCents(hit.pay * hit.factor * bet) });
  };
  const all: Cell[] = [...CENTER_CELLS, [1, 0], [1, 2]];
  const combo = square ? table.find((r) => r.combo && read(all).every((s) => s === r.combo)) : undefined;
  if (combo) lines.push({ kind: "combo", cells: all, rule: combo.id, pay: combo.pay, factor: 1, amount: toCents(combo.pay * bet) });
  else {
    add("center", CENTER_CELLS);
    if (square) add("square", SQUARE_CELLS);
  }
  return { lines, jackpot: !!jackpotSymbol && window.some((reel) => reel.includes(jackpotSymbol)) };
}

export interface FeatureSpin {
  window: Grid;
  lines: FeatureLineWin[];
  /** The Jackpot Wheel's segment (JACKPOT_SEGMENTS) and what it pays, or null. */
  jackpot: { segment: number; amount: number } | null;
  /** Lines and wheel together. Money. */
  win: number;
}
export interface FeatureRound {
  type: FeatureType;
  spins: FeatureSpin[];
  win: number;
}

/** What a whole feature pays, x its price (BUY_PRICE_X), and how often (of 1000). The first is the least it
 * ever pays: 80% of the price. 20 in 1000 pay 3x to 10x. On average 0.92x: the most a game here may
 * return (with a minimum of 80% it can't be as low as the usual 75% and still have big wins). */
export const FEATURE_PAYS: ReadonlyArray<readonly [timesPrice: number, weight: number]> = [
  [0.8, 861],
  [1, 65],
  [1.2, 30],
  [1.6, 12],
  [2, 12],
  [3, 10],
  [4, 4],
  [5, 2],
  [6, 1],
  [7, 1],
  [8, 1],
  [10, 1],
];
const FEATURE_WEIGHT = FEATURE_PAYS.reduce((sum, [, w]) => sum + w, 0);

/** The least and the most a whole feature pays, x the bet. */
export const featureMinX = (type: FeatureType): number => toCents(BUY_PRICE_X[type] * FEATURE_PAYS[0][0]);
export const featureMaxX = (type: FeatureType): number => toCents(BUY_PRICE_X[type] * FEATURE_PAYS[FEATURE_PAYS.length - 1][0]);

/** What a whole feature pays on average, x its price and x the bet. */
export const FEATURE_RETURN = FEATURE_PAYS.reduce((sum, [x, w]) => sum + x * w, 0) / FEATURE_WEIGHT;
export const featureValueX = (type: FeatureType): number => BUY_PRICE_X[type] * FEATURE_RETURN;

/** Pays are counted in half bets (the wheel has a 7.5). */
const UNITS = 2;
interface FeatureOdds {
  /** Every result of one spin by what it pays: reel stops and wheel segment, as one number. */
  values: Array<{ units: number; chance: number; results: number[] }>;
  /** ways[n][units]: the chance that n spins pay that much together. */
  ways: number[][];
}
const oddsCache: Partial<Record<FeatureType, FeatureOdds>> = {};

function featureOdds(type: FeatureType): FeatureOdds {
  const cached = oddsCache[type];
  if (cached) return cached;
  const { strips, jackpotSymbol } = FEATURES[type];
  const segments = jackpotSymbol ? JACKPOT_SEGMENTS.length : 1;
  const [A, B, C] = strips.map((s) => s.length);
  const byUnits = new Map<number, number[]>();
  for (let stops = 0; stops < A * B * C; stops++) {
    const { lines, jackpot } = scoreWindow(type, windowOf(type, stops), 1);
    const line = lines.reduce((sum, l) => sum + l.pay * l.factor, 0);
    for (let segment = 0; segment < segments; segment++) {
      const units = Math.round((line + (jackpot ? JACKPOT_SEGMENTS[segment] : 0)) * UNITS);
      const list = byUnits.get(units);
      if (list) list.push(stops * segments + segment);
      else byUnits.set(units, [stops * segments + segment]);
    }
  }
  const values = [...byUnits].map(([units, results]) => ({ units, chance: results.length / (A * B * C * segments), results }));
  const most = Math.round(featureMaxX(type) * UNITS);
  const ways: number[][] = [Array.from({ length: most + 1 }, (_, u) => (u === 0 ? 1 : 0))];
  for (let n = 1; n <= FEATURE_SPINS[type]; n++) {
    ways.push(ways[n - 1].map((_, u) => values.reduce((sum, v) => (v.units <= u ? sum + v.chance * ways[n - 1][u - v.units] : sum), 0)));
  }
  return (oddsCache[type] = { values, ways });
}

/** The Fire Reels' window for one number standing for its three stops. */
function windowOf(type: FeatureType, stops: number): Grid {
  const [a, b, c] = FEATURES[type].strips;
  return [windowAt(a, Math.floor(stops / (b.length * c.length))), windowAt(b, Math.floor(stops / c.length) % b.length), windowAt(c, stops % c.length)];
}

/** A whole feature that pays exactly `totalX` x the bet: real windows of its reels, each as likely as it is
 * among all the features that pay that much. */
export function featureRound(type: FeatureType, bet: number, totalX: number, rand: () => number): FeatureRound {
  const { values, ways } = featureOdds(type);
  const segments = FEATURES[type].jackpotSymbol ? JACKPOT_SEGMENTS.length : 1;
  let left = Math.round(totalX * UNITS);
  const spins: FeatureSpin[] = [];
  for (let n = FEATURE_SPINS[type]; n > 0; n--) {
    const possible = values.filter((v) => v.units <= left && ways[n - 1][left - v.units] > 0);
    if (possible.length === 0) throw new Error(`Hot 7: ${type} can't pay ${totalX}x`); // never: every pay is checked
    const chance = (v: (typeof values)[number]) => v.chance * ways[n - 1][left - v.units];
    let at = rand() * possible.reduce((sum, v) => sum + chance(v), 0);
    const value = possible.find((v) => (at -= chance(v)) < 0) ?? possible[possible.length - 1];
    left -= value.units;

    const result = value.results[Math.floor(rand() * value.results.length)];
    const window = windowOf(type, Math.floor(result / segments));
    const { lines, jackpot } = scoreWindow(type, window, bet);
    const segment = result % segments;
    const wheel = jackpot ? { segment, amount: toCents(JACKPOT_SEGMENTS[segment] * bet) } : null;
    spins.push({ window, lines, jackpot: wheel, win: toCents(lines.reduce((s, l) => s + l.amount, 0) + (wheel?.amount ?? 0)) });
  }
  return { type, spins, win: toCents(spins.reduce((s, x) => s + x.win, 0)) };
}

/** Plays a whole feature: what it pays is drawn first (FEATURE_PAYS), then spins that pay it. `rand` gives
 * numbers in [0, 1). */
export function playFeature(type: FeatureType, bet: number, rand: () => number): FeatureRound {
  let at = rand() * FEATURE_WEIGHT;
  const [times] = FEATURE_PAYS.find(([, w]) => (at -= w) < 0) ?? FEATURE_PAYS[0];
  return featureRound(type, bet, toCents(BUY_PRICE_X[type] * times), rand);
}

// --- The admin's settings ----------------------------------------------------------------------------

/** How many of each symbol sit on reels 1-5. `feature`: each reel's own feature symbol (REEL_FEATURES). */
export type CountId = PaySymbol | "feature";
export type ReelCounts = Record<CountId, number[]>;
export const COUNT_IDS: CountId[] = [...PAY_SYMBOLS, "feature"];

export interface Hot7RtpConfig {
  targetRtpPercent: number;
  reelCounts: ReelCounts;
}

const PAY_COUNTS: Record<PaySymbol, number[]> = {
  purple7: [8, 8, 8, 7, 8],
  red7: [8, 7, 7, 6, 8],
  bar3: [14, 8, 10, 11, 12],
  bar2: [7, 7, 8, 8, 7],
  bell: [6, 7, 5, 7, 6],
  diamond: [3, 6, 6, 5, 4],
  bar1: [3, 6, 5, 5, 4],
};

/** Table 1: the delivered game's reels with a second feature symbol on each, so the Fire Reels start about
 * once in 75 spins of the reels instead of once in 500. */
export const BASE_REEL_COUNTS: ReelCounts = { ...PAY_COUNTS, feature: [2, 2, 2, 2, 2] };
/** Table 2: the delivered game's reels. More of what they return is line wins; the Fire Reels are rare. */
export const MORE_WINS_REEL_COUNTS: ReelCounts = { ...PAY_COUNTS, feature: [1, 1, 1, 1, 1] };

export const MAX_SYMBOL_COUNT = 40;
export const MAX_FEATURE_COUNT = 5;

export const reelSize = (counts: ReelCounts, reel: number): number => COUNT_IDS.reduce((sum, id) => sum + counts[id][reel], 0);

export const cloneCounts = (counts: ReelCounts): ReelCounts => Object.fromEntries(COUNT_IDS.map((id) => [id, [...counts[id]]])) as ReelCounts;

export const countName = (id: CountId): string => (id === "feature" ? "Feature symbol" : SYMBOL_NAMES[id]);

/** What's wrong with the reels, or null. */
export function reelCountsProblem(v: unknown): string | null {
  if (!v || typeof v !== "object") return "The reels are missing";
  const counts = v as Record<string, unknown>;
  for (const id of COUNT_IDS) {
    const row = counts[id];
    const max = id === "feature" ? MAX_FEATURE_COUNT : MAX_SYMBOL_COUNT;
    if (!Array.isArray(row) || row.length !== REELS) return `${countName(id)} needs a number for each of the 5 reels`;
    if (!row.every((n) => Number.isInteger(n) && n >= 0 && n <= max)) return `${countName(id)}: use whole numbers from 0 to ${max}`;
  }
  const ok = counts as ReelCounts;
  for (let reel = 0; reel < REELS; reel++) {
    // fewer than this and a losing spin may not exist
    if (PAY_SYMBOLS.filter((id) => ok[id][reel] > 0).length < 4) return `Reel ${reel + 1} needs at least 4 different symbols`;
    // closer together and two could be in view on one reel
    if (reelSize(ok, reel) < ok.feature[reel] * ROWS) return `Reel ${reel + 1} needs at least ${ok.feature[reel] * ROWS} positions for its feature symbols`;
  }
  return null;
}

export function isValidConfig(v: unknown): v is Hot7RtpConfig {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  return typeof c.targetRtpPercent === "number" && Number.isFinite(c.targetRtpPercent) && reelCountsProblem(c.reelCounts) === null;
}

// --- Reels -------------------------------------------------------------------------------------------

/** Lays one reel out evenly: the paying symbols by smooth weighted round-robin, then its feature symbols
 * at equal distances (never two in view). The same counts always give the same reel. */
export function buildStrip(counts: ReelCounts, reel: number): SymbolId[] {
  const entries = PAY_SYMBOLS.map((id) => ({ id, n: counts[id][reel], current: 0 })).filter((e) => e.n > 0);
  const paying = entries.reduce((sum, e) => sum + e.n, 0);
  const size = reelSize(counts, reel);
  const features = counts.feature[reel];
  const featureStops = new Set(Array.from({ length: features }, (_, i) => Math.floor((i * size) / features)));
  return Array.from({ length: size }, (_, stop): SymbolId => {
    if (featureStops.has(stop)) return REEL_FEATURES[reel];
    let best = entries[0];
    for (const e of entries) {
      e.current += e.n;
      if (e.current > best.current) best = e;
    }
    best.current -= paying;
    return best.id;
  });
}

export const buildStrips = (counts: ReelCounts): SymbolId[][] => Array.from({ length: REELS }, (_, reel) => buildStrip(counts, reel));

/** What the lines alone return on the reels, %, exactly: every line has the same odds. */
export function linesRtpPercent(counts: ReelCounts): number {
  let line = 0;
  for (const id of PAY_SYMBOLS) {
    const p = Array.from({ length: REELS }, (_, r) => counts[id][r] / reelSize(counts, r));
    const [x3, x4, x5] = PAYS[id];
    line += p[0] * p[1] * p[2] * ((1 - p[3]) * x3 + p[3] * ((1 - p[4]) * x4 + p[4] * x5));
  }
  return line * LINES.length * 100;
}

/** How often the reels start the Fire Reels (0-1) and what that returns (%), exactly: every set of reels
 * that can show a feature symbol together is tried. */
export function reelsFeatures(counts: ReelCounts): { chance: number; rtpPercent: number } {
  const seen = Array.from({ length: REELS }, (_, r) => (counts.feature[r] * ROWS) / reelSize(counts, r));
  let chance = 0;
  let value = 0;
  for (let set = 0; set < 1 << REELS; set++) {
    const reels = REEL_FEATURES.map((_, r) => r).filter((r) => (set >> r) & 1);
    if (reels.length < TRIGGER_COUNT) continue;
    const p = seen.reduce((acc, s, r) => acc * ((set >> r) & 1 ? s : 1 - s), 1);
    const types = reels.map((r) => FEATURE_OF[REEL_FEATURES[r]]).filter((t): t is FeatureType => t !== null);
    chance += p;
    value += (p * types.reduce((sum, t) => sum + featureValueX(t), 0)) / types.length;
  }
  return { chance, rtpPercent: value * 100 };
}

/** What the reels return by themselves, %. */
export const reelsRtpPercent = (counts: ReelCounts): number => linesRtpPercent(counts) + reelsFeatures(counts).rtpPercent;

/** The share of the reels' spins with a winning line (0-1), exactly: every stop of reels 1-3 is tried. */
export function reelsHitRate(counts: ReelCounts): number {
  const starts = new Set(LINES.map((l) => l[0] * 9 + l[1] * 3 + l[2]));
  const windows = buildStrips(counts).slice(0, 3).map((s) => s.map((_, stop) => windowAt(s, stop)));
  let hits = 0;
  for (const a of windows[0])
    for (const b of windows[1])
      for (const c of windows[2]) {
        const hit = a.some((id, r1) => id in PAYS && b.some((x, r2) => x === id && c.some((y, r3) => y === id && starts.has(r1 * 9 + r2 * 3 + r3))));
        if (hit) hits++;
      }
  return hits / (windows[0].length * windows[1].length * windows[2].length);
}

/** The share of spins played on the reels (the others lose), so the game returns the target. */
export const playShare = (config: Hot7RtpConfig): number => Math.min(1, config.targetRtpPercent / reelsRtpPercent(config.reelCounts));
export const canReachTarget = (config: Hot7RtpConfig): boolean => reelsRtpPercent(config.reelCounts) >= config.targetRtpPercent;
/** What the game returns with this config, %. */
export const rtpPercentOf = (config: Hot7RtpConfig): number => reelsRtpPercent(config.reelCounts) * playShare(config);

// --- A spin ------------------------------------------------------------------------------------------

export interface LineWin {
  /** 1-based line number, as on the info screen. */
  line: number;
  symbol: PaySymbol;
  /** Reels in a row from reel 1 (3-5). */
  count: number;
  /** Money. */
  amount: number;
  cells: Cell[];
}

export const toCents = (amount: number): number => Math.round(amount * 100) / 100;

/** The three symbols in view when the reel stops at `stop` (the top row). */
export const windowAt = (reel: readonly SymbolId[], stop: number): SymbolId[] => Array.from({ length: ROWS }, (_, row) => reel[(stop + row) % reel.length]);

/** Spins some reels. `rand` gives numbers in [0, 1). */
export const spinGrid = (strips: readonly SymbolId[][], rand: () => number): Grid => strips.map((s) => windowAt(s, Math.floor(rand() * s.length)));

/** Every winning line (biggest first) and their total, for a whole bet of `bet`. */
export function scoreGrid(grid: Grid, bet: number): { wins: LineWin[]; lineWin: number } {
  const wins: LineWin[] = [];
  LINES.forEach((rows, i) => {
    const symbol = grid[0][rows[0]] as PaySymbol;
    if (!(symbol in PAYS)) return; // a feature symbol
    let count = 1;
    while (count < REELS && grid[count][rows[count]] === symbol) count++;
    if (count < 3) return;
    wins.push({ line: i + 1, symbol, count, amount: toCents(PAYS[symbol][count - 3] * bet), cells: rows.slice(0, count).map((row, reel): Cell => [reel, row]) });
  });
  wins.sort((a, b) => b.amount - a.amount || a.line - b.line);
  return { wins, lineWin: toCents(wins.reduce((sum, w) => sum + w.amount, 0)) };
}

/** The feature symbols in view, left to right. */
export function featureCells(grid: Grid): Cell[] {
  return grid.flatMap((column, reel): Cell[] => {
    const row = column.findIndex(isFeatureSymbol);
    return row < 0 ? [] : [[reel, row]];
  });
}

/** The Fire Reels these reels start: which feature symbols, and the features they pick from. Or null. */
export function findTrigger(grid: Grid): { cells: Cell[]; types: FeatureType[] } | null {
  const cells = featureCells(grid);
  if (cells.length < TRIGGER_COUNT) return null;
  const types = cells.map(([reel, row]) => FEATURE_OF[grid[reel][row] as FeatureSymbol]).filter((t): t is FeatureType => t !== null);
  return { cells, types };
}

/** A losing grid that always works, whatever the reels. */
export const SAFE_LOSS: Grid = [
  ["bar3", "red7", "bar2"],
  ["bell", "diamond", "bar1"],
  ["red7", "bar3", "purple7"],
  ["bar2", "bell", "bar3"],
  ["purple7", "bar1", "red7"],
];
const LOSS_TRIES = 200;

/** A spin of the reels that pays nothing and starts nothing. */
export function losingGrid(strips: readonly SymbolId[][], rand: () => number): Grid {
  for (let i = 0; i < LOSS_TRIES; i++) {
    const grid = spinGrid(strips, rand);
    if (findTrigger(grid) === null && scoreGrid(grid, 1).wins.length === 0) return grid;
  }
  return SAFE_LOSS.map((column) => [...column]);
}

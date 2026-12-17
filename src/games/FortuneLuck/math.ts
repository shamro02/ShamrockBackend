/**
 * Fortune Luck: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/FortuneLuck/): change both together.
 */
import { DEFAULT_SLOT_TARGET_RTP_PERCENT, isTargetRtpInBand } from "../shared/rtpRules";

export type PaySymbol = "TOP1" | "TOP2" | "TOP3" | "TOP4" | "TOP5" | "A" | "K" | "Q";

export type CoinSymbol = "RED" | "GOLD" | "GREEN";

export type CVSymbol = PaySymbol | "WILD" | CoinSymbol | "PLUS" | "BLANK";

/** A row of the symbol weight table. */
export type TierKey = PaySymbol | "WILD";

export type JackpotKey = "MINI" | "MINOR" | "MAJOR" | "GRAND";

export interface Cell {
  symbol: CVSymbol;
  /** A coin's points (x of the bet); 0 for every other symbol. */
  value: number;
}

/** grid[reel][row] — row 0 = TOP. */
export type Grid = Cell[][];

export const REEL_COUNT = 5;

export const ROW_COUNT = 3;

/** The whole bet in pay units (the paytable is written in these). */
export const UNITS_PER_BET = 50;

/** 0-indexed reels WILD can land on (reels 2-4). */
export const WILD_REELS = [1, 2, 3];

const MAX_FREE_SPINS_PER_ROUND = 200;

const MAX_VAULT_SPINS = 60;

export const PAY_SYMBOLS: PaySymbol[] = ["TOP1", "TOP2", "TOP3", "TOP4", "TOP5", "A", "K", "Q"];

export const JACKPOT_KEYS: JackpotKey[] = ["GRAND", "MAJOR", "MINOR", "MINI"];

export const isCoin = (s: CVSymbol): s is CoinSymbol => s === "RED" || s === "GOLD" || s === "GREEN";

export interface PayRow {
  x3: number;
  x4: number;
  x5: number;
}

export interface CoinValue {
  /** x of the bet (may be a fraction, e.g. 0.5). */
  value: number;
  weight: number;
}

export interface JackpotTier {
  key: JackpotKey;
  /** x of the bet. */
  x: number;
  /** Draw weight when the Vault Pick starts. */
  weight: number;
  /** Smallest bet (money) that unlocks this jackpot. 0 = always unlocked. */
  unlockBet: number;
}

export interface FortuneLuckRtpConfig {
  targetRtpPercent: number;
  /** Draw weights of the pay symbols and WILD (WILD only on reels 2-4). */
  tiers: { key: TierKey; frequencyPercent: number }[];
  /** Pays in units (UNITS_PER_BET = the whole bet), per way. */
  payouts: Record<PaySymbol, PayRow>;
  /** Chance (0-100) a position repeats the symbol above it (stacks, like a reel strip's runs). */
  stackPercent: number;
  redCoin: {
    /** Each position's chance (0-100) of a red coin in the base game. */
    chancePercent: number;
    values: CoinValue[];
    /** Red coins that start the Bonus Choice. */
    triggerCount: number;
  };
  bonusGame: {
    /** Chance (0-100) a spin showing at least one WILD starts the Vault Pick. */
    chancePercent: number;
    tiers: JackpotTier[];
  };
  freeGame: {
    spins: number;
    /** Each position's chance (0-100) of a gold coin. */
    goldChancePercent: number;
    goldValues: CoinValue[];
    /** Gold coins in one spin that add spins, and how many. */
    retriggerCount: number;
    retriggerSpins: number;
    /** Chance (0-100) per free spin of the Full Board Bonus. */
    fullReelChancePercent: number;
    fullReelX: number;
  };
  vaultLock: {
    spins: number;
    /** Chances (0-100) for an open position, each spin. */
    redChancePercent: number;
    goldChancePercent: number;
    greenChancePercent: number;
    plusChancePercent: number;
    redValues: CoinValue[];
    goldValues: CoinValue[];
    greenValues: CoinValue[];
    /** Paid once when every position shows a coin on the same spin. */
    fullReelX: number;
    /** Green coins collect again on every spin (default: only the spin they land). */
    greenCollectsEverySpin: boolean;
  };
  /** Buy Feature price, x of the bet (0 = no Buy Feature). */
  buyFeatureX: number;
  /** Share (%) of spins whose only win is a ways win that are turned into a losing board — the RTP
   * knob "Solve for target" moves. Coins and WILDs stay where they landed. */
  forcedLossPercent?: number;
}

/** Pays per way, in units (50 = the whole bet). */
const DEFAULT_PAYOUTS: Record<PaySymbol, PayRow> = {
  TOP1: { x3: 25, x4: 100, x5: 500 },
  TOP2: { x3: 20, x4: 75, x5: 300 },
  TOP3: { x3: 15, x4: 50, x5: 200 },
  TOP4: { x3: 12, x4: 40, x5: 150 },
  TOP5: { x3: 10, x4: 30, x5: 100 },
  A: { x3: 6, x4: 15, x5: 40 },
  K: { x3: 5, x4: 12, x5: 30 },
  Q: { x3: 5, x4: 10, x5: 25 },
};

const DEFAULT_TIERS: { key: TierKey; frequencyPercent: number }[] = [
  { key: "TOP1", frequencyPercent: 3 },
  { key: "TOP2", frequencyPercent: 4 },
  { key: "TOP3", frequencyPercent: 6 },
  { key: "TOP4", frequencyPercent: 7 },
  { key: "TOP5", frequencyPercent: 8 },
  { key: "A", frequencyPercent: 18 },
  { key: "K", frequencyPercent: 21 },
  { key: "Q", frequencyPercent: 25 },
  { key: "WILD", frequencyPercent: 8 },
];

const RED_VALUES: CoinValue[] = [
  { value: 0.5, weight: 40 },
  { value: 1, weight: 30 },
  { value: 2, weight: 15 },
  { value: 3, weight: 8 },
  { value: 5, weight: 5 },
  { value: 10, weight: 2 },
];

export function defaultConfig(targetRtpPercent: number): FortuneLuckRtpConfig {
  return cloneConfig({
    targetRtpPercent,
    tiers: DEFAULT_TIERS,
    payouts: DEFAULT_PAYOUTS,
    stackPercent: 35,
    redCoin: { chancePercent: 11.5, values: RED_VALUES, triggerCount: 6 },
    bonusGame: {
      chancePercent: 0.8,
      tiers: [
        { key: "GRAND", x: 500, weight: 1, unlockBet: 5 },
        { key: "MAJOR", x: 100, weight: 6, unlockBet: 2 },
        { key: "MINOR", x: 25, weight: 30, unlockBet: 0.5 },
        { key: "MINI", x: 10, weight: 63, unlockBet: 0 },
      ],
    },
    freeGame: {
      spins: 8,
      goldChancePercent: 8.4,
      goldValues: [
        { value: 0.5, weight: 40 },
        { value: 1, weight: 30 },
        { value: 2, weight: 16 },
        { value: 5, weight: 9 },
        { value: 10, weight: 4 },
        { value: 25, weight: 1 },
      ],
      retriggerCount: 3,
      retriggerSpins: 2,
      fullReelChancePercent: 0.05,
      fullReelX: 500,
    },
    vaultLock: {
      spins: 6,
      redChancePercent: 13,
      goldChancePercent: 2.2,
      greenChancePercent: 0.9,
      plusChancePercent: 1.2,
      redValues: RED_VALUES,
      goldValues: [
        { value: 1, weight: 50 },
        { value: 2, weight: 30 },
        { value: 5, weight: 15 },
        { value: 10, weight: 5 },
      ],
      greenValues: [
        { value: 2, weight: 50 },
        { value: 5, weight: 35 },
        { value: 10, weight: 15 },
      ],
      fullReelX: 250,
      greenCollectsEverySpin: false,
    },
    buyFeatureX: 50,
    forcedLossPercent: 20.5,
  });
}

const cloneValues = (v: CoinValue[]) => v.map((x) => ({ ...x }));

export function cloneConfig(c: FortuneLuckRtpConfig): FortuneLuckRtpConfig {
  return {
    targetRtpPercent: c.targetRtpPercent,
    tiers: c.tiers.map((t) => ({ ...t })),
    payouts: Object.fromEntries(PAY_SYMBOLS.map((k) => [k, { ...c.payouts[k] }])) as FortuneLuckRtpConfig["payouts"],
    stackPercent: c.stackPercent,
    redCoin: { ...c.redCoin, values: cloneValues(c.redCoin.values) },
    bonusGame: { ...c.bonusGame, tiers: c.bonusGame.tiers.map((t) => ({ ...t })) },
    freeGame: { ...c.freeGame, goldValues: cloneValues(c.freeGame.goldValues) },
    vaultLock: {
      ...c.vaultLock,
      redValues: cloneValues(c.vaultLock.redValues),
      goldValues: cloneValues(c.vaultLock.goldValues),
      greenValues: cloneValues(c.vaultLock.greenValues),
    },
    buyFeatureX: c.buyFeatureX,
    ...(typeof c.forcedLossPercent === "number" ? { forcedLossPercent: c.forcedLossPercent } : {}),
  };
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

const isWhole = (v: unknown): v is number => isNum(v) && Number.isInteger(v);

const isPct = (v: unknown, max = 100): v is number => isNum(v) && v <= max;

const valuesOk = (v: unknown): v is CoinValue[] =>
  Array.isArray(v) && v.length > 0 && v.every((x) => x && isNum(x.value) && x.value > 0 && isNum(x.weight)) && v.some((x) => x.weight > 0);

export function isValidConfig(value: unknown): value is FortuneLuckRtpConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<FortuneLuckRtpConfig>;
  if (!isNum(v.targetRtpPercent) || !Array.isArray(v.tiers) || !v.payouts || !v.redCoin || !v.bonusGame || !v.freeGame || !v.vaultLock) return false;
  const tiersOk =
    PAY_SYMBOLS.every((s) => v.tiers!.some((t) => t && t.key === s && isNum(t.frequencyPercent))) &&
    v.tiers.every((t) => t && (t.key === "WILD" || PAY_SYMBOLS.includes(t.key as PaySymbol)) && isNum(t.frequencyPercent)) &&
    v.tiers.reduce((sum, t) => sum + t.frequencyPercent, 0) > 0;
  const paysOk = PAY_SYMBOLS.every((k) => {
    const p = v.payouts![k];
    return !!p && isWhole(p.x3) && isWhole(p.x4) && isWhole(p.x5);
  });
  const r = v.redCoin;
  const redOk = isPct(r.chancePercent, 60) && valuesOk(r.values) && isWhole(r.triggerCount) && r.triggerCount >= 3 && r.triggerCount <= 15;
  const b = v.bonusGame;
  const bonusOk =
    isPct(b.chancePercent) &&
    Array.isArray(b.tiers) &&
    JACKPOT_KEYS.every((k) => b.tiers.some((t) => t && t.key === k)) &&
    b.tiers.every((t) => t && isNum(t.x) && isNum(t.weight) && isNum(t.unlockBet)) &&
    b.tiers.some((t) => t.weight > 0);
  const f = v.freeGame;
  const freeOk =
    isWhole(f.spins) &&
    f.spins >= 1 &&
    isPct(f.goldChancePercent, 60) &&
    valuesOk(f.goldValues) &&
    isWhole(f.retriggerCount) &&
    f.retriggerCount >= 1 &&
    isWhole(f.retriggerSpins) &&
    isPct(f.fullReelChancePercent) &&
    isNum(f.fullReelX);
  const l = v.vaultLock;
  const vaultOk =
    isWhole(l.spins) &&
    l.spins >= 1 &&
    isNum(l.redChancePercent) &&
    isNum(l.goldChancePercent) &&
    isNum(l.greenChancePercent) &&
    isNum(l.plusChancePercent) &&
    l.redChancePercent + l.goldChancePercent + l.greenChancePercent + l.plusChancePercent <= 100 &&
    valuesOk(l.redValues) &&
    valuesOk(l.goldValues) &&
    valuesOk(l.greenValues) &&
    isNum(l.fullReelX) &&
    typeof l.greenCollectsEverySpin === "boolean";
  const lossOk = v.forcedLossPercent === undefined || isPct(v.forcedLossPercent);
  const stackOk = isPct(v.stackPercent, 95);
  return tiersOk && paysOk && stackOk && redOk && bonusOk && freeOk && vaultOk && isNum(v.buyFeatureX) && lossOk;
}

export interface WayWin {
  symbol: PaySymbol;
  count: 3 | 4 | 5;
  ways: number;
  /** x of the whole bet. */
  winX: number;
  positions: [number, number][];
}

export interface SpinEvaluation {
  wayWins: WayWin[];
  /** Sum of the ways wins, x of the bet. */
  waysX: number;
  redPositions: [number, number][];
  /** Sum of the red coins' points. */
  redSum: number;
  hasWild: boolean;
}

export function evaluate(grid: Grid, config: FortuneLuckRtpConfig): SpinEvaluation {
  const wayWins: WayWin[] = [];
  for (const symbol of PAY_SYMBOLS) {
    let ways = 1;
    let count = 0;
    const positions: [number, number][] = [];
    for (let reel = 0; reel < REEL_COUNT; reel++) {
      let hits = 0;
      grid[reel].forEach((cell, row) => {
        if (cell.symbol === symbol || (cell.symbol === "WILD" && reel > 0)) {
          hits++;
          positions.push([reel, row]);
        }
      });
      if (hits === 0) break;
      ways *= hits;
      count++;
    }
    if (count < 3) continue;
    // reel 1 must hold the symbol itself (WILD never lands there)
    const pay = config.payouts[symbol][`x${count as 3 | 4 | 5}`];
    if (!(pay > 0)) continue;
    wayWins.push({
      symbol,
      count: count as 3 | 4 | 5,
      ways,
      winX: (pay * ways) / UNITS_PER_BET,
      positions: positions.filter(([reel]) => reel < count),
    });
  }
  const redPositions: [number, number][] = [];
  let redSum = 0;
  let hasWild = false;
  grid.forEach((reel, r) =>
    reel.forEach((cell, row) => {
      if (cell.symbol === "RED") {
        redPositions.push([r, row]);
        redSum += cell.value;
      } else if (cell.symbol === "WILD") hasWild = true;
    })
  );
  return { wayWins, waysX: wayWins.reduce((s, w) => s + w.winX, 0), redPositions, redSum: round6(redSum), hasWild };
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

export type Rng = () => number;

function weighted<T extends { weight: number }>(items: T[], rng: Rng): T {
  const total = items.reduce((s, t) => s + t.weight, 0);
  let roll = rng() * total;
  for (const item of items) {
    roll -= item.weight;
    if (roll < 0) return item;
  }
  return items[items.length - 1];
}

export const drawValue = (values: CoinValue[], rng: Rng): number => weighted(values, rng).value;

function drawSymbol(config: FortuneLuckRtpConfig, reel: number, rng: Rng): Cell {
  const tiers = WILD_REELS.includes(reel) ? config.tiers : config.tiers.filter((t) => t.key !== "WILD");
  const pick = weighted(
    tiers.map((t) => ({ key: t.key, weight: t.frequencyPercent })),
    rng
  );
  return { symbol: pick.key, value: 0 };
}

/** The next symbol down a reel: `stackPercent` of the time the one above it again. */
function stacked(config: FortuneLuckRtpConfig, column: Cell[], reel: number, rng: Rng): Cell {
  const above = column[column.length - 1];
  if (above && !isCoin(above.symbol) && rng() * 100 < config.stackPercent) return { symbol: above.symbol, value: 0 };
  return drawSymbol(config, reel, rng);
}

/** A base game board: red coins at `chancePercent` per position, the rest symbols. */
export function drawBaseGrid(config: FortuneLuckRtpConfig, rng: Rng): Grid {
  const grid: Grid = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const column: Cell[] = [];
    for (let row = 0; row < ROW_COUNT; row++) {
      column.push(
        rng() * 100 < config.redCoin.chancePercent ? { symbol: "RED", value: drawValue(config.redCoin.values, rng) } : stacked(config, column, reel, rng)
      );
    }
    grid.push(column);
  }
  return grid;
}

/** A Free Spins board: gold coins at their chance, the rest symbols (no red coins). */
export function drawFreeGrid(config: FortuneLuckRtpConfig, rng: Rng, goldChancePercent = config.freeGame.goldChancePercent): Grid {
  const grid: Grid = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const column: Cell[] = [];
    for (let row = 0; row < ROW_COUNT; row++) {
      column.push(rng() * 100 < goldChancePercent ? { symbol: "GOLD", value: drawValue(config.freeGame.goldValues, rng) } : stacked(config, column, reel, rng));
    }
    grid.push(column);
  }
  return grid;
}

/** forcedLossPercent: a board that wins (ways, or enough red coins for the Bonus Choice) is,
 * that share of the time, redrawn as a losing board: pay symbols are drawn again and red coins past
 * one short of the trigger turn into symbols. WILDs stay where they landed, so the Vault Pick chance
 * never changes. */
export function withForcedLoss(grid: Grid, config: FortuneLuckRtpConfig, rng: Rng): Grid {
  const pct = config.forcedLossPercent ?? 0;
  if (!(pct > 0)) return grid;
  const ev = evaluate(grid, config);
  const triggers = ev.redPositions.length >= config.redCoin.triggerCount;
  if (ev.wayWins.length === 0 && !triggers) return grid;
  if (rng() * 100 >= pct) return grid;
  let base = grid;
  if (triggers) {
    const drop = new Set(
      [...ev.redPositions]
        .sort(() => rng() - 0.5)
        .slice(0, ev.redPositions.length - (config.redCoin.triggerCount - 1))
        .map(([r, row]) => `${r},${row}`)
    );
    base = grid.map((reel, r) => reel.map((cell, row): Cell => (drop.has(`${r},${row}`) ? drawNonWild(config, r, rng) : cell)));
  }
  for (let attempt = 0; attempt < 40; attempt++) {
    const next: Grid = base.map((reel, r) => reel.map((cell): Cell => (PAY_SYMBOLS.includes(cell.symbol as PaySymbol) ? drawNonWild(config, r, rng) : cell)));
    if (evaluate(next, config).wayWins.length === 0) return next;
  }
  return base;
}

function drawNonWild(config: FortuneLuckRtpConfig, reel: number, rng: Rng): Cell {
  const pick = weighted(
    config.tiers.filter((t) => t.key !== "WILD").map((t) => ({ key: t.key, weight: t.frequencyPercent })),
    rng
  );
  void reel;
  return { symbol: pick.key, value: 0 };
}

/** A board with no ways win at all (used by reward rounds), coins kept. */
export function withNoWayWin(grid: Grid, config: FortuneLuckRtpConfig, rng: Rng): Grid | null {
  if (evaluate(grid, config).wayWins.length === 0) return grid;
  for (let attempt = 0; attempt < 60; attempt++) {
    const next: Grid = grid.map((reel, r) => reel.map((cell): Cell => (isCoin(cell.symbol) ? cell : drawNonWild(config, r, rng))));
    if (evaluate(next, config).wayWins.length === 0) return next;
  }
  return null;
}

export interface BonusGamePlan {
  /** The jackpot whose 3rd tile is picked. */
  tier: JackpotKey;
  /** x of the bet (0 when the bet hasn't unlocked it). */
  winX: number;
  /** x of the bet the jackpot would pay unlocked. */
  tierX: number;
  unlocked: boolean;
  /** What each pick reveals, in pick order: the 3rd `tier` comes last. */
  reveals: JackpotKey[];
}

export const isJackpotUnlocked = (tier: JackpotTier, bet: number) => bet + 1e-9 >= tier.unlockBet;

export function planBonusGame(config: FortuneLuckRtpConfig, bet: number, rng: Rng): BonusGamePlan {
  const tierRow = weighted(config.bonusGame.tiers, rng);
  const unlocked = isJackpotUnlocked(tierRow, bet);
  // Every other jackpot shows 0-2 times before the winner's 3rd tile.
  const reveals: JackpotKey[] = [tierRow.key, tierRow.key];
  for (const k of JACKPOT_KEYS) if (k !== tierRow.key) for (let i = Math.floor(rng() * 3); i > 0; i--) reveals.push(k);
  for (let i = reveals.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [reveals[i], reveals[j]] = [reveals[j], reveals[i]];
  }
  reveals.push(tierRow.key);
  return { tier: tierRow.key, winX: unlocked ? tierRow.x : 0, tierX: tierRow.x, unlocked, reveals };
}

export interface FreeSpinPlan {
  grid: Grid;
  wayWins: WayWin[];
  waysX: number;
  /** This spin's gold coin points (added to the pot, paid at the end). */
  goldX: number;
  /** Full Board Bonus paid on this spin, x of the bet (0 if none). */
  fullReelX: number;
  /** What this spin pays now: ways + Full Board Bonus. */
  winX: number;
  addedSpins: number;
  /** The gold pot after this spin. */
  potAfterX: number;
}

export interface FreeGamePlan {
  kind: "free";
  spins: FreeSpinPlan[];
  /** Gold coin points paid at the end. */
  potX: number;
  /** Everything the feature pays, x of the bet. */
  totalX: number;
}

export function planFreeGame(config: FortuneLuckRtpConfig, rng: Rng): FreeGamePlan {
  const fg = config.freeGame;
  let remaining = fg.spins;
  let pot = 0;
  let total = 0;
  const spins: FreeSpinPlan[] = [];
  while (remaining > 0 && spins.length < MAX_FREE_SPINS_PER_ROUND) {
    remaining--;
    const grid = withForcedLoss(drawFreeGrid(config, rng), config, rng);
    const ev = evaluate(grid, config);
    let golds = 0;
    let goldX = 0;
    grid.forEach((reel) =>
      reel.forEach((c) => {
        if (c.symbol === "GOLD") {
          golds++;
          goldX += c.value;
        }
      })
    );
    goldX = round6(goldX);
    const fullReelX = rng() * 100 < fg.fullReelChancePercent ? fg.fullReelX : 0;
    const addedSpins = golds >= fg.retriggerCount ? fg.retriggerSpins : 0;
    pot = round6(pot + goldX);
    const winX = ev.waysX + fullReelX;
    total += winX;
    spins.push({ grid, wayWins: ev.wayWins, waysX: ev.waysX, goldX, fullReelX, winX, addedSpins, potAfterX: pot });
    remaining += addedSpins;
  }
  return { kind: "free", spins, potX: pot, totalX: total + pot };
}

export interface Collection {
  /** The collecting coin. */
  at: [number, number];
  /** Points it gained this spin. */
  gainX: number;
  /** The coins that hit it, with the points each gives. */
  from: { at: [number, number]; x: number }[];
}

export interface VaultSpinPlan {
  /** The board as it lands (coin values before this spin's collecting). */
  grid: Grid;
  /** The board after collecting (sticky coins carry their new points). */
  after: Grid;
  /** Positions held from earlier spins (they don't spin). */
  held: boolean[][];
  collections: Collection[];
  addedSpins: number;
  /** Full Board Bonus paid on this spin (x of the bet), 0 if none. */
  fullReelX: number;
  /** The gold and green coins' points after this spin (a red coin pays only through them). */
  stickyX: number;
}

export interface VaultLockPlan {
  kind: "vault";
  spins: VaultSpinPlan[];
  /** Sticky coins' points at the end. */
  stickyX: number;
  fullReelX: number;
  totalX: number;
}

const BLANK: Cell = { symbol: "BLANK", value: 0 };

const cloneGrid = (g: Grid): Grid => g.map((reel) => reel.map((c) => ({ ...c })));

export function planVaultLock(config: FortuneLuckRtpConfig, rng: Rng): VaultLockPlan {
  const lf = config.vaultLock;
  /** Sticky coins on the board (null = open). */
  const board: (Cell | null)[][] = Array.from({ length: REEL_COUNT }, () => Array.from({ length: ROW_COUNT }, () => null));
  let remaining = lf.spins;
  let fullReelPaid = 0;
  const spins: VaultSpinPlan[] = [];
  while (remaining > 0 && spins.length < MAX_VAULT_SPINS) {
    remaining--;
    const held = board.map((reel) => reel.map((c) => c !== null));
    const grid: Grid = board.map((reel) =>
      reel.map((c): Cell => {
        if (c) return { ...c };
        const roll = rng() * 100;
        if (roll < lf.redChancePercent) return { symbol: "RED", value: drawValue(lf.redValues, rng) };
        if (roll < lf.redChancePercent + lf.goldChancePercent) return { symbol: "GOLD", value: drawValue(lf.goldValues, rng) };
        if (roll < lf.redChancePercent + lf.goldChancePercent + lf.greenChancePercent) return { symbol: "GREEN", value: drawValue(lf.greenValues, rng) };
        if (roll < lf.redChancePercent + lf.goldChancePercent + lf.greenChancePercent + lf.plusChancePercent) return { symbol: "PLUS", value: 0 };
        return BLANK;
      })
    );
    const after = cloneGrid(grid);
    const collections: Collection[] = [];
    const cells = (sym: CVSymbol) => {
      const out: [number, number][] = [];
      after.forEach((reel, r) => reel.forEach((c, row) => c.symbol === sym && out.push([r, row])));
      return out;
    };
    const collect = (at: [number, number], sources: [number, number][]) => {
      if (sources.length === 0) return;
      const from = sources.map(([r, row]) => ({ at: [r, row] as [number, number], x: after[r][row].value }));
      const gainX = round6(from.reduce((s, f) => s + f.x, 0));
      const cell = after[at[0]][at[1]];
      cell.value = round6(cell.value + gainX);
      collections.push({ at, gainX, from });
    };
    const isNew = ([r, row]: [number, number]) => !held[r][row];
    const reds = cells("RED");
    const newReds = reds.filter(isNew);
    // A gold coin landing collects every red coin on the board; one already there, the new reds.
    for (const at of cells("GOLD")) collect(at, isNew(at) ? reds : newReds);
    // A green coin landing collects every other coin (with greenCollectsEverySpin: again each spin,
    // of the reds only the new ones).
    for (const at of cells("GREEN").filter((p) => lf.greenCollectsEverySpin || isNew(p))) {
      const others = [...cells("GOLD"), ...cells("GREEN")].filter(([r, row]) => !(r === at[0] && row === at[1]));
      collect(at, [...(isNew(at) ? reds : newReds), ...others]);
    }
    const addedSpins = cells("PLUS").length;
    remaining += addedSpins;
    // Every coin sticks.
    after.forEach((reel, r) => reel.forEach((c, row) => (isCoin(c.symbol) ? (board[r][row] = { ...c }) : undefined)));
    const allCoins = grid.every((reel) => reel.every((c) => isCoin(c.symbol)));
    const fullReelX = allCoins && fullReelPaid === 0 ? lf.fullReelX : 0;
    fullReelPaid += fullReelX;
    const stickyX = round6(board.flat().reduce((s, c) => s + (c && c.symbol !== "RED" ? c.value : 0), 0));
    spins.push({ grid, after, held, collections, addedSpins, fullReelX, stickyX });
    // the board is full: nothing is left to spin
    if (board.every((reel) => reel.every((c) => c !== null))) break;
  }
  const stickyX = spins.length ? spins[spins.length - 1].stickyX : 0;
  return { kind: "vault", spins, stickyX, fullReelX: fullReelPaid, totalX: stickyX + fullReelPaid };
}

export interface BaseSpin {
  grid: Grid;
  ev: SpinEvaluation;
  /** Ways win, x of the bet. */
  waysX: number;
  /** Feature trigger: the red coins' total (paid on the trigger), else 0. */
  triggerX: number;
  triggers: boolean;
  bonusGame: BonusGamePlan | null;
}

export function baseSpin(config: FortuneLuckRtpConfig, bet: number, rng: Rng, grid?: Grid): BaseSpin {
  const g = grid ?? withForcedLoss(drawBaseGrid(config, rng), config, rng);
  const ev = evaluate(g, config);
  const triggers = ev.redPositions.length >= config.redCoin.triggerCount;
  const bonusGame = ev.hasWild && rng() * 100 < config.bonusGame.chancePercent ? planBonusGame(config, bet, rng) : null;
  return { grid: g, ev, waysX: ev.waysX, triggerX: triggers ? ev.redSum : 0, triggers, bonusGame };
}

/** A base board with exactly `count` red coins (the lowest value each) and nothing else that pays. */
export function triggerBoard(config: FortuneLuckRtpConfig, rng: Rng, count = config.redCoin.triggerCount): Grid {
  const minValue = Math.min(...config.redCoin.values.map((v) => v.value));
  for (let attempt = 0; attempt < 200; attempt++) {
    const grid: Grid = Array.from({ length: REEL_COUNT }, (_, r) => Array.from({ length: ROW_COUNT }, () => drawNonWild(config, r, rng)));
    const spots = Array.from({ length: REEL_COUNT * ROW_COUNT }, (_, i) => i).sort(() => rng() - 0.5).slice(0, count);
    for (const i of spots) grid[Math.floor(i / ROW_COUNT)][i % ROW_COUNT] = { symbol: "RED", value: minValue };
    const clean = withNoWayWin(grid, config, rng);
    if (clean) return clean;
  }
  return drawBaseGrid(config, rng);
}

export const DEFAULT_CV_TARGET_RTP_PERCENT = DEFAULT_SLOT_TARGET_RTP_PERCENT;

/** Bet list (money). Configurable here until the final list is agreed. */
export const BET_LEVELS = [0.2, 0.5, 1, 2, 5, 10];

export function getFortuneLuckDefaultConfig(): FortuneLuckRtpConfig {
  return defaultConfig(DEFAULT_CV_TARGET_RTP_PERCENT);
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getFortuneLuckRtpConfig(saved: unknown): FortuneLuckRtpConfig {
  try {
    const raw = saved === null || saved === undefined ? null : JSON.stringify(saved);
    if (raw === null) return getFortuneLuckDefaultConfig();
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidConfig(parsed) || !isTargetRtpInBand(parsed.targetRtpPercent)) return getFortuneLuckDefaultConfig();
    return cloneConfig(parsed);
  } catch {
    return getFortuneLuckDefaultConfig();
  }
}

/** The grid as plain strings for the spin log: a coin carries its points ("RED:2"). */
export function gridForLog(grid: Grid): string[][] {
  return grid.map((reel) => reel.map((c) => (c.value > 0 ? `${c.symbol}:${c.value}` : c.symbol)));
}

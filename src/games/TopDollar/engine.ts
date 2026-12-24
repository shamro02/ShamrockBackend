import { secureRandom as rand } from "../../utils/rng";
import { drawOffer, makeDollarEngine, type PoolRow } from "../shared/dollarBonusEngine";
import { MORE_BONUS } from "../shared/holdDraw";
import { topDollarMeta } from "./meta";

/**
 * The bonus board has fixed bundles (frontEnd src/games/TopDollar/pixi/TopDollarScene.ts BUNDLE_SPOTS).
 * An offer is only ever an amount those bundles add up to exactly, so the bundles that light are
 * always the money offered.
 */
const BOARD_BUNDLES = [5, 5, 10, 10, 20, 20, 50, 50, 100, 1000];
const BOARD_SUMS = new Set<number>();
for (let mask = 1; mask < 1 << BOARD_BUNDLES.length; mask++) {
  BOARD_SUMS.add(BOARD_BUNDLES.reduce((s, v, i) => (mask & (1 << i) ? s + v : s), 0));
}
const BOARD_LIST = [...BOARD_SUMS].sort((a, b) => a - b);
export const onBoard = (x: number): boolean => BOARD_SUMS.has(x);
/** The biggest amount the board can show that isn't above `x` (the smallest bundle at least). */
const snapToBoard = (x: number): number => [...BOARD_LIST].reverse().find((v) => v <= x) ?? BOARD_LIST[0];

const OFFER_COUNT = 4;
/** Every bonus round one of the two x2 diamonds lights: all its offers pay double. */
const X2 = 2;
/** The share of a Game Hold release's wins that come as the DOLLAR bonus instead of a small line win. */
const RELEASE_BONUS_SHARE = 0.1;
/** A release bonus's top offer is at least this × the bet before doubling (else a small line win). */
const RELEASE_BONUS_MIN_X = 10;

function boardOffer(pool: PoolRow[], maxX = Infinity): number | null {
  for (let i = 0; i < 60; i++) {
    const x = drawOffer(pool);
    if (x <= maxX && onBoard(x)) return x;
  }
  return null;
}

const dollarEngine = makeDollarEngine({
  gameId: topDollarMeta.id,
  tierVersion: 4,
  multiplier: X2,
  baseTiers: [
    { key: "loss", frequencyPercent: 90.69, payoutMultiplier: null },
    { key: "seven", frequencyPercent: 0.03, payoutMultiplier: 50 },
    { key: "tripleBar", frequencyPercent: 0.05, payoutMultiplier: 30 },
    { key: "doubleBar", frequencyPercent: 0.14, payoutMultiplier: 20 },
    { key: "singleBar", frequencyPercent: 0.46, payoutMultiplier: 10 },
    { key: "anyBar", frequencyPercent: 2.43, payoutMultiplier: 5 },
    { key: "diamondThree", frequencyPercent: 0.08, payoutMultiplier: 10 },
    { key: "diamondTwo", frequencyPercent: 0.76, payoutMultiplier: 5 },
    { key: "diamondOne", frequencyPercent: 4.56, payoutMultiplier: 2 },
    { key: "dollarBonus", frequencyPercent: 0.8, payoutMultiplier: null },
  ],
  offers: (pool) => Array.from({ length: OFFER_COUNT }, () => boardOffer(pool) ?? snapToBoard(drawOffer(pool))),
  bonusView: (o) => ({ doubled: o.mult > 1, x2Side: rand() < 0.5 ? "left" : "right" }),
  releaseBonus: (config, bet) => ({
    share: RELEASE_BONUS_SHARE,
    // 4 rising offers, the top one between 60% and 100% of what may be paid; doubled when that fits
    make: (cap) => {
      for (const mult of [X2, 1]) {
        const capX = cap / (bet * mult);
        if (capX < RELEASE_BONUS_MIN_X) continue;
        const tops = BOARD_LIST.filter((v) => v <= capX + 1e-9 && v >= Math.max(capX * 0.6, RELEASE_BONUS_MIN_X));
        const top = tops.length > 0 ? tops[Math.floor(rand() * tops.length)] : snapToBoard(capX);
        const earlier = Array.from({ length: OFFER_COUNT - 1 }, () => boardOffer(config.bonusPool, top * 0.9) ?? snapToBoard(top * 0.9)).sort((a, b) => a - b);
        const win = Math.round(top * bet * mult * 100) / 100;
        if (win <= cap + 1e-9) return { tier: "dollarBonus", offersX: [...earlier, top], mult, win };
      }
      return null;
    },
  }),
});

/** The DOLLAR bonus comes more often (holdDraw.ts MoreBonus) — its smallest offer, 5x doubled, is
 * already above the 3x minimum. */
export const topDollarEngine: typeof dollarEngine = {
  ...dollarEngine,
  isBonus: (o) => o.offersX !== null,
  moreBonus: () => MORE_BONUS,
};

import { drawOffer, makeDollarEngine } from "../shared/dollarBonusEngine";
import { gemsDeluxeMeta } from "./meta";

/** One offer per bonus: the three gems picked always add up to it (the game never had a "try again"). */
export const gemsDeluxeEngine = makeDollarEngine({
  gameId: gemsDeluxeMeta.id,
  multiplier: 1,
  baseTiers: [
    { key: "loss", frequencyPercent: 81.42, payoutMultiplier: null },
    { key: "seven", frequencyPercent: 0.02, payoutMultiplier: 50 },
    { key: "tripleBar", frequencyPercent: 0.03, payoutMultiplier: 30 },
    { key: "doubleBar", frequencyPercent: 0.06, payoutMultiplier: 20 },
    { key: "singleBar", frequencyPercent: 0.12, payoutMultiplier: 10 },
    { key: "anyBar", frequencyPercent: 1, payoutMultiplier: 5 },
    { key: "diamondThree", frequencyPercent: 0.2, payoutMultiplier: 10 },
    { key: "diamondTwo", frequencyPercent: 2, payoutMultiplier: 5 },
    { key: "diamondOne", frequencyPercent: 13.95, payoutMultiplier: 2 },
    { key: "dollarBonus", frequencyPercent: 1.2, payoutMultiplier: null },
  ],
  offers: (pool) => [drawOffer(pool)],
});

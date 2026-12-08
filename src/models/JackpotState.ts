import { Schema, model, Document, Types } from "mongoose";

/** Biggest to smallest. (Before: jackpot, mega, major, mini — renamed Mega → Major, Major → Minor;
 * services/jackpot.ts migrateTierNames moves stored data over.) */
export const JACKPOT_TIERS = ["jackpot", "major", "minor", "mini"] as const;
export type JackpotTierKey = (typeof JACKPOT_TIERS)[number];

export const JACKPOT_TIER_LABELS: Record<JackpotTierKey, string> = {
  jackpot: "Jackpot",
  major: "Major",
  minor: "Minor",
  mini: "Mini",
};

export type JackpotTierValues = Record<JackpotTierKey, number>;

export const JACKPOT_STATE_KEY = "global";

/** Auto mode for one tier: while enabled, the tier hits by itself every time it reaches its max
 * (instead of on an admin-picked date). `userId` is the admin-picked winner for the next round,
 * or null for a random player; it's cleared once that round locks, so each round defaults to
 * random. */
export interface JackpotTierAuto {
  enabled: boolean;
  userId: Types.ObjectId | null;
}

/**
 * The single shared jackpot pool — there's exactly one document (key "global"). `amounts` are
 * each tier's MAX (it stops filling there); `balances` are how much each tier has collected so
 * far (from the contribution % of every bet placed on a pool game) — a winner gets the balance.
 */
export interface IJackpotState extends Document {
  key: string;
  amounts: JackpotTierValues;
  balances: JackpotTierValues;
  /** Share of every pool-game bet that goes into the pool, in percent (0 while every tier is full). */
  baseContributionPercent: number;
  /** How the contribution is split between the tiers, in percent (adding up to 100). A full tier's
   * share goes to the tiers still filling, in these same proportions. */
  shares: JackpotTierValues;
  auto: Record<JackpotTierKey, JackpotTierAuto>;
  /** Slugs of the games taking part in the pool. */
  poolGames: string[];
  /** 2 = the tiers are named jackpot / major / minor / mini (older documents: jackpot / mega / major / mini). */
  tierNames: number;
  /** House money put into the tiers as their seed so far (services/jackpot.ts applySeeds). */
  seededTotal: number;
  /** Of each tier's balance, how much is house seed (the rest was collected from bets). Back to 0
   * when the tier is won (its seed is paid out with it), then the new seed. */
  seedIn: JackpotTierValues;
  createdAt: Date;
  updatedAt: Date;
}

const tierValuesSchema = (defaults: JackpotTierValues) =>
  new Schema<JackpotTierValues>(
    {
      jackpot: { type: Number, required: true, min: 0, default: defaults.jackpot },
      major: { type: Number, required: true, min: 0, default: defaults.major },
      minor: { type: Number, required: true, min: 0, default: defaults.minor },
      mini: { type: Number, required: true, min: 0, default: defaults.mini },
    },
    { _id: false }
  );

const tierAutoSchema = new Schema<JackpotTierAuto>(
  {
    enabled: { type: Boolean, default: false },
    userId: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { _id: false }
);

export const DEFAULT_JACKPOT_AMOUNTS: JackpotTierValues = { jackpot: 5000, major: 2500, minor: 100, mini: 20 };

const jackpotStateSchema = new Schema<IJackpotState>(
  {
    key: { type: String, required: true, unique: true, default: JACKPOT_STATE_KEY },
    amounts: { type: tierValuesSchema(DEFAULT_JACKPOT_AMOUNTS), default: () => ({ ...DEFAULT_JACKPOT_AMOUNTS }) },
    // Balances can't use min: 0 validation via $inc anyway, and must never be negative in practice —
    // the payout path only debits with a `$gte: amount` guard.
    balances: {
      type: tierValuesSchema({ jackpot: 0, major: 0, minor: 0, mini: 0 }),
      default: () => ({ jackpot: 0, major: 0, minor: 0, mini: 0 }),
    },
    baseContributionPercent: { type: Number, required: true, min: 0, max: 50, default: 2 },
    shares: {
      type: tierValuesSchema({ jackpot: 25, major: 25, minor: 25, mini: 25 }),
      default: () => ({ jackpot: 25, major: 25, minor: 25, mini: 25 }),
    },
    auto: {
      type: new Schema(
        Object.fromEntries(JACKPOT_TIERS.map((t) => [t, { type: tierAutoSchema, default: () => ({}) }])),
        { _id: false }
      ),
      default: () => ({}),
    },
    poolGames: { type: [String], default: [] },
    tierNames: { type: Number, default: 2 },
    seededTotal: { type: Number, default: 0 },
    seedIn: {
      type: tierValuesSchema({ jackpot: 0, major: 0, minor: 0, mini: 0 }),
      default: () => ({ jackpot: 0, major: 0, minor: 0, mini: 0 }),
    },
  },
  { timestamps: true }
);

export const JackpotState = model<IJackpotState>("JackpotState", jackpotStateSchema);

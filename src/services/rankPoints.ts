import { Types } from "mongoose";
import { PlayerRankDay } from "../models/PlayerRankDay";

/**
 * The ranking's scoring rules — Rank Points (RP), earned from real play only. Every rule lives here,
 * so tuning the ranking is one file. Days / weeks / months are UTC (a week starts Monday 00:00 UTC).
 *
 *   Wagering      1 RP per $1 bet (spins + Tiger Strike)         capped at 500 RP per day
 *   Multiplier    win ÷ bet ≥ 10× +20 · ≥ 50× +100 · ≥ 100× +300  only on bets ≥ $0.10
 *   Win tier      BIG WIN +10 · MEGA WIN +30 · JACKPOT +100
 *   Active day    +15 RP for every day the player played
 *   Daily bonus   +5 RP per collect
 * Not counted: forced outcomes, Player Reward free spins, money added by a Vendor, demo credits.
 *
 * Tiers (from ALL-TIME RP): Bronze 0 · Silver 1,000 · Gold 5,000 · Platinum 20,000 · Diamond 50,000.
 */

export const DAILY_WAGER_RP_CAP = 500;
export const ACTIVE_DAY_RP = 15;
export const DAILY_BONUS_RP = 5;
const MIN_BET_FOR_MULTIPLIER = 0.1;
const MULTIPLIER_BONUS: [number, number][] = [
  [100, 300],
  [50, 100],
  [10, 20],
];
const TIER_BONUS: Record<string, number> = { "BIG WIN": 10, "MEGA WIN": 30, JACKPOT: 100 };

export const RANK_TIERS = [
  { key: "diamond", label: "Diamond", min: 50_000 },
  { key: "platinum", label: "Platinum", min: 20_000 },
  { key: "gold", label: "Gold", min: 5_000 },
  { key: "silver", label: "Silver", min: 1_000 },
  { key: "bronze", label: "Bronze", min: 0 },
] as const;
export type RankTierKey = (typeof RANK_TIERS)[number]["key"];

export function tierFor(allTimeRp: number): { key: RankTierKey; label: string; nextAt: number | null } {
  const i = RANK_TIERS.findIndex((t) => allTimeRp >= t.min);
  const tier = RANK_TIERS[i < 0 ? RANK_TIERS.length - 1 : i];
  const next = i > 0 ? RANK_TIERS[i - 1].min : null;
  return { key: tier.key, label: tier.label, nextAt: next };
}

/** "YYYY-MM-DD" (UTC). */
export const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/** First day (UTC) of the week (Monday) / month containing `d`, as "YYYY-MM-DD". */
export function weekStart(d: Date): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = (x.getUTCDay() + 6) % 7; // Monday = 0
  x.setUTCDate(x.getUTCDate() - dow);
  return dayKey(x);
}
export function monthStart(d: Date): string {
  return dayKey(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)));
}
/** When the current week / month ends (the next reset), UTC. */
export function nextWeekStart(d: Date): Date {
  const s = new Date(`${weekStart(d)}T00:00:00Z`);
  s.setUTCDate(s.getUTCDate() + 7);
  return s;
}
export function nextMonthStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Bonus RP for one spin's multiplier + tier. */
export function spinBonusRp(bet: number, win: number, tier: string | null): number {
  let rp = tier ? TIER_BONUS[tier] ?? 0 : 0;
  if (bet >= MIN_BET_FOR_MULTIPLIER && win > 0) {
    const x = win / bet;
    for (const [atLeast, bonus] of MULTIPLIER_BONUS) {
      if (x >= atLeast) {
        rp += bonus;
        break;
      }
    }
  }
  return rp;
}

/** Adds to a player's day atomically; the wager RP never goes past the daily cap. */
async function addToDay(
  userId: Types.ObjectId | string,
  at: Date,
  add: { wager?: number; wagerRp?: number; bonusRp?: number; dailyRp?: number; played?: boolean; spins?: number; multiplier?: number }
): Promise<void> {
  const wagerRp = add.wagerRp ?? 0;
  await PlayerRankDay.updateOne(
    { userId: new Types.ObjectId(String(userId)), day: dayKey(at) },
    [
      {
        $set: {
          wagerRp: { $min: [DAILY_WAGER_RP_CAP, { $add: [{ $ifNull: ["$wagerRp", 0] }, wagerRp] }] },
          bonusRp: { $add: [{ $ifNull: ["$bonusRp", 0] }, add.bonusRp ?? 0] },
          dailyRp: { $add: [{ $ifNull: ["$dailyRp", 0] }, add.dailyRp ?? 0] },
          wagered: { $round: [{ $add: [{ $ifNull: ["$wagered", 0] }, add.wager ?? 0] }, 2] },
          spins: { $add: [{ $ifNull: ["$spins", 0] }, add.spins ?? 0] },
          played: { $or: [{ $ifNull: ["$played", false] }, add.played ?? false] },
          bestMultiplier: { $max: [{ $ifNull: ["$bestMultiplier", 0] }, add.multiplier ?? 0] },
          updatedAt: "$$NOW",
        },
      },
    ],
    { upsert: true }
  );
}

/** One recorded spin (SpinHistory post-save). Forced outcomes and reward spins don't count. */
export function recordRankSpin(s: {
  userId: Types.ObjectId | string;
  betAmount: number;
  winAmount: number;
  tier: string | null;
  forced?: boolean;
  rewardId?: unknown;
  createdAt?: Date;
}): void {
  if (s.forced || s.rewardId || !(s.betAmount > 0)) return;
  const at = s.createdAt ?? new Date();
  addToDay(s.userId, at, {
    wager: round2(s.betAmount),
    wagerRp: s.betAmount,
    bonusRp: spinBonusRp(s.betAmount, s.winAmount, s.tier),
    played: true,
    spins: 1,
    multiplier: s.winAmount > 0 ? round2(s.winAmount / s.betAmount) : 0,
  }).catch((err) => console.error("[rank] spin points failed", err));
}

/** A batch of Tiger Strike shots (TigerStrike/sessions.ts) — wagering only. */
export function recordRankTigerStrike(userId: Types.ObjectId | string, wagered: number, at = new Date()): void {
  if (!(wagered > 0)) return;
  addToDay(userId, at, { wager: round2(wagered), wagerRp: wagered, played: true }).catch((err) =>
    console.error("[rank] Tiger Strike points failed", err)
  );
}

/** A collected daily bonus. */
export function recordRankDailyBonus(userId: Types.ObjectId | string, at = new Date()): void {
  addToDay(userId, at, { dailyRp: DAILY_BONUS_RP }).catch((err) => console.error("[rank] daily bonus points failed", err));
}

/** RP + stats per player over days >= fromDay ("" = all time), for these players. */
export async function sumRankPoints(
  userIds: Types.ObjectId[],
  fromDay: string
): Promise<Map<string, { rp: number; wagered: number; bestMultiplier: number; activeDays: number }>> {
  const match: Record<string, unknown> = { userId: { $in: userIds } };
  if (fromDay) match.day = { $gte: fromDay };
  const rows = await PlayerRankDay.aggregate<{
    _id: Types.ObjectId;
    wagerRp: number;
    bonusRp: number;
    dailyRp: number;
    activeDays: number;
    wagered: number;
    bestMultiplier: number;
  }>([
    { $match: match },
    {
      $group: {
        _id: "$userId",
        wagerRp: { $sum: "$wagerRp" },
        bonusRp: { $sum: "$bonusRp" },
        dailyRp: { $sum: "$dailyRp" },
        activeDays: { $sum: { $cond: ["$played", 1, 0] } },
        wagered: { $sum: "$wagered" },
        bestMultiplier: { $max: "$bestMultiplier" },
      },
    },
  ]);
  return new Map(
    rows.map((r) => [
      String(r._id),
      {
        rp: Math.floor(r.wagerRp + r.bonusRp + r.dailyRp + r.activeDays * ACTIVE_DAY_RP),
        wagered: round2(r.wagered),
        bestMultiplier: r.bestMultiplier,
        activeDays: r.activeDays,
      },
    ])
  );
}

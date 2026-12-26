/**
 * Builds the ranking's Rank Points from EXISTING history, so the leaderboard isn't empty on launch:
 * every past spin (minus forced / reward spins), Tiger Strike visit and daily bonus collect is scored with
 * the same rules as live play (services/rankPoints.ts), day by day.
 *
 *   npx ts-node scripts/backfillRankPoints.ts            — DRY RUN: counts only, changes nothing
 *   npx ts-node scripts/backfillRankPoints.ts --confirm  — rebuilds the PlayerRankDay collection
 *
 * Uses MONGODB_URI from .env. Only the derived PlayerRankDay collection is written (it's emptied and
 * rebuilt) — spins, balances and players are only read. Safe to re-run; run it once after deploying.
 * Note: Tiger Strike sessions count on the day they started.
 */
import "dotenv/config";
import mongoose, { Types } from "mongoose";
import { SpinHistory } from "../src/models/SpinHistory";
import { TigerStrikeSession } from "../src/models/TigerStrikeSession";
import { DailyBonusClaim } from "../src/models/DailyBonusClaim";
import { PlayerRankDay } from "../src/models/PlayerRankDay";
import { DAILY_BONUS_RP, DAILY_WAGER_RP_CAP, dayKey, spinBonusRp } from "../src/services/rankPoints";

type Day = { wagerRp: number; bonusRp: number; dailyRp: number; played: boolean; wagered: number; spins: number; bestMultiplier: number };

async function main() {
  const confirm = process.argv.includes("--confirm");
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not set");
  await mongoose.connect(process.env.MONGODB_URI);
  console.log(`Database: ${mongoose.connection.host}/${mongoose.connection.name}`);

  const days = new Map<string, Day>();
  const get = (userId: unknown, at: Date) => {
    const k = `${String(userId)}|${dayKey(at)}`;
    let d = days.get(k);
    if (!d) days.set(k, (d = { wagerRp: 0, bonusRp: 0, dailyRp: 0, played: false, wagered: 0, spins: 0, bestMultiplier: 0 }));
    return d;
  };

  let spins = 0;
  for await (const s of SpinHistory.find({ forced: { $ne: true }, $or: [{ rewardId: null }, { rewardId: { $exists: false } }] })
    .select("userId betAmount winAmount tier createdAt")
    .lean()
    .cursor()) {
    if (!(s.betAmount > 0)) continue;
    spins++;
    const d = get(s.userId, s.createdAt);
    d.wagerRp = Math.min(DAILY_WAGER_RP_CAP, d.wagerRp + s.betAmount);
    d.bonusRp += spinBonusRp(s.betAmount, s.winAmount, s.tier ?? null);
    d.played = true;
    d.wagered += s.betAmount;
    d.spins += 1;
    if (s.winAmount > 0) d.bestMultiplier = Math.max(d.bestMultiplier, Math.round((s.winAmount / s.betAmount) * 100) / 100);
  }

  let tigerStrike = 0;
  for await (const f of TigerStrikeSession.find({ wagered: { $gt: 0 } }).select("userId wagered createdAt startedAt").lean().cursor()) {
    tigerStrike++;
    const at = ((f as { startedAt?: Date }).startedAt ?? (f as { createdAt?: Date }).createdAt ?? new Date()) as Date;
    const d = get(f.userId, at);
    d.wagerRp = Math.min(DAILY_WAGER_RP_CAP, d.wagerRp + (f.wagered ?? 0));
    d.played = true;
    d.wagered += f.wagered ?? 0;
  }

  let bonuses = 0;
  for await (const b of DailyBonusClaim.find().select("userId claimedAt").lean().cursor()) {
    bonuses++;
    get(b.userId, b.claimedAt).dailyRp += DAILY_BONUS_RP;
  }

  console.log(`Scored: ${spins} spins, ${tigerStrike} Tiger Strike visits, ${bonuses} daily bonuses → ${days.size} player-days`);
  if (!confirm) {
    console.log("DRY RUN — nothing changed. Add --confirm to rebuild PlayerRankDay.");
    return;
  }
  await PlayerRankDay.deleteMany({});
  const docs = [...days.entries()].map(([k, d]) => {
    const [userId, day] = k.split("|");
    return { userId: new Types.ObjectId(userId), day, ...d, wagered: Math.round(d.wagered * 100) / 100 };
  });
  for (let i = 0; i < docs.length; i += 1000) await PlayerRankDay.insertMany(docs.slice(i, i + 1000), { ordered: false });
  console.log(`Rebuilt PlayerRankDay: ${docs.length} documents.`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());

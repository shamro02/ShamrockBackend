import { Request, Response } from "express";
import { Types } from "mongoose";
import { PlayerReward } from "../../models/PlayerReward";
import { User } from "../../models/User";
import { REWARD_GAMES } from "../../services/playerRewards";
import { recoveriesOf, RECOVERY_IDLE_DAYS, RECOVERY_RTP_PERCENT } from "../../services/playerRecovery";
import { DEFAULT_BOOST_RTP, DEFAULT_FREE_SPINS_PERCENT } from "../../services/rewardBoost";
import { holdPool, houseHoldPool, vendorHold } from "../../services/houseHold";
import { playerScope } from "../../middleware/requireStaff";

/** A vendor's rewards only (the Super Admin: everyone's). */
function rewardScope(req: Request): Record<string, unknown> {
  return req.staff?.role === "vendor" ? { vendorId: new Types.ObjectId(req.staff.userId) } : {};
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * GET /pools — the vendors a reward can be given for, with the reward money (house hold pool) it is
 * paid from and the benchmark pool. The Super Admin: every vendor (and "none"); a vendor: only itself.
 */
export async function listRewardPools(req: Request, res: Response): Promise<void> {
  const row = async (vendorKey: string, vendor: string, id: Types.ObjectId | null) => {
    const doc = await vendorHold(id);
    return { vendorKey, vendor, housePool: round2(houseHoldPool(doc)), hold: round2(holdPool(doc)) };
  };
  if (req.staff?.role === "vendor") {
    const me = await User.findById(req.staff.userId).select("username").lean();
    res.json({ vendors: me ? [await row(String(me._id), me.username, me._id as Types.ObjectId)] : [] });
    return;
  }
  const vendors = await User.find({ role: "vendor", deletedAt: null }).select("username").sort({ username: 1 }).lean();
  const rows = await Promise.all([
    ...vendors.map((v) => row(String(v._id), v.username, v._id as Types.ObjectId)),
    row("none", "No vendor", null),
  ]);
  res.json({ vendors: rows });
}

/**
 * Player Rewards (the Super Admin, or a vendor given player_rewards.manage — its own players only): give a player a one-time
 * reward that the game pays as a free spins round on their very next spin (any game in
 * REWARD_GAMES); its symbol wins add up to exactly the amount. No expiry; can be cancelled while
 * still pending.
 */

const MAX_REWARD = 100_000;
const cents = (n: number) => Math.round(n * 100) / 100;

function toRow(r: {
  _id: unknown;
  userId: unknown;
  amount: number;
  keepAmount?: number | null;
  paid: number;
  note: string | null;
  status: string;
  gameId: string | null;
  createdAt: Date;
  claimedAt: Date | null;
  paidAt: Date | null;
  cancelledAt: Date | null;
}, recovering: Map<string, number> = new Map()) {
  const user = r.userId as { _id: unknown; username?: string } | null;
  return {
    id: String(r._id),
    userId: user ? String(user._id) : null,
    username: user?.username ?? "(deleted player)",
    amount: r.amount,
    keepAmount: r.keepAmount ?? null,
    /** What the player still has to lose back right now (all their rewards together), or 0. */
    recoveryLeft: user ? recovering.get(String(user._id)) ?? 0 : 0,
    paid: r.paid,
    note: r.note,
    status: r.status,
    gameId: r.gameId,
    createdAt: r.createdAt,
    claimedAt: r.claimedAt,
    paidAt: r.paidAt,
    cancelledAt: r.cancelledAt,
  };
}

export async function listPlayerRewards(req: Request, res: Response): Promise<void> {
  const status = String(req.query.status ?? "all");
  const filter: Record<string, unknown> = { ...rewardScope(req) };
  if (["pending", "active", "paid", "cancelled"].includes(status)) filter.status = status;
  if (typeof req.query.userId === "string" && Types.ObjectId.isValid(req.query.userId)) filter.userId = req.query.userId;
  const rows = await PlayerReward.find(filter)
    .sort({ createdAt: -1 })
    .limit(500)
    .populate("userId", "username")
    .lean();
  const userIds = rows.map((r) => (r.userId as unknown as { _id?: Types.ObjectId } | null)?._id).filter((id): id is Types.ObjectId => Boolean(id));
  const recovering = await recoveriesOf(userIds);
  res.json({
    rewards: rows.map((r) => toRow(r as never, recovering)),
    games: [...REWARD_GAMES],
    recoveryRtpPercent: RECOVERY_RTP_PERCENT,
    recoveryIdleDays: RECOVERY_IDLE_DAYS,
  });
}

/**
 * Body: { userId, amount, getBack?, note? } — money (e.g. 25 = $25.00). The reward is paid from the
 * player's vendor's house hold pool. getBack (optional): how much of it goes back to the house hold
 * pool once it's paid — from the vendor's benchmark pool (services/houseHold.ts rewardGetBack), the
 * player's own play stays normal. (keepAmount = amount − getBack, also accepted.)
 */
export async function createPlayerReward(req: Request, res: Response): Promise<void> {
  const { userId, note } = req.body ?? {};
  const amount = cents(Number(req.body?.amount));
  const rawGetBack = req.body?.getBack;
  const rawKeep = req.body?.keepAmount;
  const getBack = rawGetBack === undefined || rawGetBack === null || rawGetBack === "" ? null : cents(Number(rawGetBack));
  if (getBack !== null && (!Number.isFinite(getBack) || getBack < 0 || getBack > amount)) {
    res.status(400).json({ error: "Get back must be from 0 up to the reward amount" });
    return;
  }
  const keep =
    getBack !== null ? cents(amount - getBack) : rawKeep === undefined || rawKeep === null || rawKeep === "" ? null : cents(Number(rawKeep));
  if (keep !== null && (!Number.isFinite(keep) || keep < 0 || keep > amount)) {
    res.status(400).json({ error: "Minimum (keep) must be from 0 up to the reward amount" });
    return;
  }
  // the boost RTP the player's slot games play at until they've gained the reward (default 150)
  const rawBoost = req.body?.boostRtp;
  const boostRtp = rawBoost === undefined || rawBoost === null || rawBoost === "" ? DEFAULT_BOOST_RTP : Math.round(Number(rawBoost) * 10) / 10;
  if (!Number.isFinite(boostRtp) || boostRtp <= 100 || boostRtp > 500) {
    res.status(400).json({ error: "Boost RTP must be above 100% (up to 500%)" });
    return;
  }
  // how often (%) the boost's wins come as free-spins rounds (default 30)
  const rawFs = req.body?.freeSpinsPercent;
  const freeSpinsPercent = rawFs === undefined || rawFs === null || rawFs === "" ? DEFAULT_FREE_SPINS_PERCENT : Math.round(Number(rawFs));
  if (!Number.isFinite(freeSpinsPercent) || freeSpinsPercent < 0 || freeSpinsPercent > 100) {
    res.status(400).json({ error: "Free spins % must be from 0 to 100" });
    return;
  }
  if (typeof userId !== "string" || !Types.ObjectId.isValid(userId)) {
    res.status(400).json({ error: "Pick a player" });
    return;
  }
  if (!Number.isFinite(amount) || amount < 0.01 || amount > MAX_REWARD) {
    res.status(400).json({ error: `Amount must be between 0.01 and ${MAX_REWARD.toLocaleString()}` });
    return;
  }
  if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 200)) {
    res.status(400).json({ error: "Note must be at most 200 characters" });
    return;
  }
  // a vendor: only its own players
  const player = await User.findOne({ ...playerScope(req.staff!), _id: userId, deletedAt: null }).select("vendorId username").lean();
  if (!player) {
    res.status(404).json({ error: "Player not found" });
    return;
  }
  const reward = await PlayerReward.create({
    userId: player._id,
    vendorId: player.vendorId ?? null,
    amount,
    boostRtp,
    freeSpinsPercent,
    // keeping it all = nothing to lose back
    keepAmount: keep !== null && keep < amount ? keep : null,
    note: typeof note === "string" && note.trim() ? note.trim() : null,
    createdBy: req.userId,
  });
  const row = await PlayerReward.findById(reward._id).populate("userId", "username").lean();
  res.status(201).json({ reward: toRow(row as never) });
}

/** Only a reward that hasn't started paying can be cancelled. */
export async function cancelPlayerReward(req: Request, res: Response): Promise<void> {
  if (!Types.ObjectId.isValid(req.params.id)) {
    res.status(400).json({ error: "Invalid reward id" });
    return;
  }
  const reward = await PlayerReward.findOneAndUpdate(
    { ...rewardScope(req), _id: req.params.id, status: "pending" },
    { $set: { status: "cancelled", cancelledAt: new Date() } },
    { new: true }
  )
    .populate("userId", "username")
    .lean();
  if (!reward) {
    res.status(400).json({ error: "Only a reward that hasn't been used yet can be cancelled" });
    return;
  }
  res.json({ reward: toRow(reward as never) });
}

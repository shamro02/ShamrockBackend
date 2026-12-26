import { Types } from "mongoose";
import { Request, Response } from "express";
import { User } from "../../models/User";
import { SpinHistory } from "../../models/SpinHistory";
import { ForcedOutcome } from "../../models/ForcedOutcome";
import { TigerStrikeSession } from "../../models/TigerStrikeSession";
import { Transaction } from "../../models/Transaction";
import { VendorGameHold } from "../../models/VendorGameHold";
import { ALL_GAMES } from "../../services/houseHold";
import { listOnlineUserIds } from "../../realtime/presence";
import { playerScope, userIdScope } from "../../middleware/requireStaff";

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * A Vendor's all-time earnings, for its Overview:
 * - games: its players' bets − game wins − Player Rewards (slots / keno and Tiger Strike; the
 *   same "Net" as Vendor Earnings), by the Vendor each spin was played under;
 * - balance: the money added to its players (Add balance + starting balance) − what they redeemed
 *   (the same "Net" as the Transactions Report).
 */
async function ownEarnings(vendorId: Types.ObjectId) {
  const [spins, tigerStrike, cash] = await Promise.all([
    SpinHistory.aggregate<{ wagered: number; won: number }>([
      { $match: { vendorId } },
      { $group: { _id: null, wagered: { $sum: "$betAmount" }, won: { $sum: "$winAmount" } } },
    ]),
    TigerStrikeSession.aggregate<{ wagered: number; won: number }>([
      { $match: { vendorId } },
      { $group: { _id: null, wagered: { $sum: "$wagered" }, won: { $sum: "$won" } } },
    ]),
    Transaction.aggregate<{ added: number; redeemed: number }>([
      { $match: { vendorId } },
      {
        $group: {
          _id: null,
          added: { $sum: { $cond: [{ $in: ["$type", ["add", "starting"]] }, "$amount", 0] } },
          redeemed: { $sum: { $cond: [{ $eq: ["$type", "redeem"] }, "$amount", 0] } },
        },
      },
    ]),
  ]);
  // rewards are wins too (SpinHistory.winAmount), so bets − all wins = bets − wins − rewards
  const wagered = (spins[0]?.wagered ?? 0) + (tigerStrike[0]?.wagered ?? 0);
  const won = (spins[0]?.won ?? 0) + (tigerStrike[0]?.won ?? 0);
  const added = cash[0]?.added ?? 0;
  const redeemed = cash[0]?.redeemed ?? 0;
  return {
    games: { wagered: round2(wagered), won: round2(won), net: round2(wagered - won) },
    balance: { added: round2(added), redeemed: round2(redeemed), net: round2(added - redeemed) },
  };
}

/** Overview numbers — the whole site for the admin, a Vendor's own players for a Vendor. */
export async function getStats(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const players = playerScope(staff);
  const byPlayer = await userIdScope(staff);
  const ownIds = staff.role !== "admin" ? new Set((await User.find(players).select("_id").lean()).map((u) => String(u._id))) : null;

  // the house hold pools in scope: every Vendor's (and "No vendor") for the admin, the Vendors
  // under a distributor / sub-distributor, a Vendor's own
  const holdKeys =
    staff.role === "admin" ? null : staff.role === "vendor" ? [String(staff.userId)] : (staff.vendorIds ?? []).map(String);

  const [totalPlayers, balanceAgg, todayAgg, pendingForcedOutcomes, holdAgg] = await Promise.all([
    User.countDocuments({ deletedAt: null, ...players }),
    User.aggregate([{ $match: players }, { $group: { _id: null, totalBalance: { $sum: "$balance" } } }]),
    SpinHistory.aggregate([
      { $match: { createdAt: { $gte: startOfToday }, ...byPlayer } },
      {
        $group: {
          _id: null,
          spinCount: { $sum: 1 },
          wagered: { $sum: "$betAmount" },
          won: { $sum: "$winAmount" },
        },
      },
    ]),
    ForcedOutcome.countDocuments({ status: "pending", ...byPlayer }),
    VendorGameHold.aggregate([
      { $match: { gameId: ALL_GAMES, ...(holdKeys ? { vendorKey: { $in: holdKeys } } : {}) } },
      { $group: { _id: null, housePool: { $sum: "$vendorShareTaken" } } },
    ]),
  ]);

  const today = todayAgg[0] ?? { spinCount: 0, wagered: 0, won: 0 };
  const online = listOnlineUserIds();
  // Super Admin: how many Vendors (not deleted) there are
  // (a distributor / sub-distributor: the vendors under it)
  const totalVendors =
    staff.role === "admin"
      ? await User.countDocuments({ role: "vendor", deletedAt: null })
      : staff.vendorIds
        ? await User.countDocuments({ _id: { $in: staff.vendorIds }, deletedAt: null })
        : undefined;

  // a distributor: how many sub-distributors (not deleted) are under it
  const totalSubDistributors =
    staff.role === "distributor"
      ? await User.countDocuments({ role: "sub_distributor", ancestors: new Types.ObjectId(String(staff.userId)), deletedAt: null })
      : undefined;

  const vendorEarnings = staff.role === "vendor" ? await ownEarnings(new Types.ObjectId(String(staff.userId))) : undefined;

  res.json({
    vendorEarnings,
    totalVendors,
    totalSubDistributors,
    totalPlayers,
    onlineNow: ownIds ? online.filter((id) => ownIds.has(id)).length : online.length,
    totalBalance: balanceAgg[0]?.totalBalance ?? 0,
    today: { spinCount: today.spinCount, wagered: today.wagered, won: today.won },
    pendingForcedOutcomes,
    /** The house hold pool available right now (Game Hold: what the house kept from the segments). */
    houseHoldPool: Math.round((holdAgg[0]?.housePool ?? 0) * 100) / 100,
  });
}

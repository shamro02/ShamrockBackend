import { Request, Response } from "express";
import { User } from "../../models/User";
import { SpinHistory } from "../../models/SpinHistory";
import { ForcedOutcome } from "../../models/ForcedOutcome";
import { listOnlineUserIds } from "../../realtime/presence";
import { playerScope, userIdScope } from "../../middleware/requireStaff";

/** Overview numbers — the whole site for the admin, a Vendor's own players for a Vendor. */
export async function getStats(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const players = playerScope(staff);
  const byPlayer = await userIdScope(staff);
  const ownIds = staff.role !== "admin" ? new Set((await User.find(players).select("_id").lean()).map((u) => String(u._id))) : null;

  const [totalPlayers, balanceAgg, todayAgg, pendingForcedOutcomes] = await Promise.all([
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

  res.json({
    totalVendors,
    totalPlayers,
    onlineNow: ownIds ? online.filter((id) => ownIds.has(id)).length : online.length,
    totalBalance: balanceAgg[0]?.totalBalance ?? 0,
    today: { spinCount: today.spinCount, wagered: today.wagered, won: today.won },
    pendingForcedOutcomes,
  });
}

import { Request, Response } from "express";
import { Types } from "mongoose";
import { User } from "../../models/User";
import { BalanceAdjustment } from "../../models/BalanceAdjustment";
import { WithdrawalRequest, WithdrawalStatus } from "../../models/WithdrawalRequest";
import { emitBalanceEvent } from "../../realtime/eventBus";
import { inGameOf, PLAYER_IN_GAME_ERROR } from "../../realtime/inGame";
import { scopedPlayerIds, Staff } from "../../middleware/requireStaff";
import { moveVendorBalance, recordVendorBalance } from "../../services/vendorBalance";

/**
 * Dashboard → Withdrawals. Players ask from the home page (controllers/withdrawalController.ts);
 * the request is approved or rejected by the player's OWN Vendor:
 *  - a Vendor sees and decides its own players' requests (every Vendor, no permission needed);
 *  - the Super Admin sees every request, but decides only those of players without a Vendor.
 *
 * Approving takes the full amount from the player's balance (one atomic update, refused if the
 * player no longer has it — they may have played it since asking) and adds it to the approver's
 * balance: a Vendor's vendor balance (recorded as a "player_withdrawal" vendor balance move), or the
 * Super Admin's own balance. The player is paid the payout (amount minus the fee) outside the site.
 */

const roundCents = (n: number) => Math.round(n * 100) / 100;
const addToBalance = (d: number) => [{ $set: { balance: { $round: [{ $add: [{ $ifNull: ["$balance", 0] }, d] }, 2] } } }];
const STATUSES: WithdrawalStatus[] = ["pending", "approved", "rejected", "cancelled"];

/** Who decides a player's request: their Vendor, or the Super Admin when they have none. */
function canDecide(staff: Staff, playerVendorId: Types.ObjectId | null | undefined): boolean {
  if (playerVendorId) return staff.role === "vendor" && String(playerVendorId) === staff.userId;
  return staff.role === "admin";
}

/** The caller's balance that approved withdrawals go into. */
async function myBalance(staff: Staff): Promise<number> {
  const me = await User.findById(staff.userId).select("balance vendorBalance").lean();
  return (staff.role === "vendor" ? me?.vendorBalance : me?.balance) ?? 0;
}

/** GET /api/admin/withdrawals?status=pending|approved|rejected|cancelled|all */
export async function listWithdrawals(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const status = String(req.query.status ?? "pending");
  // a Vendor: only its own players' requests
  const scoped = await scopedPlayerIds(staff);
  const scope: Record<string, unknown> = scoped === null ? {} : { userId: { $in: scoped } };
  const filter = { ...scope, ...(STATUSES.includes(status as WithdrawalStatus) ? { status } : {}) };

  const [requests, pendingAgg, approvedAgg, balance] = await Promise.all([
    WithdrawalRequest.find(filter).sort({ createdAt: -1 }).limit(200).lean(),
    WithdrawalRequest.aggregate([
      { $match: { ...scope, status: "pending" } },
      { $group: { _id: null, count: { $sum: 1 }, total: { $sum: "$amount" } } },
    ]),
    WithdrawalRequest.aggregate([
      { $match: { ...scope, status: "approved" } },
      { $group: { _id: null, count: { $sum: 1 }, total: { $sum: "$amount" }, fees: { $sum: "$fee" }, payouts: { $sum: "$payout" } } },
    ]),
    myBalance(staff),
  ]);

  // the players' balances right now, so the approver can see whether a pending request is still covered
  const players = await User.find({ _id: { $in: [...new Set(requests.map((r) => String(r.userId)))] } })
    .select("balance fullName deletedAt vendorId")
    .lean();
  const byId = new Map(players.map((p) => [String(p._id), p]));
  const vendorIds = [...new Set(players.map((p) => (p.vendorId ? String(p.vendorId) : null)).filter(Boolean))] as string[];
  const vendors = await User.find({ _id: { $in: vendorIds } }).select("username").lean();
  const vendorName = new Map(vendors.map((v) => [String(v._id), v.username]));

  res.json({
    myBalance: balance,
    balanceLabel: staff.role === "vendor" ? "Your vendor balance" : "Your balance",
    pending: { count: pendingAgg[0]?.count ?? 0, total: roundCents(pendingAgg[0]?.total ?? 0) },
    approved: {
      count: approvedAgg[0]?.count ?? 0,
      total: roundCents(approvedAgg[0]?.total ?? 0),
      fees: roundCents(approvedAgg[0]?.fees ?? 0),
      payouts: roundCents(approvedAgg[0]?.payouts ?? 0),
    },
    requests: requests.map((r) => {
      const player = byId.get(String(r.userId));
      const playerVendor = player?.vendorId ?? r.vendorId ?? null;
      return {
        id: String(r._id),
        userId: player && !player.deletedAt ? String(r.userId) : null,
        username: r.username,
        fullName: player?.fullName ?? null,
        vendorUsername: playerVendor ? vendorName.get(String(playerVendor)) ?? null : null,
        playerBalance: player ? player.balance : null,
        inGame: inGameOf(String(r.userId)),
        amount: r.amount,
        feePercent: r.feePercent,
        fee: r.fee,
        payout: r.payout,
        status: r.status,
        balanceAtRequest: r.balanceAtRequest,
        playerBalanceAfter: r.playerBalanceAfter,
        reviewedByUsername: r.reviewedByUsername,
        reviewedAt: r.reviewedAt,
        note: r.note,
        createdAt: r.createdAt,
        /** This caller may approve / reject it (the player's Vendor; the admin for players without one). */
        canDecide: r.status === "pending" && canDecide(staff, playerVendor),
      };
    }),
  });
}

/** Loads a pending request and checks the caller may decide it. Sends the error and returns null if not. */
async function loadForDecision(req: Request, res: Response) {
  const { id } = req.params;
  if (!Types.ObjectId.isValid(id)) return void res.status(404).json({ error: "Request not found" }), null;
  const request = await WithdrawalRequest.findById(id).lean();
  const player = request ? await User.findById(request.userId).select("vendorId").lean() : null;
  const playerVendor = player?.vendorId ?? request?.vendorId ?? null;
  // a Vendor never learns about other Vendors' requests
  if (!request || (req.staff!.role === "vendor" && String(playerVendor) !== req.staff!.userId)) {
    return void res.status(404).json({ error: "Request not found" }), null;
  }
  if (!canDecide(req.staff!, playerVendor)) {
    return void res.status(403).json({ error: "This player's withdrawals are approved by their vendor" }), null;
  }
  if (request.status !== "pending") return void res.status(409).json({ error: "This request is no longer pending" }), null;
  return { request, playerVendor };
}

/** POST /api/admin/withdrawals/:id/approve */
export async function approveWithdrawal(req: Request, res: Response): Promise<void> {
  const loaded = await loadForDecision(req, res);
  if (!loaded) return;
  const { playerVendor } = loaded;
  const id = String(loaded.request._id);
  const staff = req.staff!;
  // The game keeps its own running balance while the player is in it — a change now would be lost.
  if (inGameOf(String(loaded.request.userId))) {
    return void res.status(409).json({ error: PLAYER_IN_GAME_ERROR, code: "PLAYER_IN_GAME" });
  }

  // Claim the request first, so two clicks can't approve it twice.
  const request = await WithdrawalRequest.findOneAndUpdate(
    { _id: id, status: "pending" },
    { $set: { status: "approved", reviewedBy: staff.userId, reviewedByUsername: staff.username, reviewedAt: new Date() } },
    { new: true }
  );
  if (!request) return void res.status(409).json({ error: "This request is no longer pending" });
  const unclaim = () =>
    WithdrawalRequest.updateOne(
      { _id: id, status: "approved" },
      { $set: { status: "pending", reviewedBy: null, reviewedByUsername: null, reviewedAt: null } }
    );

  const amount = request.amount;
  const player = await User.findOneAndUpdate(
    { _id: request.userId, deletedAt: null, balance: { $gte: amount } },
    addToBalance(-amount),
    { new: true }
  )
    .select("balance username")
    .lean();
  if (!player) {
    await unclaim();
    const existing = await User.findOne({ _id: request.userId, deletedAt: null }).select("balance").lean();
    if (!existing) return void res.status(404).json({ error: "The player's account no longer exists — reject this request" });
    return void res.status(400).json({
      error: `The player's balance is now $${existing.balance.toFixed(2)}, less than the $${amount.toFixed(2)} requested. Reject the request instead.`,
      code: "PLAYER_BALANCE_LOW",
    });
  }
  const playerBefore = roundCents(player.balance + amount);
  const undoPlayer = () => User.updateOne({ _id: request.userId }, addToBalance(amount));

  let adjustment;
  try {
    adjustment = await BalanceAdjustment.create({
      userId: request.userId,
      previousBalance: playerBefore,
      newBalance: player.balance,
      delta: -amount,
      createdBy: staff.userId,
      type: "withdrawal",
      username: player.username,
      createdByUsername: staff.username,
    });
  } catch (err) {
    // a balance change must never go unrecorded
    await undoPlayer();
    await unclaim();
    throw err;
  }

  // the amount goes to the approver: the Vendor's vendor balance, or the admin's own balance
  let before: number;
  let after: number;
  if (playerVendor) {
    const moved = await moveVendorBalance(playerVendor, amount);
    if (!moved) {
      await BalanceAdjustment.deleteOne({ _id: adjustment._id });
      await undoPlayer();
      await unclaim();
      return void res.status(404).json({ error: "Vendor account not found" });
    }
    before = moved.previousBalance;
    after = moved.newBalance;
    await recordVendorBalance({
      vendorId: playerVendor,
      type: "player_withdrawal",
      delta: amount,
      previousBalance: moved.previousBalance,
      newBalance: moved.newBalance,
      vendorUsername: moved.username,
      createdBy: staff.userId,
      createdByUsername: staff.username,
      playerId: request.userId,
      playerUsername: player.username,
    }).catch((err) => console.error("Could not record a vendor balance move", err));
  } else {
    const admin = await User.findByIdAndUpdate(staff.userId, addToBalance(amount), { new: true }).select("balance").lean();
    if (!admin) {
      await BalanceAdjustment.deleteOne({ _id: adjustment._id });
      await undoPlayer();
      await unclaim();
      return void res.status(404).json({ error: "Admin account not found" });
    }
    before = roundCents(admin.balance - amount);
    after = admin.balance;
  }

  request.playerBalanceBefore = playerBefore;
  request.playerBalanceAfter = player.balance;
  request.adminBalanceBefore = before;
  request.adminBalanceAfter = after;
  await request.save();

  emitBalanceEvent({
    userId: String(request.userId),
    previousBalance: playerBefore,
    newBalance: player.balance,
    delta: -amount,
    createdAt: adjustment.createdAt.toISOString(),
  });

  res.json({ ok: true, myBalance: after, playerBalance: player.balance });
}

/** POST /api/admin/withdrawals/:id/reject { note? } */
export async function rejectWithdrawal(req: Request, res: Response): Promise<void> {
  const rawNote = req.body?.note;
  if (rawNote !== undefined && rawNote !== null && typeof rawNote !== "string") {
    return void res.status(400).json({ error: "Invalid reason" });
  }
  const note = (rawNote ?? "").trim().slice(0, 200) || null;
  const loaded = await loadForDecision(req, res);
  if (!loaded) return;

  const request = await WithdrawalRequest.findOneAndUpdate(
    { _id: loaded.request._id, status: "pending" },
    { $set: { status: "rejected", note, reviewedBy: req.staff!.userId, reviewedByUsername: req.staff!.username, reviewedAt: new Date() } },
    { new: true }
  ).lean();
  if (!request) return void res.status(409).json({ error: "This request is no longer pending" });
  res.json({ ok: true });
}

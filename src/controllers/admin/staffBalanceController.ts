import { Request, Response } from "express";
import { Types } from "mongoose";
import { User } from "../../models/User";
import { VendorBalanceEntry, type VendorBalanceEntryType } from "../../models/VendorBalanceEntry";
import { BALANCE_ROLES, moveVendorBalance, recordVendorBalance } from "../../services/vendorBalance";

/**
 * The balance chain: the admin gives balance to its distributors, a distributor to its
 * sub-distributors, a sub-distributor to its vendors (who give it to their players — usersController).
 * Each account gives only to the accounts DIRECTLY under it, out of its own balance (the admin has no
 * limit), and can take unused balance back (into its own). Every move is recorded on both sides
 * (VendorBalanceEntry: to_child / from_child on the giver, from_parent / parent_takeback on the
 * account below).
 *
 * Reports: each account sees only its OWN moves (GET /balance-report).
 */

const roundCents = (n: number) => Math.round(n * 100) / 100;
const CHILD_ROLE: Record<string, string> = { admin: "distributor", distributor: "sub_distributor", sub_distributor: "vendor" };
const ROLE_LABEL: Record<string, string> = { distributor: "distributor", sub_distributor: "sub-distributor", vendor: "vendor" };

/** The account `id`, if it sits directly under the caller (the admin: its distributors). */
async function directChild(staff: { role: string; userId: string }, id: unknown) {
  if (typeof id !== "string" || !Types.ObjectId.isValid(id)) return null;
  const role = CHILD_ROLE[staff.role];
  if (!role) return null;
  const parent = staff.role === "admin" ? null : new Types.ObjectId(staff.userId);
  return User.findOne({ _id: id, role, parentId: parent }).select("username role vendorBalance deletedAt parentId").lean();
}

/** The account `id` if the caller may look at its balance: its own parent, or the admin (anyone). */
async function viewableAccount(staff: { role: string; userId: string }, id: unknown) {
  if (typeof id !== "string" || !Types.ObjectId.isValid(id)) return null;
  if (staff.role === "admin") return User.findOne({ _id: id, role: { $in: BALANCE_ROLES } }).select("username role vendorBalance deletedAt parentId").lean();
  return directChild(staff, id);
}

const HISTORY_LIMIT = 200;

/** The newest moves of one account's balance (the same rows its own Balance Report shows). */
export async function balanceHistoryOf(accountId: Types.ObjectId | string) {
  const rows = await VendorBalanceEntry.find({ vendorId: accountId }).sort({ createdAt: -1 }).limit(HISTORY_LIMIT).lean();
  return rows.map(toHistoryRow);
}

function toHistoryRow(r: {
  _id: Types.ObjectId;
  type: VendorBalanceEntryType;
  delta: number;
  previousBalance: number;
  newBalance: number;
  playerId?: Types.ObjectId | null;
  playerUsername?: string | null;
  childId?: Types.ObjectId | null;
  childUsername?: string | null;
  createdByUsername?: string | null;
  createdAt: Date;
}) {
  return {
    _id: String(r._id),
    type: r.type,
    delta: r.delta,
    previousBalance: r.previousBalance,
    newBalance: r.newBalance,
    playerId: r.playerId ? String(r.playerId) : null,
    playerUsername: r.playerUsername ?? null,
    childId: r.childId ? String(r.childId) : null,
    childUsername: r.childUsername ?? null,
    createdByUsername: r.createdByUsername ?? null,
    createdAt: r.createdAt,
  };
}

/** GET /api/admin/accounts/:id/balance — an account's balance and history: for its own parent (who
 * can change it) and the admin (view; it changes only its distributors'). */
export async function getAccountBalance(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const account = await viewableAccount(staff, req.params.id);
  if (!account) return void res.status(404).json({ error: "Account not found" });
  const canChange = !account.deletedAt && Boolean(await directChild(staff, req.params.id));
  res.json({ vendorBalance: account.vendorBalance ?? 0, history: await balanceHistoryOf(account._id), canChange });
}

/**
 * POST /api/admin/accounts/:id/balance { action: "add" | "remove", amount } — give balance to an
 * account directly under the caller (out of the caller's own; the admin: no limit), or take unused
 * balance back (into the caller's own). Refused when either side hasn't enough.
 */
export async function adjustAccountBalance(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const { action } = req.body ?? {};
  const amount = Number(req.body?.amount);
  if (action !== "add" && action !== "remove") return void res.status(400).json({ error: 'action must be "add" or "remove"' });
  if (!Number.isFinite(amount) || amount <= 0 || Math.abs(roundCents(amount) - amount) > 1e-9) {
    return void res.status(400).json({ error: "Amount must be above 0 with at most 2 decimal places" });
  }
  const child = await directChild(staff, req.params.id);
  if (!child || child.deletedAt) {
    return void res.status(404).json({ error: "You can only give balance to the accounts directly under you" });
  }
  const isAdmin = staff.role === "admin";
  const me = await User.findById(staff.userId).select("username vendorBalance").lean();
  const myName = me?.username ?? null;
  const add = action === "add";

  // 1) the side the money leaves: the giver when adding (not the admin), the account below when
  //    taking back — each an atomic "only if there's enough" update
  let giverMove: { previousBalance: number; newBalance: number } | null = null;
  let childMove: { previousBalance: number; newBalance: number } | null = null;
  if (add) {
    if (!isAdmin) {
      giverMove = await moveVendorBalance(staff.userId, -amount);
      if (!giverMove) {
        return void res.status(400).json({ error: `Not enough balance — you have $${(me?.vendorBalance ?? 0).toFixed(2)} to give. Ask the account above you to add more.` });
      }
    }
    childMove = await moveVendorBalance(child._id, amount);
    if (!childMove) {
      if (giverMove) await moveVendorBalance(staff.userId, amount);
      return void res.status(400).json({ error: "Couldn't give the balance — please try again." });
    }
  } else {
    childMove = await moveVendorBalance(child._id, -amount);
    if (!childMove) {
      return void res.status(400).json({ error: `Can't take back more than ${child.username} has ($${(child.vendorBalance ?? 0).toFixed(2)})` });
    }
    if (!isAdmin) {
      giverMove = await moveVendorBalance(staff.userId, amount);
      if (!giverMove) {
        await moveVendorBalance(child._id, amount);
        return void res.status(400).json({ error: "Couldn't take the balance back — please try again." });
      }
    }
  }

  // 2) the records — both sides; a move must never go unrecorded, so undo it if they can't be saved
  const saved: Types.ObjectId[] = [];
  try {
    saved.push(
      (
        await recordVendorBalance({
          vendorId: child._id,
          type: add ? "from_parent" : "parent_takeback",
          delta: add ? amount : -amount,
          previousBalance: childMove.previousBalance,
          newBalance: childMove.newBalance,
          vendorUsername: child.username,
          createdBy: staff.userId,
          createdByUsername: myName,
          childId: isAdmin ? null : staff.userId,
          childUsername: isAdmin ? null : myName,
        })
      )._id
    );
    if (giverMove) {
      saved.push(
        (
          await recordVendorBalance({
            vendorId: staff.userId,
            type: add ? "to_child" : "from_child",
            delta: add ? -amount : amount,
            previousBalance: giverMove.previousBalance,
            newBalance: giverMove.newBalance,
            vendorUsername: myName,
            createdBy: staff.userId,
            createdByUsername: myName,
            childId: child._id,
            childUsername: child.username,
          })
        )._id
      );
    }
  } catch (err) {
    await VendorBalanceEntry.deleteMany({ _id: { $in: saved } }).catch(() => {});
    await moveVendorBalance(child._id, add ? -amount : amount);
    if (giverMove) await moveVendorBalance(staff.userId, add ? amount : -amount);
    throw err;
  }

  res.json({ vendorBalance: childMove.newBalance, myBalance: giverMove ? giverMove.newBalance : null });
}

const REPORT_PAGE_SIZE = 10;

/**
 * GET /api/admin/balance-report?page= — the caller's OWN balance moves, newest first, 10 a page.
 * A distributor / sub-distributor / vendor: its balance's history (what it received, gave, took
 * back). The admin (no balance of its own): what it gave its distributors and took back.
 */
export async function getBalanceReport(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const isAdmin = staff.role === "admin";
  const me = new Types.ObjectId(staff.userId);
  const filter = isAdmin ? { createdBy: me, type: { $in: ["from_parent", "parent_takeback", "admin_add", "admin_remove"] } } : { vendorId: me };

  const [total, sums] = await Promise.all([
    VendorBalanceEntry.countDocuments(filter),
    VendorBalanceEntry.aggregate<{ _id: null; in: number; out: number }>([
      { $match: filter },
      {
        $group: {
          _id: null,
          in: { $sum: { $cond: [{ $gt: ["$delta", 0] }, "$delta", 0] } },
          out: { $sum: { $cond: [{ $lt: ["$delta", 0] }, "$delta", 0] } },
        },
      },
    ]),
  ]);
  const pages = Math.max(1, Math.ceil(total / REPORT_PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(req.query.page)) || 1));
  const rows = await VendorBalanceEntry.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .skip((page - 1) * REPORT_PAGE_SIZE)
    .limit(REPORT_PAGE_SIZE)
    .lean();

  const mine = isAdmin ? null : await User.findById(me).select("vendorBalance").lean();
  res.json({
    // the admin's rows are stored on the account below: turn them round to read from the admin's side
    rows: rows.map((r) => {
      const row = toHistoryRow(r);
      if (!isAdmin) return row;
      const gave = r.delta > 0;
      return {
        ...row,
        type: gave ? "to_child" : "from_child",
        delta: -r.delta,
        childId: String(r.vendorId),
        childUsername: r.vendorUsername,
        // the admin has no balance: before / after are the account's
        accountBalanceAfter: r.newBalance,
      };
    }),
    total,
    // admin: what it gave (out) and took back (in) — turned round the same way
    totalIn: roundCents(isAdmin ? -(sums[0]?.out ?? 0) : sums[0]?.in ?? 0),
    totalOut: roundCents(isAdmin ? sums[0]?.in ?? 0 : -(sums[0]?.out ?? 0)),
    myBalance: isAdmin ? null : mine?.vendorBalance ?? 0,
    page,
    pages,
    pageSize: REPORT_PAGE_SIZE,
    childLabel: ROLE_LABEL[CHILD_ROLE[staff.role]] ?? null,
  });
}

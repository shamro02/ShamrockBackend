import { Request, Response } from "express";
import { Types } from "mongoose";
import bcrypt from "bcryptjs";
import { User } from "../../models/User";
import { BalanceAdjustment } from "../../models/BalanceAdjustment";
import { Transaction } from "../../models/Transaction";
import { SpinHistory } from "../../models/SpinHistory";
import { ForcedOutcome } from "../../models/ForcedOutcome";
import { generateNumericCode } from "../../utils/generateCredentials";
import { USERNAME_RE, USERNAME_RULE, USERNAME_TAKEN, isUsernameTaken, retireUsername } from "../../utils/usernames";
import { isOnline, listOnlineUserIds } from "../../realtime/presence";
import { inGameOf, PLAYER_IN_GAME_ERROR } from "../../realtime/inGame";
import { emitBalanceEvent } from "../../realtime/eventBus";
import { env } from "../../config/env";
import { encryptPassword, decryptPassword } from "../../utils/passwordVault";
import { canAccess, playerInScope, playerScope, Staff, vendorFilter as byVendorFilter, isPartnerRole } from "../../middleware/requireStaff";
import { moveVendorBalance, notEnoughVendorBalance, recordVendorBalance, vendorBalanceOf } from "../../services/vendorBalance";

/**
 * Players in the dashboard. The admin reaches every player; a Vendor only its own (every action
 * below checks that — a Vendor asking for another Vendor's player gets "not found").
 */

/** Decrypts the stored password (if present) into a plain `password` field, dropping the raw
 * ciphertext. Only shown to the admin and to Vendors with players.view_password. */
function withPlainPassword<T extends { passwordEncrypted?: string | null }>(
  user: T,
  staff?: Staff
): Omit<T, "passwordEncrypted"> & { password: string | null } {
  const { passwordEncrypted, ...rest } = user;
  const allowed = !staff || canAccess(staff, "players.view_password");
  return { ...rest, password: allowed && passwordEncrypted ? decryptPassword(passwordEncrypted) : null };
}

/** False (and a 404 sent) when the player isn't this staff member's to manage. */
async function ensureInScope(req: Request, res: Response): Promise<boolean> {
  if (await playerInScope(req.staff!, req.params.id)) return true;
  res.status(404).json({ error: "User not found" });
  return false;
}

async function generateUniqueUsername(): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = generateNumericCode(6);
    if (!(await isUsernameTaken(candidate))) return candidate;
  }
  throw new Error("Could not generate a unique username");
}

/** Players per page on the Players page (?page=); the most a page may ask for. */
const PLAYERS_PAGE_SIZE = 10;
const PLAYERS_PAGE_MAX = 200;

/** "YYYY-MM-DD" → that day's local midnight, or null when missing or not a real date. */
function parseDay(v: unknown): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ""));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null;
}

/** ?sort= keys the Players table can order by (anything else = newest first). */
const PLAYER_SORTS: Record<string, string> = {
  username: "username",
  nickname: "fullName",
  balance: "balance",
  status: "disabled",
  joined: "createdAt",
};

export async function listUsers(req: Request, res: Response): Promise<void> {
  const status = String(req.query.status ?? "active");
  // active = not deleted (switched-off players too) · enabled = not deleted and not switched off
  const filter =
    status === "deleted"
      ? { deletedAt: { $ne: null } }
      : status === "all"
        ? {}
        : status === "enabled"
          ? { deletedAt: null, disabled: { $ne: true } }
          : { deletedAt: null };

  // Admin: every player · distributor / sub-distributor: the players under it · a vendor: its own.
  // Optionally one vendor's (?vendorId=) — only a vendor within the caller's view.
  const vendorFilter = (await byVendorFilter(req.staff!, req.query.vendorId)) ?? {};
  // ?q= — part of the username or of the nickname (case ignored)
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 64) : "";
  const qRegex = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  const search = q ? { $or: [{ username: qRegex }, { fullName: qRegex }] } : {};
  // ?online=online|offline — who is connected right now
  const onlineWanted = req.query.online === "online" || req.query.online === "offline" ? String(req.query.online) : null;
  const onlineIds = onlineWanted ? listOnlineUserIds().filter((id) => Types.ObjectId.isValid(id)).map((id) => new Types.ObjectId(id)) : [];
  const onlineFilter = onlineWanted ? { _id: onlineWanted === "online" ? { $in: onlineIds } : { $nin: onlineIds } } : {};
  // ?from= / ?to= (YYYY-MM-DD, both days included) — when the player joined
  const from = parseDay(req.query.from);
  const to = parseDay(req.query.to);
  const joined =
    from || to
      ? { createdAt: { ...(from ? { $gte: from } : {}), ...(to ? { $lt: new Date(to.getFullYear(), to.getMonth(), to.getDate() + 1) } : {}) } }
      : {};
  const query = { ...filter, ...playerScope(req.staff!), ...vendorFilter, ...search, ...onlineFilter, ...joined };
  // ?sort= &dir=asc|desc
  const sortField = PLAYER_SORTS[String(req.query.sort)];
  const sortDir = req.query.dir === "asc" ? 1 : -1;
  const order: Record<string, 1 | -1> = sortField ? { [sortField]: sortDir, _id: -1 } : { createdAt: -1, _id: -1 };

  // ?page= (from 1) — one page of players plus the total; without it, every player (other pages
  // such as the Jackpot, Player Rewards and Vendor Report lists use that).
  const paged = req.query.page !== undefined;
  const pageSize = Math.min(PLAYERS_PAGE_MAX, Math.max(1, Math.floor(Number(req.query.limit)) || PLAYERS_PAGE_SIZE));
  const total = paged ? await User.countDocuments(query) : 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = paged ? Math.min(pages, Math.max(1, Math.floor(Number(req.query.page)) || 1)) : 1;

  let find = User.find(query).sort(order).select("-passwordHash +passwordEncrypted");
  if (paged) find = find.skip((page - 1) * pageSize).limit(pageSize);
  const users = await find;
  // The Vendor each player belongs to, by username (for the Players table).
  const vendorIds = [...new Set(users.map((u) => (u.vendorId ? String(u.vendorId) : "")).filter(Boolean))];
  const vendors = await User.find({ _id: { $in: vendorIds }, role: "vendor" }).select("username").lean();
  const vendorNames = new Map(vendors.map((v) => [String(v._id), v.username]));
  res.json({
    users: users.map((u) =>
      withPlainPassword({
        ...u.toObject(),
        vendorUsername: u.vendorId ? vendorNames.get(String(u.vendorId)) ?? null : null,
        online: isOnline(String(u._id)),
        inGame: inGameOf(String(u._id)),
      }, req.staff)
    ),
    ...(paged ? { total, page, pageSize, pages } : {}),
  });
}

/** A player's password, when the creator chooses it (or a player changes it). */
export const PLAYER_PASSWORD_MIN = 6;

export async function onlineNow(req: Request, res: Response): Promise<void> {
  const users = await User.find({ deletedAt: null, ...playerScope(req.staff!) }).select("-passwordHash");
  const online = users.filter((u) => isOnline(String(u._id)));
  res.json({ users: online });
}

export async function createUser(req: Request, res: Response): Promise<void> {
  // Players are created by their vendor (or the Super Admin) — never by a distributor /
  // sub-distributor, which only watches the players under it.
  if (isPartnerRole(req.staff?.role)) {
    res.status(403).json({ error: "Players are created by their vendor" });
    return;
  }
  const { fullName, phone, email, startingBalance } = req.body ?? {};
  const balance = Number.isFinite(Number(startingBalance)) ? Number(startingBalance) : env.startingBalance;

  // The creator may choose the username and / or password; whatever is left empty is generated.
  // A username is given out once, ever (utils/usernames.ts).
  const wantedUsername = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const wantedPassword = typeof req.body?.password === "string" ? req.body.password : "";
  if (wantedUsername) {
    if (!USERNAME_RE.test(wantedUsername)) {
      res.status(400).json({ error: USERNAME_RULE });
      return;
    }
    if (await isUsernameTaken(wantedUsername)) {
      res.status(409).json({ error: USERNAME_TAKEN });
      return;
    }
  }
  if (wantedPassword) {
    if (wantedPassword.length < PLAYER_PASSWORD_MIN) {
      res.status(400).json({ error: `Password must be at least ${PLAYER_PASSWORD_MIN} characters` });
      return;
    }
    if (wantedPassword.length > 128) {
      res.status(400).json({ error: "Password is too long" });
      return;
    }
    if (wantedPassword !== req.body?.confirmPassword) {
      res.status(400).json({ error: "Passwords don't match" });
      return;
    }
  }

  if (balance < 0) {
    res.status(400).json({ error: "startingBalance must be non-negative" });
    return;
  }
  // A starting balance is money added — a Vendor needs balance.add for it.
  if (balance > 0 && !canAccess(req.staff, "balance.add")) {
    res.status(403).json({ error: "You don't have access to add money — set the starting balance to 0" });
    return;
  }
  // Every player belongs to a Vendor: a Vendor's new player is its own; the admin must pick one.
  let vendorId: string;
  if (req.staff?.role === "vendor") {
    vendorId = req.staff.userId;
  } else {
    const chosen = req.body?.vendorId;
    const vendor =
      typeof chosen === "string" && Types.ObjectId.isValid(chosen)
        ? await User.findOne({ _id: chosen, role: "vendor", deletedAt: null, disabled: false }).select("_id").lean()
        : null;
    if (!vendor) {
      res.status(400).json({ error: "Choose the vendor this player belongs to" });
      return;
    }
    vendorId = String(vendor._id);
  }

  // A starting balance comes out of the Vendor's balance (the money the admin assigned it) —
  // refused when the Vendor hasn't enough.
  const startTake = balance > 0 ? await moveVendorBalance(vendorId, -balance) : null;
  if (balance > 0 && !startTake) {
    res.status(400).json({ error: notEnoughVendorBalance(await vendorBalanceOf(vendorId)), code: "VENDOR_BALANCE_LOW" });
    return;
  }

  const username = wantedUsername || (await generateUniqueUsername());
  const password = wantedPassword || generateNumericCode(6);
  const passwordHash = await bcrypt.hash(password, 10);

  let user;
  try {
    user = await User.create({
      username,
      email: typeof email === "string" && email.trim() ? email.trim().toLowerCase() : null,
      phone: typeof phone === "string" && phone.trim() ? phone.trim() : null,
      fullName: typeof fullName === "string" && fullName.trim() ? fullName.trim() : null,
      passwordHash,
      passwordEncrypted: encryptPassword(password),
      balance,
      role: "user",
      vendorId,
    });
  } catch (err) {
    // The player wasn't created — give the Vendor its money back.
    if (startTake) await moveVendorBalance(vendorId, balance);
    // the same username chosen twice at the same moment: the database's unique index refused one
    if ((err as { code?: number })?.code === 11000) {
      res.status(409).json({ error: USERNAME_TAKEN });
      return;
    }
    throw err;
  }

  if (balance > 0) {
    const admin = await User.findById(req.userId).select("username").lean();
    if (startTake) {
      await recordVendorBalance({
        vendorId,
        type: "to_player",
        delta: -balance,
        previousBalance: startTake.previousBalance,
        newBalance: startTake.newBalance,
        vendorUsername: startTake.username,
        createdBy: req.userId!,
        createdByUsername: admin?.username ?? null,
        playerId: user._id,
        playerUsername: username,
      }).catch((err) => console.error("Could not record the vendor balance for a starting balance", err));
    }
    // Not fatal: failing here would lose the one-time credentials in the response below.
    const adjustment = await BalanceAdjustment.create({
      userId: user._id,
      previousBalance: 0,
      newBalance: balance,
      delta: balance,
      createdBy: req.userId,
      type: "starting_balance",
      username,
      createdByUsername: admin?.username ?? null,
    }).catch((err) => {
      console.error("Could not record starting balance", err);
      return null;
    });
    // Transactions Report: the starting balance is money added (shown as "Starting balance")
    await Transaction.create({
      type: "starting",
      amount: balance,
      playerId: user._id,
      vendorId,
      playerBalanceBefore: 0,
      playerBalanceAfter: balance,
      vendorBalanceBefore: startTake?.previousBalance ?? null,
      vendorBalanceAfter: startTake?.newBalance ?? null,
      createdBy: req.userId,
      playerUsername: username,
      vendorUsername: startTake?.username ?? null,
      createdByUsername: admin?.username ?? null,
      adjustmentId: adjustment?._id ?? null,
      createdAt: adjustment?.createdAt ?? new Date(),
    }).catch((err) => console.error("Could not record a starting balance transaction", err));
  }

  res.status(201).json({
    user: withPlainPassword({ ...user.toObject(), passwordHash: undefined }, req.staff),
    credentials: { username, password },
  });
}

export async function getUser(req: Request, res: Response): Promise<void> {
  if (!(await ensureInScope(req, res))) return;
  const { id } = req.params;
  const user = await User.findById(id).select("-passwordHash +passwordEncrypted");
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const [balanceHistory, spins, pendingForcedOutcomes] = await Promise.all([
    BalanceAdjustment.find({ userId: id }).sort({ createdAt: -1 }).limit(50),
    SpinHistory.find({ userId: id }).sort({ createdAt: -1 }).limit(50),
    // pending Rewards — Super Admin only
    req.staff?.role === "admin"
      ? ForcedOutcome.find({ userId: id, status: "pending" }).sort({ createdAt: -1 })
      : Promise.resolve([]),
  ]);

  res.json({
    user: withPlainPassword({ ...user.toObject(), online: isOnline(id), inGame: inGameOf(id) }, req.staff),
    balanceHistory,
    spins,
    pendingForcedOutcomes,
  });
}

export async function updateUser(req: Request, res: Response): Promise<void> {
  if (!(await ensureInScope(req, res))) return;
  const { id } = req.params;
  const { fullName, phone, email } = req.body ?? {};

  const update: Record<string, unknown> = {};
  const unset: Record<string, ""> = {};

  if (fullName !== undefined) update.fullName = fullName || null;
  if (phone !== undefined) {
    if (phone) update.phone = phone;
    else unset.phone = "";
  }
  if (email !== undefined) {
    if (email) update.email = String(email).toLowerCase();
    else unset.email = "";
  }

  const user = await User.findByIdAndUpdate(
    id,
    { ...(Object.keys(update).length ? { $set: update } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) },
    { new: true }
  ).select("-passwordHash");

  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json({ user });
}

export async function resetPassword(req: Request, res: Response): Promise<void> {
  if (!(await ensureInScope(req, res))) return;
  const { id } = req.params;
  const user = await User.findById(id);
  if (!user || user.deletedAt) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const password = generateNumericCode(6);
  user.passwordHash = await bcrypt.hash(password, 10);
  user.passwordEncrypted = encryptPassword(password);
  await user.save();

  res.json({ credentials: { username: user.username, password } });
}

export async function disableUser(req: Request, res: Response): Promise<void> {
  if (!(await ensureInScope(req, res))) return;
  const { id } = req.params;
  const disabled = Boolean(req.body?.disabled);

  const user = await User.findByIdAndUpdate(id, { disabled }, { new: true }).select("-passwordHash");
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json({ user });
}

export async function deleteUser(req: Request, res: Response): Promise<void> {
  if (!(await ensureInScope(req, res))) return;
  const { id } = req.params;
  // Soft delete: destroy the login credential irreversibly but keep history rows for the record.
  const randomHash = await bcrypt.hash(generateNumericCode(20), 10);

  const user = await User.findByIdAndUpdate(
    id,
    { deletedAt: new Date(), passwordHash: randomHash, passwordEncrypted: null },
    { new: true }
  ).select("-passwordHash");

  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json({ user });
}

export async function purgeUser(req: Request, res: Response): Promise<void> {
  if (!(await ensureInScope(req, res))) return;
  const { id } = req.params;
  const user = await User.findById(id);
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  if (!user.deletedAt) {
    res.status(400).json({ error: "Only already-deleted users can be purged" });
    return;
  }

  await Promise.all([
    SpinHistory.deleteMany({ userId: id }),
    // Balance records outlive the account: the report still needs to show this money moved. Rows
    // saved before names were stored get the player's name now, while it's still known.
    BalanceAdjustment.updateMany({ userId: id, username: null }, { $set: { username: user.username } }),
    ForcedOutcome.deleteMany({ userId: id }),
    User.findByIdAndDelete(id),
    // its username is never given out again
    retireUsername(user.username),
  ]);

  res.status(204).send();
}

const roundCents = (n: number) => Math.round(n * 100) / 100;

/**
 * Adds to or removes from a player's balance as one atomic update, so it can't overwrite a spin
 * being applied at the same moment (see services/spinBalance.ts). A removal can't take the balance
 * below zero. Every change is recorded with who made it — see balanceReportController.
 */
export async function adjustUserBalance(req: Request, res: Response): Promise<void> {
  const { id } = req.params;
  const { action } = req.body ?? {};
  const amount = Number(req.body?.amount);

  if (action !== "add" && action !== "remove") {
    res.status(400).json({ error: 'action must be "add" or "remove"' });
    return;
  }
  if (!canAccess(req.staff, action === "add" ? "balance.add" : "balance.remove")) {
    res.status(403).json({ error: `You don't have access to ${action} money` });
    return;
  }
  if (!(await ensureInScope(req, res))) return;
  if (!Number.isFinite(amount) || amount <= 0 || Math.abs(roundCents(amount) - amount) > 1e-9) {
    res.status(400).json({ error: "Amount must be above 0 with at most 2 decimal places" });
    return;
  }
  if (!Types.ObjectId.isValid(id)) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  // The game keeps its own running balance while the player is in it — a change now would be lost.
  if (inGameOf(id)) {
    res.status(409).json({ error: PLAYER_IN_GAME_ERROR, code: "PLAYER_IN_GAME" });
    return;
  }

  const delta = action === "add" ? amount : -amount;
  const applyDelta = (d: number) => [{ $set: { balance: { $round: [{ $add: ["$balance", d] }, 2] } } }];
  const admin = await User.findById(req.userId).select("username").lean();

  // The player's Vendor pays for money added (from the balance the admin assigned it — refused
  // when it hasn't enough) and gets back money removed.
  const target = await User.findOne({ _id: id, deletedAt: null }).select("vendorId").lean();
  const vendorId = target?.vendorId ?? null;
  let vendorTake: Awaited<ReturnType<typeof moveVendorBalance>> = null;
  if (vendorId && action === "add") {
    vendorTake = await moveVendorBalance(vendorId, -amount);
    if (!vendorTake) {
      res.status(400).json({ error: notEnoughVendorBalance(await vendorBalanceOf(vendorId)), code: "VENDOR_BALANCE_LOW" });
      return;
    }
  }
  const refundVendor = async () => {
    if (vendorId && vendorTake) await moveVendorBalance(vendorId, amount);
  };

  const user = await User.findOneAndUpdate(
    { _id: id, deletedAt: null, ...(action === "remove" ? { balance: { $gte: amount } } : {}) },
    applyDelta(delta),
    { new: true }
  ).select("-passwordHash");

  if (!user) {
    await refundVendor();
    const existing = await User.findOne({ _id: id, deletedAt: null }).select("balance").lean();
    if (!existing) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    res.status(400).json({ error: `Can't remove more than the player has ($${existing.balance.toFixed(2)})` });
    return;
  }

  const previousBalance = roundCents(user.balance - delta);
  let adjustment;
  try {
    adjustment = await BalanceAdjustment.create({
      userId: user._id,
      previousBalance,
      newBalance: user.balance,
      delta,
      createdBy: req.userId,
      type: action === "add" ? "admin_add" : "admin_remove",
      username: user.username,
      createdByUsername: admin?.username ?? null,
    });
  } catch (err) {
    // A balance change must never go unrecorded — undo it if the record couldn't be saved.
    await User.findByIdAndUpdate(id, applyDelta(-delta));
    await refundVendor();
    throw err;
  }

  // Money taken back from a player returns to its Vendor.
  const vendorMove = vendorTake ?? (vendorId && action === "remove" ? await moveVendorBalance(vendorId, amount) : null);
  if (vendorId && vendorMove) {
    await recordVendorBalance({
      vendorId,
      type: action === "add" ? "to_player" : "from_player",
      delta: action === "add" ? -amount : amount,
      previousBalance: vendorMove.previousBalance,
      newBalance: vendorMove.newBalance,
      vendorUsername: vendorMove.username,
      createdBy: req.userId!,
      createdByUsername: admin?.username ?? null,
      playerId: user._id,
      playerUsername: user.username,
    }).catch((err) => console.error("Could not record a vendor balance move", err));
  }

  // Transactions Report: both sides of the move in one row (never blocks the change itself)
  await Transaction.create({
    type: action === "add" ? "add" : "redeem",
    amount,
    playerId: user._id,
    vendorId,
    playerBalanceBefore: previousBalance,
    playerBalanceAfter: user.balance,
    vendorBalanceBefore: vendorMove?.previousBalance ?? null,
    vendorBalanceAfter: vendorMove?.newBalance ?? null,
    createdBy: req.userId,
    playerUsername: user.username,
    vendorUsername: vendorMove?.username ?? null,
    createdByUsername: admin?.username ?? null,
    adjustmentId: adjustment._id,
    createdAt: adjustment.createdAt,
  }).catch((err) => console.error("Could not record a transaction", err));

  emitBalanceEvent({
    userId: String(user._id),
    previousBalance,
    newBalance: user.balance,
    delta,
    createdAt: adjustment.createdAt.toISOString(),
  });

  res.json({ user: user.toObject() });
}

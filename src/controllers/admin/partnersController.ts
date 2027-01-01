import { USERNAME_TAKEN, isUsernameTaken, retireUsername } from "../../utils/usernames";
import { Request, Response } from "express";
import { Types } from "mongoose";
import bcrypt from "bcryptjs";
import { User } from "../../models/User";
import { PARTNER_ON_BY_DEFAULT_KEYS, permissionsFor } from "../../config/vendorPermissions";
import { encryptPassword } from "../../utils/passwordVault";
import { PartnerRole, Staff } from "../../middleware/requireStaff";
import {
  USERNAME_PATTERN,
  PASSWORD_MIN_LENGTH,
  escapeRegex,
  checkFullName,
  checkEmail,
  checkPhone,
  generatePassword,
  readPassword,
} from "./vendorsController";

/**
 * The staff tree above the vendors: Super Admin → distributor → sub-distributor → vendor → player.
 *
 *  - The Super Admin creates and manages everything.
 *  - A distributor sits directly under the Super Admin; it creates sub-distributors (always under
 *    itself) and sees everything under them.
 *  - A sub-distributor creates vendors (always under itself — vendorsController) and sees
 *    everything under them.
 *
 * Every account stores its `parentId` (the account directly above) and `ancestors` (every account
 * above, top first), so "everything under X" is one query on `ancestors` (middleware/requireStaff.ts).
 * Delete is a soft delete, like vendors; purge removes a deleted account for good. Neither works
 * while the account still has accounts under it.
 */

const FIELDS = "username role fullName email phone permissions vendorBalance parentId ancestors disabled deletedAt createdAt +passwordEncrypted";
const LABEL: Record<PartnerRole, string> = { distributor: "Distributor", sub_distributor: "Sub-distributor" };
/** The role an account of this role sits under (null = directly under the Super Admin). */
const PARENT_ROLE: Record<PartnerRole | "vendor", PartnerRole | null> = {
  distributor: null,
  sub_distributor: "distributor",
  vendor: "sub_distributor",
};

type PartnerDoc = {
  _id: Types.ObjectId;
  username: string;
  role: string;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  permissions?: string[];
  vendorBalance?: number;
  parentId?: Types.ObjectId | null;
  passwordEncrypted?: string | null;
  disabled: boolean;
  deletedAt?: Date | null;
  createdAt: Date;
};

/** What the dashboard shows for a distributor / sub-distributor (never the password hash). The
 * current password only for the Super Admin and the account's own parent. */
function publicPartner(p: PartnerDoc, showPassword: boolean, parentName: string | null = null) {
  return {
    _id: String(p._id),
    role: p.role,
    username: p.username,
    fullName: p.fullName,
    email: p.email,
    phone: p.phone,
    permissions: p.permissions ?? [],
    // the balance it can give the accounts under it (staffBalanceController)
    balance: p.vendorBalance ?? 0,
    parentId: p.parentId ? String(p.parentId) : null,
    parentUsername: parentName,
    password: showPassword ? readPassword(p.passwordEncrypted) : null,
    disabled: p.disabled,
    deletedAt: p.deletedAt ?? null,
    createdAt: p.createdAt,
  };
}

const roleParam = (req: Request): PartnerRole => (req.params.kind === "distributors" ? "distributor" : "sub_distributor");

/**
 * The accounts of `role` this staff member may see: the Super Admin all of them, anyone else only
 * those under it.
 */
function scopeOf(staff: Staff, role: PartnerRole): Record<string, unknown> | null {
  if (staff.role === "admin") return { role };
  if (staff.role === "distributor" && role === "sub_distributor") return { role, ancestors: new Types.ObjectId(staff.userId) };
  return null;
}

/**
 * May this staff member do `action` to this account? The Super Admin always; otherwise only the
 * account's own parent, and only when it was given that permission (accounts.* —
 * config/vendorPermissions.ts), the same way a vendor's player actions are.
 */
export const canManage = (staff: Staff, account: { parentId?: Types.ObjectId | null }, permission: string) =>
  staff.role === "admin" ||
  (account.parentId != null && String(account.parentId) === staff.userId && staff.permissions.includes(permission));

async function findPartner(staff: Staff, role: PartnerRole, id: unknown) {
  if (typeof id !== "string" || !Types.ObjectId.isValid(id)) return null;
  const scope = scopeOf(staff, role);
  if (!scope) return null;
  return User.findOne({ _id: id, ...scope }).select(FIELDS);
}

const notFound = (res: Response, role: PartnerRole) => res.status(404).json({ error: `${LABEL[role]} not found` });
const noAccess = (res: Response) => res.status(403).json({ error: "You don't have access to this" });

/** How many accounts sit directly under this one (any status — a deleted child still belongs to it). */
const childrenOf = (id: Types.ObjectId) => User.countDocuments({ parentId: id, role: { $in: ["sub_distributor", "vendor"] } });

/** GET /api/admin/:kind(distributors|sub-distributors)?status=active|deleted|all[&distributorId=] */
export async function listPartners(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const role = roleParam(req);
  const scope = scopeOf(staff, role);
  if (!scope) return void noAccess(res);
  const status = String(req.query.status ?? "active");
  const statusFilter = status === "deleted" ? { deletedAt: { $ne: null } } : status === "all" ? {} : { deletedAt: null };
  // the Super Admin: one distributor's sub-distributors (?distributorId=)
  const byParent =
    role === "sub_distributor" && staff.role === "admin" && typeof req.query.distributorId === "string" && Types.ObjectId.isValid(req.query.distributorId)
      ? { parentId: new Types.ObjectId(req.query.distributorId) }
      : {};

  const accounts = await User.find({ ...scope, ...statusFilter, ...byParent }).sort({ createdAt: -1 }).select(FIELDS).lean<PartnerDoc[]>();
  const ids = accounts.map((a) => a._id);
  const parentIds = [...new Set(accounts.map((a) => (a.parentId ? String(a.parentId) : "")).filter(Boolean))];

  // what's under each account (not deleted): sub-distributors, vendors and the vendors' players
  const [parents, vendors, subs] = await Promise.all([
    User.find({ _id: { $in: parentIds } }).select("username").lean(),
    User.find({ role: "vendor", deletedAt: null, ancestors: { $in: ids } }).select("_id ancestors").lean(),
    role === "distributor" ? User.find({ role: "sub_distributor", deletedAt: null, parentId: { $in: ids } }).select("parentId").lean() : Promise.resolve([]),
  ]);
  const playerCounts = await User.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: { role: "user", deletedAt: null, vendorId: { $in: vendors.map((v) => v._id) } } },
    { $group: { _id: "$vendorId", n: { $sum: 1 } } },
  ]);
  const playersByVendor = new Map(playerCounts.map((c) => [String(c._id), c.n]));
  const parentName = new Map(parents.map((p) => [String(p._id), p.username]));

  res.json({
    accounts: accounts.map((a) => {
      const id = String(a._id);
      const myVendors = vendors.filter((v) => v.ancestors.some((x) => String(x) === id));
      return {
        ...publicPartner(a, canManage(staff, a, "accounts.view_password"), a.parentId ? parentName.get(String(a.parentId)) ?? null : null),
        subDistributorCount: role === "distributor" ? subs.filter((s) => String(s.parentId) === id).length : undefined,
        vendorCount: myVendors.length,
        playerCount: myVendors.reduce((n, v) => n + (playersByVendor.get(String(v._id)) ?? 0), 0),
      };
    }),
  });
}

/**
 * POST /api/admin/:kind { fullName, username, email?, phone?, password, confirmPassword,
 * permissions[]?, parentId? }
 *  - distributor: Super Admin only;
 *  - sub-distributor: the Super Admin (must choose its distributor: parentId) or a distributor
 *    (always under itself).
 */
export async function createPartner(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const role = roleParam(req);
  const { fullName, username, email, phone, password, confirmPassword, permissions, parentId } = req.body ?? {};

  // where it goes in the tree
  let parent: { _id: Types.ObjectId; ancestors: Types.ObjectId[]; permissions: string[] } | null = null;
  if (role === "distributor") {
    if (staff.role !== "admin") return void noAccess(res);
  } else if (staff.role === "distributor") {
    if (!staff.permissions.includes("accounts.create")) return void noAccess(res);
    const me = await User.findById(staff.userId).select("ancestors permissions").lean();
    if (!me) return void noAccess(res);
    parent = { _id: me._id, ancestors: me.ancestors ?? [], permissions: me.permissions ?? [] };
  } else if (staff.role === "admin") {
    const chosen =
      typeof parentId === "string" && Types.ObjectId.isValid(parentId)
        ? await User.findOne({ _id: parentId, role: "distributor", deletedAt: null }).select("ancestors permissions").lean()
        : null;
    if (!chosen) return void res.status(400).json({ error: "Choose the distributor this sub-distributor belongs to" });
    parent = { _id: chosen._id, ancestors: chosen.ancestors ?? [], permissions: chosen.permissions ?? [] };
  } else {
    return void noAccess(res);
  }

  // anything a sub-distributor may hold; Earnings only when the Super Admin gives it. View passwords
  // (of its own accounts) starts ON — a distributor can't tick or untick it, only the Super Admin can.
  const perms = permissionsFor(permissions, role, staff.role === "admin", PARTNER_ON_BY_DEFAULT_KEYS);
  if (!perms) return void res.status(400).json({ error: "Unknown permission" });

  const name = checkFullName(fullName);
  if (!name.ok) return void res.status(400).json({ error: name.error });
  const uname = typeof username === "string" ? username.trim() : "";
  if (!USERNAME_PATTERN.test(uname)) {
    return void res.status(400).json({ error: "Username must be 3–32 characters: letters, numbers, dot, dash or underscore" });
  }
  const mail = checkEmail(email);
  if (!mail.ok) return void res.status(400).json({ error: mail.error });
  const tel = checkPhone(phone);
  if (!tel.ok) return void res.status(400).json({ error: tel.error });
  if (typeof password !== "string" || password.length < PASSWORD_MIN_LENGTH) {
    return void res.status(400).json({ error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters` });
  }
  if (password.length > 128) return void res.status(400).json({ error: "Password is too long" });
  if (password !== confirmPassword) return void res.status(400).json({ error: "Passwords don't match" });

  // unique across every account in any letter case, and never a purged account's (utils/usernames.ts)
  if (await isUsernameTaken(uname)) {
    return void res.status(409).json({ error: USERNAME_TAKEN });
  }
  if (mail.value && (await User.exists({ email: mail.value }))) {
    return void res.status(409).json({ error: "That email is already used by another account" });
  }
  if (tel.value && (await User.exists({ phone: tel.value }))) {
    return void res.status(409).json({ error: "That phone number is already used by another account" });
  }

  const account = await User.create({
    username: uname,
    fullName: name.value,
    email: mail.value,
    phone: tel.value,
    passwordHash: await bcrypt.hash(password, 10),
    passwordEncrypted: encryptPassword(password),
    role,
    permissions: perms,
    parentId: parent?._id ?? null,
    ancestors: parent ? [...parent.ancestors, parent._id] : [],
    balance: 0,
  });
  res.status(201).json({ account: publicPartner(account.toObject() as PartnerDoc, canManage(staff, account, "accounts.view_password")) });
}

/** PATCH /api/admin/:kind/:id { fullName, email?, phone? } — the Super Admin or the account's parent. */
export async function updatePartner(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const role = roleParam(req);
  const account = await findPartner(staff, role, req.params.id);
  if (!account || account.deletedAt) return void notFound(res, role);
  if (!canManage(staff, account, "accounts.edit")) return void noAccess(res);
  const { fullName, email, phone } = req.body ?? {};
  const name = checkFullName(fullName);
  if (!name.ok) return void res.status(400).json({ error: name.error });
  const mail = checkEmail(email);
  if (!mail.ok) return void res.status(400).json({ error: mail.error });
  const tel = checkPhone(phone);
  if (!tel.ok) return void res.status(400).json({ error: tel.error });
  if (mail.value && (await User.exists({ email: mail.value, _id: { $ne: account._id } }))) {
    return void res.status(409).json({ error: "That email is already used by another account" });
  }
  if (tel.value && (await User.exists({ phone: tel.value, _id: { $ne: account._id } }))) {
    return void res.status(409).json({ error: "That phone number is already used by another account" });
  }
  account.fullName = name.value;
  account.email = mail.value;
  account.phone = tel.value;
  await account.save();
  res.json({ account: publicPartner(account.toObject() as PartnerDoc, canManage(staff, account, "accounts.view_password")) });
}

/** PATCH /api/admin/:kind/:id/permissions { permissions[] } — the Super Admin or the account's
 * parent (anything the account's role may hold, except the Super-Admin-only ones). */
export async function updatePartnerPermissions(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const role = roleParam(req);
  const account = await findPartner(staff, role, req.params.id);
  if (!account || account.deletedAt) return void notFound(res, role);
  if (!canManage(staff, account, "accounts.edit")) return void noAccess(res);
  if (!Array.isArray(req.body?.permissions)) return void res.status(400).json({ error: "permissions must be a list" });
  const perms = permissionsFor(req.body.permissions, role, staff.role === "admin", account.permissions ?? []);
  if (!perms) return void res.status(400).json({ error: "Unknown permission" });
  account.permissions = perms;
  await account.save();
  res.json({ account: publicPartner(account.toObject() as PartnerDoc, canManage(staff, account, "accounts.view_password")) });
}

/** POST /api/admin/:kind/:id/reset-password — a new random password, returned once. */
export async function resetPartnerPassword(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const role = roleParam(req);
  const account = await findPartner(staff, role, req.params.id);
  if (!account || account.deletedAt) return void notFound(res, role);
  if (!canManage(staff, account, "accounts.reset_password")) return void noAccess(res);
  const password = generatePassword();
  account.passwordHash = await bcrypt.hash(password, 10);
  account.passwordEncrypted = encryptPassword(password);
  await account.save();
  res.json({ credentials: { username: account.username, password }, account: publicPartner(account.toObject() as PartnerDoc, canManage(staff, account, "accounts.view_password")) });
}

/** PATCH /api/admin/:kind/:id/disable { disabled: boolean } — switches the account (and so its
 * whole branch: requireStaff) off or on. */
export async function setPartnerDisabled(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const role = roleParam(req);
  if (typeof req.body?.disabled !== "boolean") return void res.status(400).json({ error: "disabled must be true or false" });
  const account = await findPartner(staff, role, req.params.id);
  if (!account || account.deletedAt) return void notFound(res, role);
  if (!canManage(staff, account, "accounts.disable")) return void noAccess(res);
  account.disabled = req.body.disabled;
  await account.save();
  res.json({ account: publicPartner(account.toObject() as PartnerDoc, canManage(staff, account, "accounts.view_password")) });
}

const hasChildrenError = (res: Response, role: PartnerRole, n: number) =>
  res.status(409).json({
    error: `This ${LABEL[role].toLowerCase()} still has ${n} account${n === 1 ? "" : "s"} under it. Move them first.`,
    code: "HAS_CHILDREN",
  });

/** PATCH /api/admin/:kind/:id/delete — soft delete: can't log in, moves to the "Deleted" tab. */
export async function deletePartner(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const role = roleParam(req);
  const account = await findPartner(staff, role, req.params.id);
  if (!account) return void notFound(res, role);
  if (!canManage(staff, account, "accounts.delete")) return void noAccess(res);
  const n = await childrenOf(account._id);
  if (n > 0) return void hasChildrenError(res, role, n);
  if (!account.deletedAt) {
    account.deletedAt = new Date();
    await account.save();
  }
  res.json({ account: publicPartner(account.toObject() as PartnerDoc, canManage(staff, account, "accounts.view_password")) });
}

/** DELETE /api/admin/:kind/:id/purge — removes an already-deleted account for good (Super Admin). */
export async function purgePartner(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const role = roleParam(req);
  if (staff.role !== "admin") return void noAccess(res);
  const account = await findPartner(staff, role, req.params.id);
  if (!account) return void notFound(res, role);
  if (!account.deletedAt) return void res.status(400).json({ error: `Delete the ${LABEL[role].toLowerCase()} first, then purge it` });
  const n = await childrenOf(account._id);
  if (n > 0) return void hasChildrenError(res, role, n);
  await User.deleteOne({ _id: account._id, role });
  await retireUsername(account.username);
  res.status(204).send();
}

// ---------------- the tree ----------------

interface TreeNode {
  id: string;
  role: "distributor" | "sub_distributor" | "vendor";
  username: string;
  fullName: string | null;
  disabled: boolean;
  playerCount: number;
  children: TreeNode[];
}

/**
 * GET /api/admin/hierarchy/tree — the staff tree (accounts not deleted): the Super Admin sees all of
 * it, plus `unassigned` (vendors not placed under a sub-distributor yet); a distributor /
 * sub-distributor sees its own branch. For the tree view and the dashboard's filters.
 */
export async function getTree(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  if (staff.role === "vendor") return void noAccess(res);
  const me = staff.role === "admin" ? null : new Types.ObjectId(staff.userId);
  const accounts = await User.find({
    role: { $in: ["distributor", "sub_distributor", "vendor"] },
    deletedAt: null,
    ...(me ? { ancestors: me } : {}),
  })
    .select("username fullName role parentId disabled")
    .sort({ username: 1 })
    .lean();
  const vendorIds = accounts.filter((a) => a.role === "vendor").map((a) => a._id);
  const counts = await User.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: { role: "user", deletedAt: null, vendorId: { $in: vendorIds } } },
    { $group: { _id: "$vendorId", n: { $sum: 1 } } },
  ]);
  const players = new Map(counts.map((c) => [String(c._id), c.n]));

  const nodes = new Map<string, TreeNode>();
  for (const a of accounts) {
    nodes.set(String(a._id), {
      id: String(a._id),
      role: a.role as TreeNode["role"],
      username: a.username,
      fullName: a.fullName ?? null,
      disabled: a.disabled,
      playerCount: a.role === "vendor" ? players.get(String(a._id)) ?? 0 : 0,
      children: [],
    });
  }
  const roots: TreeNode[] = [];
  const unassigned: TreeNode[] = [];
  for (const a of accounts) {
    const node = nodes.get(String(a._id))!;
    const parent = a.parentId ? nodes.get(String(a.parentId)) : undefined;
    if (parent) parent.children.push(node);
    else if (me ? String(a.parentId) === staff.userId : a.role === "distributor") roots.push(node);
    else if (!me && a.role === "vendor") unassigned.push(node);
  }
  // totals: a distributor's / sub-distributor's player count is everything under it
  const total = (n: TreeNode): number => (n.role === "vendor" ? n.playerCount : (n.playerCount = n.children.reduce((s, c) => s + total(c), 0)));
  roots.forEach(total);
  res.json({ tree: roots, ...(me ? {} : { unassigned }) });
}

/**
 * POST /api/admin/hierarchy/move { id, parentId } — Super Admin only: puts a vendor under another
 * sub-distributor (its players go with it), or a sub-distributor under another distributor (its
 * vendors and their players go with it). Used to place the vendors from before the tree, and to
 * fix mistakes later.
 */
export async function moveAccount(req: Request, res: Response): Promise<void> {
  if (req.staff?.role !== "admin") return void noAccess(res);
  const { id, parentId } = req.body ?? {};
  if (typeof id !== "string" || !Types.ObjectId.isValid(id) || typeof parentId !== "string" || !Types.ObjectId.isValid(parentId)) {
    return void res.status(400).json({ error: "Choose the account and where to move it" });
  }
  const account = await User.findOne({ _id: id, role: { $in: ["sub_distributor", "vendor"] }, deletedAt: null }).select("role parentId");
  if (!account) return void res.status(404).json({ error: "Account not found" });
  const parentRole = PARENT_ROLE[account.role as "sub_distributor" | "vendor"]!;
  const parent = await User.findOne({ _id: parentId, role: parentRole, deletedAt: null }).select("ancestors").lean();
  if (!parent) {
    return void res.status(400).json({ error: account.role === "vendor" ? "A vendor can only go under a sub-distributor" : "A sub-distributor can only go under a distributor" });
  }
  const ancestors = [...(parent.ancestors ?? []), parent._id];
  account.parentId = parent._id;
  account.ancestors = ancestors;
  await account.save();
  // a sub-distributor's vendors follow it
  if (account.role === "sub_distributor") {
    await User.updateMany({ role: "vendor", parentId: account._id }, { $set: { ancestors: [...ancestors, account._id] } });
  }
  res.json({ ok: true, id: String(account._id), parentId: String(parent._id) });
}

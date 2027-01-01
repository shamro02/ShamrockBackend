import { Request, Response } from "express";
import { SpinHistory } from "../../models/SpinHistory";
import { TigerStrikeSession } from "../../models/TigerStrikeSession";
import { JackpotHit } from "../../models/JackpotHit";
import { JACKPOT_TIER_LABELS } from "../../models/JackpotState";
import { User } from "../../models/User";
import { GameVisit } from "../../models/GameVisit";
import { mintSseTicket, consumeSseTicket } from "../../utils/sseTicket";
import { eventBus } from "../../realtime/eventBus";
import { registerSseClient } from "../../realtime/sse";
import { isStaffRole, playerScope, userIdScope, vendorFilter, vendorFilterIds, vendorIdsUnder } from "../../middleware/requireStaff";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
/** How often a Vendor's live stream re-reads which players are its own (new / moved players). */
const VENDOR_REFRESH_MS = 30_000;

/** One Live Feed row: a spin, a Tiger Strike visit (its totals) or a jackpot payout. */
interface FeedRow {
  _id: string;
  userId: { _id: string; username: string; fullName: string | null } | string | null;
  gameId: string;
  betAmount: number;
  winAmount: number;
  tier: string | null;
  forced: boolean;
  balanceAfter: number | null;
  createdAt: Date;
  kind: "spin" | "tiger-strike" | "jackpot";
  rewardId: string | null;
  sessionId?: string;
  shots?: number;
  active?: boolean;
  jackpotLabel?: string;
  /** The player's Vendor (its username; null = no Vendor). */
  vendor: string | null;
  vendorId: string | null;
}

const dateParam = (v: unknown): Date | null => {
  if (typeof v !== "string" || !v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** The player's Vendor's username (populated through userId → vendorId). */
/** The player's Vendor's id (populated through userId → vendorId). */
const vendorIdOf = (u: unknown): string | null => {
  const v = (u as { vendorId?: { _id?: unknown } | null } | null)?.vendorId;
  return v && typeof v === "object" && v._id ? String(v._id) : null;
};
const vendorOf = (u: unknown): string | null => {
  const v = (u as { vendorId?: { username?: string } | null } | null)?.vendorId;
  return v && typeof v === "object" && typeof v.username === "string" ? v.username : null;
};
/** The player, with its Vendor's username (for the Vendor column). */
const PLAYER_POPULATE = { path: "userId", select: "username fullName vendorId", populate: { path: "vendorId", select: "username" } };

const userRef = (u: unknown): FeedRow["userId"] => {
  const user = u as { _id?: unknown; username?: string; fullName?: string | null } | null;
  return user && user._id ? { _id: String(user._id), username: user.username ?? "", fullName: user.fullName ?? null } : null;
};

/** Which players the request may see and asked for: the staff's own players, the Super Admin's
 * Vendor filter, the search (username or full name). Null = the search matches nobody. */
async function feedScope(req: Request): Promise<Record<string, unknown> | null> {
  const staff = req.staff!;
  const username = typeof req.query.username === "string" ? req.query.username.trim() : "";
  const scope: Record<string, unknown> = { ...(await userIdScope(staff)) };
  // Super Admin: one Vendor's players only (or those without a Vendor)
  const byVendor = await vendorFilter(staff, req.query.vendorId);
  if (byVendor) scope.userId = { $in: await vendorFilterIds(byVendor) };
  if (username) {
    // Escape regex metacharacters so a literal search string (e.g. containing "+") can't break the query.
    const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // username or full name
    const matchingUsers = await User.find({
      ...playerScope(staff),
      ...(byVendor ?? {}),
      $or: [{ username: { $regex: escaped, $options: "i" } }, { fullName: { $regex: escaped, $options: "i" } }],
    }).select("_id");
    if (matchingUsers.length === 0) return null;
    scope.userId = { $in: matchingUsers.map((u) => u._id) };
  }
  return scope;
}

/**
 * Live Feed history — every player for the admin, a Vendor's own players for a Vendor. Newest first,
 * merged from three sources: spins (SpinHistory), Tiger Strike visits (one row per visit, its running
 * totals) and jackpot payouts. Filters: gameId, username (matches the username or full name), from / to (dates); `before` (the oldest
 * row's time) loads the next older page ("Load more"). `hasMore` says whether older rows exist.
 */
export async function getRecentSpins(req: Request, res: Response): Promise<void> {
  const gameId = typeof req.query.gameId === "string" && req.query.gameId ? req.query.gameId : undefined;
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(req.query.limit) || DEFAULT_LIMIT));
  const before = dateParam(req.query.before);
  const from = dateParam(req.query.from);
  const to = dateParam(req.query.to);

  const scope = await feedScope(req);
  if (!scope) {
    res.json({ spins: [], hasMore: false });
    return;
  }

  const time = (): Record<string, Date> | null => {
    const t: Record<string, Date> = {};
    if (before) t.$lt = before;
    if (from) t.$gte = from;
    if (to) t.$lte = to;
    return Object.keys(t).length ? t : null;
  };
  const t = time();
  const wantSpins = gameId !== "tiger-strike";
  const wantTigerStrike = !gameId || gameId === "tiger-strike";
  const wantJackpots = gameId !== "tiger-strike";

  const [spins, tigerStrike, jackpots] = await Promise.all([
    wantSpins
      ? SpinHistory.find({ ...scope, ...(gameId ? { gameId } : {}), ...(t ? { createdAt: t } : {}) })
          .sort({ createdAt: -1 })
          .limit(limit + 1)
          .populate(PLAYER_POPULATE)
          .lean()
      : [],
    wantTigerStrike
      ? TigerStrikeSession.find({ ...scope, hits: { $gt: 0 }, ...(t ? { lastActivityAt: t } : {}) })
          .sort({ lastActivityAt: -1 })
          .limit(limit + 1)
          .select("-species")
          .populate(PLAYER_POPULATE)
          .lean()
      : [],
    wantJackpots
      ? JackpotHit.find({ ...scope, status: "paid", ...(gameId ? { gameId } : {}), ...(t ? { paidAt: t } : {}) })
          .sort({ paidAt: -1 })
          .limit(limit + 1)
          .populate(PLAYER_POPULATE)
          .lean()
      : [],
  ]);

  const rows: FeedRow[] = [
    ...spins.map(
      (s): FeedRow => ({
        _id: String(s._id),
        userId: userRef(s.userId),
        gameId: s.gameId,
        betAmount: s.betAmount,
        winAmount: s.winAmount,
        tier: s.tier ?? null,
        forced: Boolean(s.forced),
        balanceAfter: s.balanceAfter,
        createdAt: s.createdAt,
        kind: "spin",
        rewardId: s.rewardId ? String(s.rewardId) : null,
        vendor: vendorOf(s.userId),
        vendorId: vendorIdOf(s.userId),
      })
    ),
    ...tigerStrike.map(
      (f): FeedRow => ({
        _id: `tiger-strike-${f._id}`,
        userId: userRef(f.userId),
        gameId: f.gameId,
        betAmount: f.wagered,
        winAmount: f.won,
        tier: null,
        forced: false,
        // A closed visit: the balance it ended on; an open one: where its shots have left it.
        balanceAfter: f.endBalance ?? Math.round((f.startBalance - f.wagered + f.won) * 100) / 100,
        createdAt: f.lastActivityAt,
        kind: "tiger-strike",
        rewardId: null,
        sessionId: String(f._id),
        shots: f.hits,
        active: f.status === "active",
        vendor: vendorOf(f.userId),
        vendorId: vendorIdOf(f.userId),
      })
    ),
    ...jackpots.map(
      (j): FeedRow => ({
        _id: `jackpot-${j._id}`,
        userId: userRef(j.userId),
        gameId: j.gameId ?? "",
        betAmount: 0,
        winAmount: j.amount,
        tier: "JACKPOT",
        forced: false,
        balanceAfter: null,
        createdAt: j.paidAt ?? j.updatedAt,
        kind: "jackpot",
        rewardId: null,
        jackpotLabel: JACKPOT_TIER_LABELS[j.tier],
        vendor: vendorOf(j.userId),
        vendorId: vendorIdOf(j.userId),
      })
    ),
  ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  res.json({ spins: rows.slice(0, limit), hasMore: rows.length > limit });
}

/**
 * Search suggestions for the Live Feed: up to SUGGEST_LIMIT players whose username or full name
 * contains `q` — a Vendor's own players only; the Super Admin's `vendorId` filter applies too.
 * Usernames that START with `q` come first.
 */
const SUGGEST_LIMIT = 8;
export async function suggestFeedPlayers(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 50) : "";
  if (!q) {
    res.json({ players: [] });
    return;
  }
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const players = await User.find({
    ...playerScope(staff),
    ...((await vendorFilter(staff, req.query.vendorId)) ?? {}),
    deletedAt: null,
    $or: [{ username: { $regex: escaped, $options: "i" } }, { fullName: { $regex: escaped, $options: "i" } }],
  })
    .select("_id username fullName")
    .limit(50)
    .lean();
  const lower = q.toLowerCase();
  const rank = (u: { username: string }) => (u.username.toLowerCase().startsWith(lower) ? 0 : 1);
  players.sort((a, b) => rank(a) - rank(b) || a.username.localeCompare(b.username));
  res.json({
    players: players.slice(0, SUGGEST_LIMIT).map((u) => ({ id: String(u._id), username: u.username, fullName: u.fullName ?? null })),
  });
}

/** Only reached behind live_feed.view (routes/adminRoutes.ts). */
/** A one-time ticket for the live event stream — every Super Admin / Vendor (routes/adminRoutes.ts). */
export async function getSseTicket(req: Request, res: Response): Promise<void> {
  res.json({ ticket: mintSseTicket(req.userId as string) });
}

const MAX_VISITS = 3000;

/**
 * Live Feed game visits (services/gameVisits.ts): every visit that overlaps from…to — entered before
 * `to` and still open or left after `from`. Same filters as the spins. Oldest first.
 */
export async function getGameVisits(req: Request, res: Response): Promise<void> {
  const gameId = typeof req.query.gameId === "string" && req.query.gameId ? req.query.gameId : undefined;
  const from = dateParam(req.query.from);
  const to = dateParam(req.query.to);
  const scope = await feedScope(req);
  if (!scope) {
    res.json({ visits: [] });
    return;
  }
  const visits = await GameVisit.find({
    ...scope,
    ...(gameId ? { gameId } : {}),
    ...(to ? { enteredAt: { $lte: to } } : {}),
    ...(from ? { $or: [{ exitedAt: null }, { exitedAt: { $gte: from } }] } : {}),
  })
    .sort({ enteredAt: -1 })
    .limit(MAX_VISITS)
    .populate(PLAYER_POPULATE)
    .lean();
  res.json({
    visits: visits.reverse().map((v) => ({
      _id: String(v._id),
      userId: userRef(v.userId),
      gameId: v.gameId,
      enteredAt: v.enteredAt,
      exitedAt: v.exitedAt,
      exitReason: v.exitReason,
      vendor: vendorOf(v.userId),
      vendorId: vendorIdOf(v.userId),
    })),
  });
}

export async function streamEvents(req: Request, res: Response): Promise<void> {
  const ticket = String(req.query.ticket ?? "");
  const claim = consumeSseTicket(ticket);
  if (!claim) {
    res.status(401).json({ error: "Invalid or expired ticket" });
    return;
  }

  // Every Super Admin / Vendor gets live updates (its dashboard pages refresh themselves); a Vendor
  // only ever receives events about its own players (below).
  const user = await User.findById(claim.userId).select("role disabled deletedAt").lean();
  const allowed = !!user && !user.disabled && !user.deletedAt && isStaffRole(user.role);
  if (!allowed) {
    res.status(403).json({ error: "Dashboard access required" });
    return;
  }

  if (user.role === "admin") {
    // + "vendor": Vendor account changes (e.g. a new password) — the Super Admin only
    // + "staffBalance": every account's balance to give (the Super Admin sees them all)
    // + "staffAccount": every staff account's password change (no password in it)
    registerSseClient(req, res, eventBus, ["spin", "balance", "presence", "vendor", "staffBalance", "staffAccount", "visit"]);
    return;
  }

  // Vendor: only events about its own players · distributor / sub-distributor: about the players
  // of every vendor under it (re-read regularly: new players, vendors moved in or out).
  const own = new Set<string>();
  const refresh = async () => {
    const vendorIds = user.role === "vendor" ? [user._id] : await vendorIdsUnder(user._id);
    const players = await User.find({ role: "user", vendorId: { $in: vendorIds } }).select("_id").lean();
    own.clear();
    for (const p of players) own.add(String(p._id));
  };
  await refresh();
  const timer = setInterval(() => void refresh().catch(() => {}), VENDOR_REFRESH_MS);
  req.on("close", () => clearInterval(timer));
  // "staffBalance" / "staffAccount": only its own account and the accounts directly under it
  const me = String(claim.userId);
  registerSseClient(req, res, eventBus, ["spin", "balance", "presence", "staffBalance", "staffAccount", "visit"], (payload) => {
    const p = payload as { userId?: string; accountId?: string; parentId?: string | null };
    if (p?.accountId) return p.accountId === me || p.parentId === me;
    return own.has(String(p?.userId));
  });
}

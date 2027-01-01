import { EventEmitter } from "events";
import { feedTier } from "../gameTiers";
import { User } from "../models/User";

export interface SpinEvent {
  userId: string;
  username: string;
  gameId: string;
  bet: number;
  winAmount: number;
  tier: string | null;
  forced: boolean;
  /** Null when not known (a jackpot payout). */
  balanceAfter: number | null;
  createdAt: string;
  /** spin (default) · tiger-strike = one Tiger Strike visit (its running totals, same sessionId each time) ·
   * jackpot = a jackpot payout. */
  kind?: "spin" | "tiger-strike" | "jackpot";
  /** A Player Reward's free spin. */
  rewardId?: string | null;
  /** Tiger Strike: the visit, and shots fired so far (bet / winAmount are the visit's totals). */
  sessionId?: string;
  shots?: number;
  /** Jackpot: the tier's name (e.g. "Mini"). */
  jackpotLabel?: string;
  /** The player's full name and Vendor (filled in by emitSpinEvent) — the Live Feed searches by the
   * name and filters by the Vendor. */
  fullName?: string | null;
  vendorId?: string | null;
  /** The Vendor's username (null = no Vendor). */
  vendor?: string | null;
}

export interface BalanceEvent {
  userId: string;
  previousBalance: number;
  newBalance: number;
  delta: number;
  createdAt: string;
}

export interface PresenceEvent {
  userId: string;
  online: boolean;
  /** Sent when a player enters (game id) or leaves (null) a game — see realtime/inGame.ts. */
  inGame?: string | null;
}

export const eventBus = new EventEmitter();
// one listener per open dashboard and per player home page (balance stream): no cap
eventBus.setMaxListeners(0);

/** Players' full name and Vendor for the Live Feed, cached briefly so a spin doesn't cost a lookup
 * each time (a renamed / moved player shows the change within PLAYER_INFO_TTL_MS). */
const PLAYER_INFO_TTL_MS = 60_000;
type PlayerInfo = { username?: string; fullName: string | null; vendorId: string | null; vendor: string | null };
const playerInfo = new Map<string, PlayerInfo & { at: number }>();

async function playerInfoOf(userId: string): Promise<PlayerInfo> {
  const hit = playerInfo.get(userId);
  if (hit && Date.now() - hit.at < PLAYER_INFO_TTL_MS) return hit;
  const user = await User.findById(userId).select("username fullName vendorId").populate<{ vendorId: { _id: unknown; username: string } | null }>("vendorId", "username").lean();
  const vendor = user?.vendorId && typeof user.vendorId === "object" ? user.vendorId : null;
  const info: PlayerInfo = { username: user?.username, fullName: user?.fullName ?? null, vendorId: vendor ? String(vendor._id) : null, vendor: vendor?.username ?? null };
  if (playerInfo.size > 5000) playerInfo.clear();
  playerInfo.set(userId, { ...info, at: Date.now() });
  return info;
}

export function emitSpinEvent(payload: SpinEvent): void {
  // The Live Feed's tier, worked out the same way for every game (gameTiers.ts).
  const tier = payload.kind && payload.kind !== "spin" ? payload.tier : feedTier(payload.bet, payload.winAmount, payload.tier);
  const send = (info: Partial<PlayerInfo>) => eventBus.emit("spin", { kind: "spin", ...info, ...payload, tier });
  // a failed lookup still sends the event, just without the name / Vendor
  playerInfoOf(payload.userId).then(send, () => send({}));
}

/** A player entered a game (exitedAt null) or left it — the Live Feed's game visits
 * (services/gameVisits.ts). */
export interface VisitEvent {
  id: string;
  userId: string;
  gameId: string;
  enteredAt: string;
  exitedAt: string | null;
  exitReason: string | null;
  username?: string;
  fullName?: string | null;
  vendorId?: string | null;
  vendor?: string | null;
}

export function emitVisitEvent(payload: VisitEvent): void {
  const send = (info: Partial<PlayerInfo>) => eventBus.emit("visit", { ...info, ...payload });
  playerInfoOf(payload.userId).then(send, () => send({}));
}

export function emitBalanceEvent(payload: BalanceEvent): void {
  eventBus.emit("balance", payload);
}

/** A Vendor account changed (its password, or it was given a Vendor Reward) — sent to the Super Admin's dashboard ONLY (never to
 * Vendors' streams — see feedController.streamEvents); carries no secrets, the page re-fetches. */
export interface VendorEvent {
  vendorId: string;
  change: "password" | "reward";
}

export function emitVendorEvent(payload: VendorEvent): void {
  eventBus.emit("vendor", payload);
}

/** A vendor's / distributor's / sub-distributor's balance to give changed — sent live to that account
 * and to the account directly above it (and the Super Admin), so balances follow everywhere without
 * a reload (feedController.streamEvents). */
export interface StaffBalanceEvent {
  accountId: string;
  /** The account directly above (null: the admin is above it). */
  parentId: string | null;
  balance: number;
}

export function emitStaffBalanceEvent(payload: StaffBalanceEvent): void {
  eventBus.emit("staffBalance", payload);
}

/** A distributor's / sub-distributor's / vendor's password changed (its own Profile) or was saved at
 * its login — sent to the Super Admin and the account directly above it (feedController.streamEvents),
 * whose lists re-fetch it. No password in it. */
export interface StaffAccountEvent {
  accountId: string;
  /** The account directly above (null: the admin is above it). */
  parentId: string | null;
  role: "distributor" | "sub_distributor" | "vendor";
  change: "password";
}

export function emitStaffAccountEvent(payload: StaffAccountEvent): void {
  eventBus.emit("staffAccount", payload);
}

export function emitPresenceEvent(payload: PresenceEvent): void {
  eventBus.emit("presence", payload);
}

/** The Super Admin changed the site switches (maintenance, inspect lock) — every open page is told
 * over its socket (realtime/playerSocket.ts). */
export interface SiteEvent {
  inspectLock: boolean;
  maintenance: boolean;
  maintenanceMessage: string;
}

export function emitSiteEvent(payload: SiteEvent): void {
  eventBus.emit("site", payload);
}

/** A Vendor posted, edited or deleted an announcement — its players' pages re-read theirs. */
export function emitAnnouncementsEvent(vendorId: string): void {
  eventBus.emit("announcements", { vendorId });
}

/** A new login of this account (`sid`) — its other pages are logged out at once. */
export function emitSessionEvent(userId: string, sid: string): void {
  eventBus.emit("session", { userId, sid });
}

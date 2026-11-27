import { EventEmitter } from "events";
import { feedTier } from "../gameTiers";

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
  /** spin (default) · fish = one Fish Game visit (its running totals, same sessionId each time) ·
   * jackpot = a jackpot payout. */
  kind?: "spin" | "fish" | "jackpot";
  /** A Player Reward's free spin. */
  rewardId?: string | null;
  /** Fish: the visit, and shots fired so far (bet / winAmount are the visit's totals). */
  sessionId?: string;
  shots?: number;
  /** Jackpot: the tier's name (e.g. "Mini"). */
  jackpotLabel?: string;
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
eventBus.setMaxListeners(50);

export function emitSpinEvent(payload: SpinEvent): void {
  // The Live Feed's tier, worked out the same way for every game (gameTiers.ts).
  const tier = payload.kind && payload.kind !== "spin" ? payload.tier : feedTier(payload.bet, payload.winAmount, payload.tier);
  eventBus.emit("spin", { kind: "spin", ...payload, tier });
}

export function emitBalanceEvent(payload: BalanceEvent): void {
  eventBus.emit("balance", payload);
}

/** A Vendor account changed (e.g. its password) — sent to the Super Admin's dashboard ONLY (never to
 * Vendors' streams — see feedController.streamEvents); carries no secrets, the page re-fetches. */
export interface VendorEvent {
  vendorId: string;
  change: "password";
}

export function emitVendorEvent(payload: VendorEvent): void {
  eventBus.emit("vendor", payload);
}

export function emitPresenceEvent(payload: PresenceEvent): void {
  eventBus.emit("presence", payload);
}

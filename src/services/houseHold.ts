import { Types } from "mongoose";
import { VendorGameHold } from "../models/VendorGameHold";
import { SpinHistory } from "../models/SpinHistory";
import { ClientRtpConfig } from "../models/ClientRtpConfig";
import { VendorRtpConfig } from "../models/VendorRtpConfig";
import { FishSession } from "../models/FishSession";
import { FishGameConfig } from "../models/FishGameConfig";
import { playerVendorId } from "./vendorAccess";
import { GameHoldSetting } from "../models/GameHoldSetting";
import { noteRecoverySpin, recoveryLeft, RECOVERY_RTP_PERCENT } from "./playerRecovery";

/**
 * Each Vendor's own house hold per game (models/VendorGameHold.ts):
 *   payable += bet × RTP%   for every paid spin of the Vendor's players in that game,
 *   payable −= win          for every win.
 * A win is never credited above what's payable, so:
 *  - a Vendor's players only ever win out of what that Vendor's own players bet in that game —
 *    never out of another Vendor's hold, never out of another game's;
 *  - the house always keeps its (100 − RTP) % of every bet, so a Vendor can't end up below 0.
 * A new Vendor (or a game nobody played yet) starts at 0. The first time a hold is used it's built
 * from the spins already recorded, so existing Vendors keep what they've earned (or lost).
 * Player Rewards (the admin's gifts) are paid in full but taken out of the hold too — it can go
 * below 0 then, and the Vendor's players can't win from it until it's back up.
 */

const NO_VENDOR = "none";
/** Used when a game's config has no RTP target saved. */
export const DEFAULT_HOLD_RTP_PERCENT = 95;
const RTP_CACHE_MS = 60_000;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
const floorCents = (n: number) => Math.floor(n * 100 + 1e-6) / 100;

/** Spin game id → the RTP config it plays on (both Keno games share "keno"). */
const configIdOf = (gameId: string) => (gameId === "hexa-keno" || gameId === "super-keno-balls" ? "keno" : gameId);

type ConfigDoc = { config?: unknown; altConfig?: unknown; useAlt?: boolean } | null | undefined;
function targetOf(doc: ConfigDoc): number | null {
  if (!doc) return null;
  const active = (doc.useAlt && doc.altConfig ? doc.altConfig : doc.config) as Record<string, unknown> | null;
  const t = active?.targetRtpPercent ?? active?.rtpPercent;
  return typeof t === "number" && Number.isFinite(t) ? t : null;
}

const rtpCache = new Map<string, { value: number; expiresAt: number }>();

/** The RTP % the Vendor's players play this game on (its own settings, else the shared ones). */
export async function holdRtpPercent(vendorId: Types.ObjectId | null, gameId: string): Promise<number> {
  const configId = configIdOf(gameId);
  const key = `${vendorId ?? NO_VENDOR}|${configId}`;
  const hit = rtpCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const own = vendorId ? await VendorRtpConfig.findOne({ vendorId, gameId: configId }).lean() : null;
  let raw: number;
  if (configId === "fish-game" && !own) {
    // the fish game keeps its shared settings in their own collection
    const fish = await FishGameConfig.findOne({ gameId: "fish-game" }).select("rtpPercent").lean();
    raw = typeof fish?.rtpPercent === "number" ? fish.rtpPercent : DEFAULT_HOLD_RTP_PERCENT;
  } else {
    const doc = own ?? (await ClientRtpConfig.findOne({ gameId: configId }).lean());
    raw = targetOf(doc) ?? DEFAULT_HOLD_RTP_PERCENT;
  }
  const value = Math.min(Math.max(raw, 0), 100);
  rtpCache.set(key, { value, expiresAt: Date.now() + RTP_CACHE_MS });
  return value;
}

/** Forget cached RTPs (after an admin saves RTP settings). */
export function clearHoldRtpCache(): void {
  rtpCache.clear();
}

const keyOf = (vendorId: Types.ObjectId | null) => (vendorId ? String(vendorId) : NO_VENDOR);

/** The hold document, created (from the spins already recorded) the first time it's needed. */
async function holdDoc(vendorId: Types.ObjectId | null, gameId: string) {
  const vendorKey = keyOf(vendorId);
  const existing = await VendorGameHold.findOne({ vendorKey, gameId }).lean();
  if (existing) return existing;

  const rtp = await holdRtpPercent(vendorId, gameId);
  // the fish game records its play per visit (FishSession), every other game per spin
  const [sums] =
    gameId === "fish-game"
      ? await FishSession.aggregate<{ wagered: number; won: number }>([
          { $match: { vendorId: vendorId ?? null } },
          { $group: { _id: null, wagered: { $sum: "$wagered" }, won: { $sum: "$won" } } },
        ]).allowDiskUse(true)
      : await SpinHistory.aggregate<{ wagered: number; won: number }>([
          { $match: { gameId, vendorId: vendorId ?? null, rewardId: null } },
          { $group: { _id: null, wagered: { $sum: "$betAmount" }, won: { $sum: "$winAmount" } } },
        ]).allowDiskUse(true);
  const wagered = sums?.wagered ?? 0;
  const won = sums?.won ?? 0;
  try {
    await VendorGameHold.create({ vendorKey, gameId, wagered, won, payable: round4((wagered * rtp) / 100 - won) });
  } catch (err: any) {
    if (err?.code !== 11000) throw err; // created at the same moment by another spin — fine
  }
  return (await VendorGameHold.findOne({ vendorKey, gameId }).lean())!;
}

// --- Game Hold mode (models/GameHoldSetting.ts) ----------------------------------------------

/** While paying back, one spin never wins more than this % of the game's max amount (e.g. 5% of
 * $1000 = $50), nor more than the hold has — so the payback spreads over many spins and players. */
export const PAY_SPIN_CAP_PERCENT = 5;
/** …but always at least this many × the spin's bet, so ordinary wins can still land when the max
 * amount is small next to the bet (e.g. max $50, bet $5: $15 per spin, not $2.50). */
export const PAY_SPIN_MIN_BET_X = 3;

/** The most one paid spin may win while paying back. */
function paySpinCap(maxAmount: number, betAmount: number): number {
  return Math.max((maxAmount * PAY_SPIN_CAP_PERCENT) / 100, betAmount * PAY_SPIN_MIN_BET_X);
}
/** How far the RTP slides inside a phase: collecting starts at rtpMin and rises by this share of
 * (rtpMax − rtpMin) as the hold nears the max; paying back starts at rtpMax and falls by it as the
 * hold nears the min — so the change is gradual, never a jump. */
const SLIDE_SHARE = 0.25;
const SETTING_CACHE_MS = 30_000;

export interface GameHoldRules {
  minAmount: number;
  maxAmount: number;
  rtpMin: number;
  rtpMax: number;
}

const settingCache = new Map<string, { value: GameHoldRules | null; expiresAt: number }>();

/** The game's Game Hold setting, or null when it plays normally. */
export async function gameHoldRules(gameId: string): Promise<GameHoldRules | null> {
  const hit = settingCache.get(gameId);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const doc = await GameHoldSetting.findOne({ gameId }).lean();
  const value = doc && doc.enabled ? { minAmount: doc.minAmount, maxAmount: doc.maxAmount, rtpMin: doc.rtpMin, rtpMax: doc.rtpMax } : null;
  settingCache.set(gameId, { value, expiresAt: Date.now() + SETTING_CACHE_MS });
  return value;
}

export function clearGameHoldCache(): void {
  settingCache.clear();
}

/** The RTP % the game should play at right now, for a hold of `pool` in `phase`. */
export function holdTargetRtp(rules: GameHoldRules, phase: "collect" | "pay", pool: number): number {
  const span = Math.max(rules.maxAmount - rules.minAmount, 1e-9);
  const t = Math.min(Math.max((pool - rules.minAmount) / span, 0), 1); // 0 at the min, 1 at the max
  const slide = (rules.rtpMax - rules.rtpMin) * SLIDE_SHARE;
  return phase === "collect" ? rules.rtpMin + slide * t : rules.rtpMax - slide * (1 - t);
}

/** The phase a hold is in, after it changed to `pool`. */
function nextPhase(rules: GameHoldRules, phase: "collect" | "pay", pool: number): "collect" | "pay" {
  if (phase === "collect" && pool >= rules.maxAmount) return "pay";
  if (phase === "pay" && pool <= rules.minAmount) return "collect";
  return phase;
}

/** What the game needs to draw the next spin: see the frontend's games/shared/houseHold.ts. */
export interface HoldInfo {
  /** normal: capped at `payable` (bets × RTP − wins). hold: Game Hold mode. */
  mode: "normal" | "hold";
  payable: number;
  /** The game's own RTP (what each bet adds to `payable`). */
  rtpPercent: number;
  hold: null | (GameHoldRules & {
    /** The Vendor's hold for the game: its players' bets − wins. */
    pool: number;
    phase: "collect" | "pay";
    targetRtp: number;
    paySpinCapPercent: number;
    paySpinMinBetX: number;
  });
  /** The player is losing back a Player Reward (services/playerRecovery.ts): play at `rtpPercent`
   * until `left` is lost — ahead of the game's own RTP and of Game Hold mode. */
  recovery: null | { left: number; rtpPercent: number };
}

/** The most a spin of `betAmount` may pay (its bet already counted). */
export function holdAllowance(info: HoldInfo, betAmount: number): number {
  if (!info.hold) return Math.max(info.payable, 0) + (betAmount * info.rtpPercent) / 100;
  const pool = Math.max(info.hold.pool + betAmount, 0);
  return info.hold.phase === "pay" ? Math.min(pool, floorCents(paySpinCap(info.hold.maxAmount, betAmount))) : pool;
}

/** Updates a HoldInfo for a spin played on it (for server-side loops like the fish game's). */
export function holdCommit(info: HoldInfo, betAmount: number, winAmount: number): void {
  info.payable = round4(info.payable + (betAmount * info.rtpPercent) / 100 - winAmount);
  if (info.recovery) {
    info.recovery.left = round4(info.recovery.left - (betAmount - winAmount));
    if (info.recovery.left <= 0.005) info.recovery = null;
  }
  if (!info.hold) return;
  const h = info.hold;
  h.pool = round4(h.pool + betAmount - winAmount);
  h.phase = nextPhase(h, h.phase, h.pool);
  h.targetRtp = holdTargetRtp(h, h.phase, h.pool);
}

/** What the player can win on their next spin of this game, and how the game should play. */
export async function holdForPlayer(userId: string, gameId: string): Promise<HoldInfo> {
  const vendorId = await playerVendorId(userId);
  const [doc, rtpPercent, rules, left] = await Promise.all([
    holdDoc(vendorId, gameId),
    holdRtpPercent(vendorId, gameId),
    gameHoldRules(gameId),
    recoveryLeft(userId),
  ]);
  const payable = floorCents(Math.max(doc.payable, 0));
  const recovery = left > 0 ? { left, rtpPercent: RECOVERY_RTP_PERCENT } : null;
  if (!rules) return { mode: "normal", payable, rtpPercent, hold: null, recovery };
  const pool = round4(doc.wagered - doc.won);
  // the phase as the hold stands now (also right after the admin switched the mode on)
  const current = doc.phase ?? "collect";
  const phase = nextPhase(rules, current, pool);
  if (phase !== current) await VendorGameHold.updateOne({ _id: doc._id }, { $set: { phase } });
  return {
    mode: "hold",
    payable,
    rtpPercent,
    hold: {
      ...rules,
      pool,
      phase,
      targetRtp: holdTargetRtp(rules, phase, pool),
      paySpinCapPercent: PAY_SPIN_CAP_PERCENT,
      paySpinMinBetX: PAY_SPIN_MIN_BET_X,
    },
    recovery,
  };
}

/**
 * Settles one reported spin against the player's Vendor's hold for the game. Normal mode: adds the
 * bet's RTP share, then takes the win — never more than is payable. Game Hold mode: the hold is
 * bets − wins; the win is never more than the hold (nor, while paying back, more than
 * PAY_SPIN_CAP_PERCENT of the max amount); then the phase moves on if the hold reached the max / min.
 * Returns the win to credit (the reported win, or less).
 * A Player Reward spin (`isReward`; its win already limited to the reward) is paid in full and taken
 * out of the hold all the same — the hold can go below 0 — and doesn't count toward a recovery.
 */
export async function settleSpinWithHold(
  userId: string,
  gameId: string,
  betAmount: number,
  winAmount: number,
  isReward: boolean
): Promise<number> {
  const vendorId = await playerVendorId(userId);
  const vendorKey = keyOf(vendorId);
  await holdDoc(vendorId, gameId);
  const [rtp, rules] = await Promise.all([holdRtpPercent(vendorId, gameId), gameHoldRules(gameId)]);

  if (isReward) {
    const win = Math.max(winAmount, 0);
    const doc = await VendorGameHold.findOneAndUpdate(
      { vendorKey, gameId },
      { $inc: { wagered: betAmount, won: win, payable: round4((betAmount * rtp) / 100 - win) } },
      { new: true }
    ).lean();
    if (rules && doc) {
      const current = doc.phase ?? "collect";
      const phase = nextPhase(rules, current, doc.wagered - doc.won);
      if (phase !== current) await VendorGameHold.updateOne({ vendorKey, gameId }, { $set: { phase } });
    }
    return win;
  }

  let doc = await VendorGameHold.findOneAndUpdate(
    { vendorKey, gameId },
    { $inc: { wagered: betAmount, payable: round4((betAmount * rtp) / 100) } },
    { new: true }
  ).lean();
  if (!doc) return Math.max(winAmount, 0);

  let credited = 0;
  if (winAmount > 0) {
    // Take the win, capped; retried if another spin took from the hold at the same time.
    for (let attempt = 0; attempt < 5 && doc; attempt++) {
      let limit: number;
      if (rules) {
        const pool = Math.max(doc.wagered - doc.won, 0);
        // A free spin (bet 0) isn't capped per spin here: its whole round was checked when it was
        // triggered (frontend games/shared/houseHold.ts) — it's only limited by the hold.
        limit = (doc.phase ?? "collect") === "pay" && betAmount > 0 ? Math.min(pool, paySpinCap(rules.maxAmount, betAmount)) : pool;
      } else {
        limit = Math.max(doc.payable, 0);
      }
      const credit = Math.min(winAmount, floorCents(limit));
      if (credit <= 0) break;
      // Game Hold: only if no other win was taken since it was read; normal: while payable covers it.
      const cond = rules ? { vendorKey, gameId, won: doc.won } : { vendorKey, gameId, payable: { $gte: credit - 1e-6 } };
      const taken = await VendorGameHold.findOneAndUpdate(cond, { $inc: { payable: -credit, won: credit } }, { new: true }).lean();
      if (taken) {
        credited = credit;
        doc = taken;
        break;
      }
      doc = await VendorGameHold.findOne({ vendorKey, gameId }).lean();
    }
    if (credited < winAmount) {
      console.warn(`[house-hold] ${gameId} win ${winAmount} capped to ${credited} for user ${userId} (vendor ${vendorKey})`);
    }
  }

  // Game Hold mode: collecting → paying back at the max, paying back → collecting at the min.
  if (rules && doc) {
    const current = doc.phase ?? "collect";
    const phase = nextPhase(rules, current, doc.wagered - doc.won);
    if (phase !== current) await VendorGameHold.updateOne({ vendorKey, gameId }, { $set: { phase } });
  }
  await noteRecoverySpin(userId, betAmount, credited);
  return credited;
}

import { secureRandomInt } from "../../utils/rng";
import { Types } from "mongoose";
import { TigerStrikeConfig } from "../../models/TigerStrikeConfig";
import { VendorRtpConfig } from "../../models/VendorRtpConfig";
import { DEFAULT_RTP_PERCENT, TIGER_STRIKE_SPECIES } from "./config";
import { tigerStrikeMeta } from "./meta";

export interface ResolvedSpecies {
  id: string;
  name: string;
  multiplier: number;
  defaultMultiplier: number;
}

export interface ResolvedTigerStrikeConfig {
  rtpPercent: number;
  species: ResolvedSpecies[];
}

const CONFIG_CACHE_MS = 5000;
/** Keyed by Vendor id ("" = the shared settings). */
const cachedConfig = new Map<string, { value: ResolvedTigerStrikeConfig; expiresAt: number }>();

/** Used on the hot path (every hit batch): skips the DB read if settings were loaded in the last
 * few seconds. Admin saves call invalidateTigerStrikeConfigCache(), so on this server a change still
 * applies to the very next batch; other server instances pick it up within CONFIG_CACHE_MS. */
export async function getCachedTigerStrikeConfig(vendorId: Types.ObjectId | string | null = null): Promise<ResolvedTigerStrikeConfig> {
  const key = vendorId ? String(vendorId) : "";
  const hit = cachedConfig.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const value = await loadTigerStrikeConfig(vendorId);
  cachedConfig.set(key, { value, expiresAt: Date.now() + CONFIG_CACHE_MS });
  return value;
}

export function invalidateTigerStrikeConfigCache(): void {
  cachedConfig.clear();
}

/** The Tiger Strike settings a Vendor's players get: the Vendor's own (stored as a VendorRtpConfig with
 * gameId "tiger-strike", config = { rtpPercent, speciesMultipliers }) when the admin gave it some,
 * else the shared ones. */
export async function getVendorOwnTigerStrikeSettings(
  vendorId: Types.ObjectId | string
): Promise<{ rtpPercent: number; speciesMultipliers: Record<string, number> } | null> {
  const own = await VendorRtpConfig.findOne({ vendorId, gameId: tigerStrikeMeta.id }).lean();
  const c = own?.config as { rtpPercent?: unknown; speciesMultipliers?: unknown } | null | undefined;
  if (!c || typeof c.rtpPercent !== "number") return null;
  return { rtpPercent: c.rtpPercent, speciesMultipliers: (c.speciesMultipliers ?? {}) as Record<string, number> };
}

/** Admin overrides merged over the TIGER_STRIKE_SPECIES defaults, read fresh from the DB — the Vendor's own
 * settings when `vendorId` has some, else the shared ones. */
export async function loadTigerStrikeConfig(vendorId: Types.ObjectId | string | null = null): Promise<ResolvedTigerStrikeConfig> {
  const own = vendorId ? await getVendorOwnTigerStrikeSettings(vendorId) : null;
  const doc = own ? null : await TigerStrikeConfig.findOne({ gameId: tigerStrikeMeta.id }).lean();
  const overrides = (own?.speciesMultipliers ?? doc?.speciesMultipliers ?? {}) as Record<string, number>;

  return {
    rtpPercent: own?.rtpPercent ?? doc?.rtpPercent ?? DEFAULT_RTP_PERCENT,
    species: TIGER_STRIKE_SPECIES.map((s) => ({
      id: s.id,
      name: s.name,
      multiplier: overrides[s.id] ?? s.multiplier,
      defaultMultiplier: s.multiplier,
    })),
  };
}

const KILL_ROLL_RESOLUTION = 1_000_000_000;

/**
 * Each hit costs one bet and kills with probability rtp / multiplier, paying multiplier × bet —
 * so every single shot's expected return is exactly rtp × bet no matter which creature it
 * hits. That keeps the configured RTP true per species (not just on average across a session)
 * and means a client choosing which creatures to report hits on can't gain an edge.
 */
export function rollKill(multiplier: number, rtpPercent: number): boolean {
  const killChance = Math.min(1, rtpPercent / 100 / multiplier);
  return secureRandomInt(KILL_ROLL_RESOLUTION) < killChance * KILL_ROLL_RESOLUTION;
}

/**
 * COPY of the rules in frontEnd src/games/shared/rtpRules.ts (the admin RTP pages show the odds with
 * those; the server plays with these) — change both together.
 *
 * House rules every slot game's RTP config follows (agreed 2026-10-17):
 *
 * - Every pay is a WHOLE-NUMBER multiple of the player's total bet — what the info screen shows is
 *   exactly what's paid. Pays under 1x round up to 1x; 0 (switched off) stays 0.
 * - The target RTP sits in the MIN_TARGET_RTP_PERCENT..MAX_TARGET_RTP_PERCENT band (50-92% since
 *   2026-11-12, so the admin's General RTP page can set one game low and another high while the
 *   casino as a whole stays on its overall target; every slot game defaults to
 *   DEFAULT_SLOT_TARGET_RTP_PERCENT). A config saved above the band moves to the default; one below
 *   it is raised to the minimum.
 * - RTP is matched by changing frequencies/weights, never by scaling the pays.
 *
 * Each game's config loader runs its saved (or default) config through these, and its admin page
 * only accepts whole-number pays and targets inside the band.
 */

/** Lowest target the RTP pages accept (was 80 until 2026-11-23). Defaults stay as they are. */
export const MIN_TARGET_RTP_PERCENT = 50;
export const MAX_TARGET_RTP_PERCENT = 92;
export const DEFAULT_SLOT_TARGET_RTP_PERCENT = 75; // was 85 until 2026-11-24

/** True when a target is inside the allowed band. */
export function isTargetRtpInBand(target: number): boolean {
  return Number.isFinite(target) && target >= MIN_TARGET_RTP_PERCENT - 1e-9 && target <= MAX_TARGET_RTP_PERCENT + 1e-9;
}

/** A pay as a whole-number x of the bet: under 1 → 1, otherwise nearest; 0/null/invalid kept. */
export function wholeX(x: number): number;
export function wholeX(x: number | null): number | null;
export function wholeX(x: number | null): number | null {
  if (x === null || !Number.isFinite(x) || x <= 0) return x === null ? null : 0;
  return Math.max(1, Math.round(x));
}

/** Same as wholeX for a pay stored in "line units" (pay / unitsPerBet = x of the total bet):
 * rounds the x of the bet, then converts back. */
export function wholeXInUnits(units: number, unitsPerBet: number): number {
  if (!Number.isFinite(units) || units <= 0) return 0;
  return wholeX(units / unitsPerBet) * unitsPerBet;
}

/** Puts a target inside the band: above it (or invalid) → the default, below it → the minimum. */
export function capTargetRtp(target: number): number {
  if (!Number.isFinite(target) || target <= 0 || target > MAX_TARGET_RTP_PERCENT + 1e-9) return DEFAULT_SLOT_TARGET_RTP_PERCENT;
  return Math.max(target, MIN_TARGET_RTP_PERCENT);
}

/** Repeatedly applies a frequency-only `rescale` until `rtpOf` lands on `target` (within
 * `tolerance` points). Returns the input untouched if it's already there or can't be measured. */
export function fitFrequencies<T>(
  rows: T,
  rtpOf: (rows: T) => number,
  rescale: (rows: T, scale: number) => T,
  target: number,
  tolerance = 0.005
): T {
  let current = rows;
  for (let i = 0; i < 40; i++) {
    const rtp = rtpOf(current);
    if (!Number.isFinite(rtp) || rtp <= 0 || Math.abs(rtp - target) < tolerance) break;
    current = rescale(current, target / rtp);
  }
  return current;
}

/** Most spins that may lose (pay nothing), as a % — agreed 2026-12-11. */
export const MAX_LOSS_PERCENT = 75;
/** capLossPercent never makes the other wins / bonuses more than 1 / this rarer — past that the
 * table would be nothing but its smallest win, so the game keeps its own odds instead. */
const CAP_LOSS_MIN_SCALE = 0.1;

/**
 * Caps the "loss" row at `maxLoss` % while keeping the RTP on `target`: the freed share goes to the
 * paying row that costs the least RTP per spin it lands (measured with `rtpOf`, so a "1x" row that
 * also starts a wild/respin feature isn't mistaken for a small win), and the other winning rows are
 * all scaled down by one common factor (their shape kept) so the RTP stays put — more small wins,
 * bigger wins rarer. Feature rows (payoutMultiplier null: bonus / free spins / coins) keep their
 * frequency when that works; if even all-small-wins would pay too much with them as they are, they
 * are scaled down along with the rest. Nothing is made more than 1 / CAP_LOSS_MIN_SCALE rarer. A
 * table already at or under the cap, or one it can't be done for, is returned untouched.
 */
export function capLossPercent<R extends { key: string; frequencyPercent: number; payoutMultiplier: number | null }>(
  rows: R[],
  rtpOf: (rows: R[]) => number,
  target: number,
  maxLoss = MAX_LOSS_PERCENT
): R[] {
  const loss = rows.find((r) => r.key === "loss");
  if (!loss || loss.frequencyPercent <= maxLoss + 0.005) return rows;
  const base = rtpOf(rows);
  if (!Number.isFinite(base)) return rows;
  // RTP added per 1% of spins moved from loss to the row
  const costOf = (row: R) => rtpOf(rows.map((r) => (r === row ? { ...r, frequencyPercent: r.frequencyPercent + 1 } : r === loss ? { ...r, frequencyPercent: r.frequencyPercent - 1 } : r))) - base;
  const paying = rows.filter((r) => r.key !== "loss" && r.payoutMultiplier !== null && r.payoutMultiplier > 0);
  const cheapest = paying.map((r) => ({ r, cost: costOf(r) })).filter((c) => Number.isFinite(c.cost) && c.cost > 0).sort((a, b) => a.cost - b.cost)[0]?.r;
  if (!cheapest) return rows;
  const total = rows.reduce((sum, r) => sum + r.frequencyPercent, 0);

  const attempt = (scaleFeatures: boolean): R[] | null => {
    const scaled = new Set(rows.filter((r) => r !== loss && r !== cheapest && (scaleFeatures || r.payoutMultiplier !== null)));
    const fixedSum = rows.reduce((sum, r) => (r !== loss && r !== cheapest && !scaled.has(r) ? sum + r.frequencyPercent : sum), 0);
    const scaledSum = [...scaled].reduce((sum, r) => sum + r.frequencyPercent, 0);
    const winShare = total - maxLoss - fixedSum;
    if (!(winShare > 0) || !(scaledSum > 0)) return null;
    const build = (s: number): R[] =>
      rows.map((r) =>
        r === loss
          ? { ...r, frequencyPercent: maxLoss }
          : r === cheapest
            ? { ...r, frequencyPercent: Math.max(0, winShare - s * scaledSum) }
            : scaled.has(r)
              ? { ...r, frequencyPercent: r.frequencyPercent * s }
              : r
      );
    // s low: nearly every win is the cheapest row (lowest RTP); s = winShare / scaledSum: the
    // cheapest row is gone (highest RTP). The RTP rises with s, so bisect for the target.
    let lo = Math.min(CAP_LOSS_MIN_SCALE, winShare / scaledSum);
    let hi = winShare / scaledSum;
    const rtpLo = rtpOf(build(lo));
    const rtpHi = rtpOf(build(hi));
    if (!Number.isFinite(rtpLo) || !Number.isFinite(rtpHi) || rtpLo > target || rtpHi < target) return null;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (rtpOf(build(mid)) < target) lo = mid;
      else hi = mid;
    }
    return build((lo + hi) / 2);
  };
  return attempt(false) ?? attempt(true) ?? rows;
}

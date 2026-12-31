import { Types } from "mongoose";
import { User } from "../../models/User";
import { TigerStrikeSession, TigerStrikeSessionCloseReason, ITigerStrikeSession } from "../../models/TigerStrikeSession";
import { emitSpinEvent } from "../../realtime/eventBus";
import { BET_LEVELS, CLEARED_SHARE, LASER_HITS, LASER_SHARE, MAX_CLEARED, SESSION_SWEEP_INTERVAL_MS, SESSION_TIMEOUT_MS } from "./config";
import { drawPrizeFactor, getCachedTigerStrikeConfig, rollKill } from "./engine";
import { playerVendorId } from "../../services/vendorAccess";
import { tigerStrikeMeta } from "./meta";
import { recordRankTigerStrike } from "../../services/rankPoints";
import { holdAllowance, holdCommit, holdForPlayer, settleSpinWithHold } from "../../services/houseHold";

export interface HitInput {
  speciesId: string;
  betAmount: number;
  /** Hits on a clearsScreen creature: the ids of the other creatures on screen, one per creature. */
  others?: string[];
}

/** Per hit, in the same order as the request. `rejected` = not charged (couldn't afford it). */
export type HitResult = { killed: boolean; winAmount: number } | { rejected: true };

export class SessionError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** The laser as the game shows it. */
export interface LaserState {
  charge: number;
  needed: number;
}

export function laserState(session: Pick<ITigerStrikeSession, "laserCharge"> | null): LaserState {
  return { charge: Math.min(LASER_HITS, session?.laserCharge ?? 0), needed: LASER_HITS };
}

function isStale(session: ITigerStrikeSession): boolean {
  return Date.now() - session.lastActivityAt.getTime() > SESSION_TIMEOUT_MS;
}

/** Opens a new session, closing any the player still has open (e.g. a second tab). */
export async function startSession(userId: string): Promise<ITigerStrikeSession> {
  const user = await User.findById(userId).select("balance");
  if (!user) throw new SessionError("User not found", 404);

  const stillOpen = await TigerStrikeSession.find({ userId, status: "active" });
  await Promise.all(stillOpen.map((s) => closeSession(s, "replaced")));

  // what the player had saved up for the laser moves here; taking it empties the old visit, so it can't be
  // taken twice
  const last = await TigerStrikeSession.findOneAndUpdate(
    { userId, laserFund: { $gt: 0 } },
    { $set: { laserCharge: 0, laserFund: 0 } },
    { sort: { startedAt: -1 } }
  )
    .select("laserCharge laserFund")
    .lean();

  return TigerStrikeSession.create({
    userId,
    vendorId: await playerVendorId(userId),
    gameId: tigerStrikeMeta.id,
    startBalance: user.balance,
    laserCharge: last?.laserCharge ?? 0,
    laserFund: last?.laserFund ?? 0,
  });
}

/** Finalizes a session with the player's balance at that moment. No-op if already closed. */
export async function closeSession(session: ITigerStrikeSession, reason: TigerStrikeSessionCloseReason): Promise<ITigerStrikeSession> {
  if (session.status === "closed") return session;
  const user = await User.findById(session.userId).select("balance").lean();
  const closed = await TigerStrikeSession.findOneAndUpdate(
    { _id: session._id, status: "active" },
    { $set: { status: "closed", closeReason: reason, endBalance: user?.balance ?? null, endedAt: new Date() } },
    { new: true }
  );
  return closed ?? session;
}

export async function getOwnActiveSession(sessionId: string, userId: string): Promise<ITigerStrikeSession> {
  if (!Types.ObjectId.isValid(sessionId)) throw new SessionError("Invalid session", 400);
  const session = await TigerStrikeSession.findOne({ _id: sessionId, userId });
  if (!session) throw new SessionError("Session not found", 404);
  if (session.status === "closed") throw new SessionError("Session has ended", 409);
  if (isStale(session)) {
    await closeSession(session, "timeout");
    throw new SessionError("Session has ended", 409);
  }
  return session;
}

/** Returns an error message if the batch is malformed, otherwise null. */
export function validateHits(hits: unknown, maxHits: number): string | null {
  if (!Array.isArray(hits)) return "hits must be an array";
  if (hits.length > maxHits) return `At most ${maxHits} hits per batch`;
  for (const hit of hits) {
    if (typeof hit !== "object" || hit === null) return "Each hit must be an object";
    const h = hit as Record<string, unknown>;
    if (typeof h.speciesId !== "string") return "Each hit needs a speciesId";
    if (!BET_LEVELS.includes(Number(h.betAmount))) return `betAmount must be one of ${BET_LEVELS.join(", ")}`;
    if (h.others !== undefined) {
      if (!Array.isArray(h.others) || h.others.length > MAX_CLEARED || h.others.some((id) => typeof id !== "string")) {
        return `others must be a list of at most ${MAX_CLEARED} species ids`;
      }
    }
  }
  return null;
}

/**
 * Resolves a whole batch of hits in one go: every kill is still rolled here on the server, but
 * the balance is written once per batch instead of once per hit. An empty batch is a heartbeat
 * that just keeps the session alive.
 */
export async function processBatch(
  session: ITigerStrikeSession,
  hits: HitInput[]
): Promise<{ results: HitResult[]; balance: number; laser: LaserState }> {
  const now = new Date();

  if (hits.length === 0) {
    await TigerStrikeSession.updateOne({ _id: session._id }, { $set: { lastActivityAt: now } });
    const user = await User.findById(session.userId).select("balance").lean();
    return { results: [], balance: user?.balance ?? 0, laser: laserState(session) };
  }

  // The odds of the player's Vendor (its own Tiger Strike settings, or the shared ones).
  const config = await getCachedTigerStrikeConfig(session.vendorId ?? (await playerVendorId(session.userId)));
  const speciesById = new Map(config.species.map((s) => [s.id, s]));

  // Retried once: the conditional balance update below fails if the balance changed between
  // reading it and writing (e.g. the player is also playing another game in another tab).
  for (let attempt = 0; attempt < 2; attempt++) {
    const user = await User.findById(session.userId).select("balance username").lean();
    if (!user) throw new SessionError("User not found", 404);

    const results: HitResult[] = [];
    const totals: Record<string, { hits: number; kills: number; wagered: number; won: number }> = {};
    // The player's Vendor's house hold for Tiger Strike (services/houseHold.ts): a fish whose
    // prize the hold can't pay isn't killed; in Game Hold mode the kill odds follow the hold's
    // target RTP (collecting / paying back) instead of the Tiger Strike settings' own.
    const hold = await holdForPlayer(String(session.userId), tigerStrikeMeta.id);
    let running = user.balance;
    let lowest = 0; // most negative the balance dips below its starting point mid-batch
    let delta = 0;
    let laserHits = 0;
    let laserSaved = 0;

    for (const hit of hits) {
      const species = speciesById.get(hit.speciesId);
      if (!species || running < hit.betAmount) {
        results.push({ rejected: true });
        continue;
      }
      let prize = roundCents(species.multiplier * hit.betAmount * (species.special ? drawPrizeFactor() : 1));
      let killMultiplier = species.multiplier;
      if (species.clearsScreen) {
        for (const id of hit.others ?? []) prize = roundCents(prize + roundCents((speciesById.get(id)?.multiplier ?? 0) * hit.betAmount * CLEARED_SHARE));
        // The odds are for the whole prize, so the RTP is the same whatever is on screen, and whatever a
        // client claims is there.
        killMultiplier = prize / hit.betAmount;
      }
      // a player losing back a reward plays at the recovery RTP, ahead of everything else
      const killRtp = hold.recovery ? hold.recovery.rtpPercent : hold.hold ? hold.hold.targetRtp : config.rtpPercent;
      const killed = rollKill(killMultiplier, killRtp * (1 - LASER_SHARE)) && prize <= holdAllowance(hold, hit.betAmount);
      const winAmount = killed ? prize : 0;
      laserHits += 1;
      laserSaved = round4(laserSaved + (hit.betAmount * killRtp * LASER_SHARE) / 100);
      holdCommit(hold, hit.betAmount, winAmount);

      delta = roundCents(delta - hit.betAmount);
      lowest = Math.min(lowest, delta);
      delta = roundCents(delta + winAmount);
      running = roundCents(user.balance + delta);
      results.push({ killed, winAmount });

      const t = (totals[species.id] ??= { hits: 0, kills: 0, wagered: 0, won: 0 });
      t.hits += 1;
      t.kills += killed ? 1 : 0;
      t.wagered = roundCents(t.wagered + hit.betAmount);
      t.won = roundCents(t.won + winAmount);
    }

    const accepted = Object.values(totals);
    if (accepted.length === 0) return { results, balance: user.balance, laser: laserState(session) };

    // Guarded on the balance still covering the batch's lowest point, so a concurrent spend
    // elsewhere can never drive it negative. Rounded to cents in the same atomic step.
    const updated = await User.findOneAndUpdate(
      { _id: session.userId, balance: { $gte: -lowest } },
      [{ $set: { balance: { $round: [{ $add: ["$balance", delta] }, 2] } } }],
      { new: true }
    )
      .select("balance")
      .lean();
    if (!updated) continue;
    {
      const wagered = accepted.reduce((s, t) => s + t.wagered, 0);
      const won = accepted.reduce((s, t) => s + t.won, 0);
      await settleSpinWithHold(String(session.userId), tigerStrikeMeta.id, roundCents(wagered), roundCents(won), false);
      // ranking: Rank Points for the fish wagered (services/rankPoints.ts)
      recordRankTigerStrike(session.userId, roundCents(wagered));
    }

    const inc: Record<string, number> = { hits: 0, kills: 0, wagered: 0, won: 0, laserCharge: laserHits, laserFund: laserSaved };
    for (const [id, t] of Object.entries(totals)) {
      inc.hits += t.hits;
      inc.kills += t.kills;
      inc.wagered = roundCents(inc.wagered + t.wagered);
      inc.won = roundCents(inc.won + t.won);
      inc[`species.${id}.hits`] = t.hits;
      inc[`species.${id}.kills`] = t.kills;
      inc[`species.${id}.wagered`] = t.wagered;
      inc[`species.${id}.won`] = t.won;
    }
    const visit = await TigerStrikeSession.findOneAndUpdate(
      { _id: session._id },
      { $inc: inc, $set: { lastActivityAt: now } },
      { new: true }
    )
      .select("hits wagered won laserCharge")
      .lean();
    emitVisit(session, user.username, visit ?? inc, updated.balance, now);

    return { results, balance: updated.balance, laser: laserState(visit) };
  }

  throw new SessionError("Balance changed during play — please try again", 409);
}

/** Live Feed: one row per visit — every batch sends the visit's running totals (same sessionId),
 * and the feed updates that row in place, so misses show too without flooding the feed. */
function emitVisit(
  session: ITigerStrikeSession,
  username: string,
  totals: { hits?: number; wagered?: number; won?: number },
  balanceAfter: number,
  now: Date
): void {
  emitSpinEvent({
    kind: "tiger-strike",
    sessionId: String(session._id),
    shots: totals.hits ?? 0,
    userId: String(session.userId),
    username,
    gameId: tigerStrikeMeta.id,
    bet: totals.wagered ?? 0,
    winAmount: totals.won ?? 0,
    tier: null,
    forced: false,
    balanceAfter,
    createdAt: now.toISOString(),
  });
}

/**
 * Fires the free laser shot: it pays the money saved from the player's hits, times a drawn factor. The
 * game shows creatures being caught for that amount. What the house hold can't pay right now stays saved
 * for the next one.
 */
export async function fireLaser(session: ITigerStrikeSession): Promise<{ winAmount: number; balance: number; laser: LaserState }> {
  const now = new Date();
  // emptied in one step, so two requests at the same time can't both fire
  const loaded = await TigerStrikeSession.findOneAndUpdate(
    { _id: session._id, status: "active", laserCharge: { $gte: LASER_HITS } },
    { $set: { laserCharge: 0, laserFund: 0, lastActivityAt: now } }
  )
    .select("laserCharge laserFund")
    .lean();
  if (!loaded) throw new SessionError("The laser isn't ready yet", 400);

  const prize = roundCents(loaded.laserFund * drawPrizeFactor());
  let credited = 0;
  try {
    credited = roundCents(await settleSpinWithHold(String(session.userId), tigerStrikeMeta.id, 0, prize, false));
  } catch (err) {
    await TigerStrikeSession.updateOne({ _id: session._id }, { $inc: { laserCharge: loaded.laserCharge, laserFund: loaded.laserFund } });
    throw err;
  }

  const user = await User.findOneAndUpdate(
    { _id: session.userId },
    [{ $set: { balance: { $round: [{ $add: ["$balance", credited] }, 2] } } }],
    { new: true }
  )
    .select("balance username")
    .lean();
  if (!user) throw new SessionError("User not found", 404);

  const visit = await TigerStrikeSession.findOneAndUpdate(
    { _id: session._id },
    { $inc: { won: credited, "species.laser.hits": 0, "species.laser.kills": 1, "species.laser.wagered": 0, "species.laser.won": credited, laserFund: round4(prize - credited) } },
    { new: true }
  )
    .select("hits wagered won laserCharge")
    .lean();
  if (visit) emitVisit(session, user.username, visit, user.balance, now);

  return { winAmount: credited, balance: user.balance, laser: laserState(visit) };
}

/** Closes sessions whose client stopped sending batches/heartbeats (tab closed, crash, offline). */
async function sweepStaleSessions(): Promise<void> {
  const cutoff = new Date(Date.now() - SESSION_TIMEOUT_MS);
  const stale = await TigerStrikeSession.find({ status: "active", lastActivityAt: { $lt: cutoff } }).limit(200);
  for (const session of stale) await closeSession(session, "timeout");
}

export function startSessionSweeper(): void {
  setInterval(() => {
    sweepStaleSessions().catch((err) => console.error("[tiger-strike] session sweep failed", err));
  }, SESSION_SWEEP_INTERVAL_MS).unref();
}

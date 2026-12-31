import { Router, Request, Response, NextFunction } from "express";
import { requireAuth } from "../../middleware/requireAuth";
import { asyncHandler } from "../../utils/asyncHandler";
import { TigerStrikeSession, ITigerStrikeSession } from "../../models/TigerStrikeSession";
import { BET_LEVELS, CLEARED_SHARE, MAX_HITS_PER_BATCH, SESSION_TIMEOUT_MS } from "./config";
import { loadTigerStrikeConfig } from "./engine";
import { playerVendorId, tokenUserId } from "../../services/vendorAccess";
import { tigerStrikeMeta } from "./meta";
import {
  closeSession,
  fireLaser,
  getOwnActiveSession,
  HitInput,
  laserState,
  processBatch,
  SessionError,
  startSession,
  validateHits,
} from "./sessions";

const router = Router();

/** Turns a SessionError into its HTTP status instead of a generic 500. */
function handleSessionErrors(
  fn: (req: Request, res: Response) => Promise<void>
): (req: Request, res: Response, next: NextFunction) => Promise<void> {
  return async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof SessionError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      next(err);
    }
  };
}

function sessionSummary(session: ITigerStrikeSession) {
  return {
    sessionId: String(session._id),
    status: session.status,
    closeReason: session.closeReason,
    startBalance: session.startBalance,
    endBalance: session.endBalance,
    hits: session.hits,
    kills: session.kills,
    wagered: session.wagered,
    won: session.won,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
  };
}

router.get(
  "/config",
  asyncHandler(async (req: Request, res: Response) => {
    // Signed in: the multipliers of the player's Vendor (its own Tiger Strike settings, or the shared ones).
    const userId = tokenUserId(req);
    const config = await loadTigerStrikeConfig(userId ? await playerVendorId(userId) : null);
    res.json({
      meta: tigerStrikeMeta,
      betLevels: BET_LEVELS,
      maxHitsPerBatch: MAX_HITS_PER_BATCH,
      sessionTimeoutMs: SESSION_TIMEOUT_MS,
      clearedShare: CLEARED_SHARE,
      species: config.species.map(({ id, name, multiplier, special, clearsScreen }) => ({ id, name, multiplier, special, clearsScreen })),
    });
  })
);

/** Entering the game: records the player's starting balance for this visit. */
router.post(
  "/session/start",
  requireAuth,
  asyncHandler(
    handleSessionErrors(async (req, res) => {
      const session = await startSession(req.userId as string);
      res.json({ ...sessionSummary(session), balance: session.startBalance, laser: laserState(session) });
    })
  )
);

/**
 * A batch of hits (about one second's worth). Bets are only charged for bullets that hit, and
 * every kill is still rolled here — the client only reports which creature each bullet touched.
 * An empty batch is a heartbeat that keeps the session from timing out.
 */
router.post(
  "/session/:sessionId/hits",
  requireAuth,
  asyncHandler(
    handleSessionErrors(async (req, res) => {
      const hitsError = validateHits(req.body?.hits, MAX_HITS_PER_BATCH);
      if (hitsError) {
        res.status(400).json({ error: hitsError });
        return;
      }
      const hits: HitInput[] = (req.body.hits as { speciesId: string; betAmount: unknown; others?: string[] }[]).map((h) => ({
        speciesId: h.speciesId,
        betAmount: Number(h.betAmount),
        others: h.others,
      }));

      const session = await getOwnActiveSession(req.params.sessionId, req.userId as string);
      res.json(await processBatch(session, hits));
    })
  )
);

/** The free laser shot, once enough hits have loaded it. */
router.post(
  "/session/:sessionId/laser",
  requireAuth,
  asyncHandler(
    handleSessionErrors(async (req, res) => {
      res.json(await fireLaser(await getOwnActiveSession(req.params.sessionId, req.userId as string)));
    })
  )
);

/** Leaving the game (or the idle countdown ran out): records the end balance. */
router.post(
  "/session/:sessionId/end",
  requireAuth,
  asyncHandler(
    handleSessionErrors(async (req, res) => {
      const reason = req.body?.reason === "idle" ? "idle" : "exit";
      let session: ITigerStrikeSession;
      try {
        session = await getOwnActiveSession(req.params.sessionId, req.userId as string);
        session = await closeSession(session, reason);
      } catch (err) {
        // Already closed (e.g. timed out while the laptop slept) — still return its summary.
        if (!(err instanceof SessionError) || err.status !== 409) throw err;
        const closed = await TigerStrikeSession.findOne({ _id: req.params.sessionId, userId: req.userId });
        if (!closed) throw err;
        session = closed;
      }
      res.json(sessionSummary(session));
    })
  )
);

export default router;

import { Router, Request, Response } from "express";
import { ClientRtpConfig } from "../../models/ClientRtpConfig";
import { asyncHandler } from "../../utils/asyncHandler";

/** Every game whose RTP config the admin page stores on the server — ids match each game's
 * /api/games/<id> routes, except "keno", the one config HexaKeno and Super Keno Balls share. */
export const SERVER_RTP_CONFIG_GAMES = new Set([
  "buffalo-777",
  "cash-machine",
  "crazy-777",
  "crystal-clover",
  "5x-rewind",
  "fruity-777",
  "gems-deluxe",
  "life-of-luxury",
  "mega-10x-pay",
  "rubber-duck",
  "shamrock-spin",
  "sizzling-7s",
  "the-finer-thing",
  "president-45",
  "top-dollar",
  "vegas-hits",
  "zeus-vs-hades",
  "keno",
]);

/** Loose shape check — each game's config has its own shape, and the game validates it in full
 * when it loads it (falling back to its default if it doesn't fit). */
function isPlausibleConfig(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const router = Router();

/** Both saved tables for a game (null when not saved yet) and which one players get. */
router.get(
  "/:gameId",
  asyncHandler(async (req: Request, res: Response) => {
    const { gameId } = req.params;
    if (!SERVER_RTP_CONFIG_GAMES.has(gameId)) {
      res.status(404).json({ error: "This game's RTP config isn't stored on the server" });
      return;
    }
    const doc = await ClientRtpConfig.findOne({ gameId }).lean();
    res.json({
      config: doc?.config ?? null,
      altConfig: doc?.altConfig ?? null,
      useAlt: doc?.useAlt ?? false,
      updatedAt: doc?.updatedAt ?? null,
    });
  })
);

/** The admin's table toggle. Body: { useAlt: boolean }. Turning it on needs a saved table 2. */
router.put(
  "/:gameId/use-alt",
  asyncHandler(async (req: Request, res: Response) => {
    const { gameId } = req.params;
    if (!SERVER_RTP_CONFIG_GAMES.has(gameId)) {
      res.status(404).json({ error: "This game's RTP config isn't stored on the server" });
      return;
    }
    const useAlt = req.body?.useAlt;
    if (typeof useAlt !== "boolean") {
      res.status(400).json({ error: "useAlt must be true or false" });
      return;
    }
    if (useAlt) {
      const existing = await ClientRtpConfig.findOne({ gameId }).select("altConfig").lean();
      if (!existing?.altConfig) {
        res.status(400).json({ error: "Save table 2 before switching to it" });
        return;
      }
    }
    const doc = await ClientRtpConfig.findOneAndUpdate(
      { gameId },
      { $set: { useAlt, updatedBy: req.userId ? String(req.userId) : null } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({ useAlt: doc?.useAlt ?? useAlt });
  })
);

/** Saves (replaces) one of a game's tables. Body: { config }. `?table=2` saves table 2, otherwise
 * table 1. */
router.put(
  "/:gameId",
  asyncHandler(async (req: Request, res: Response) => {
    const { gameId } = req.params;
    if (!SERVER_RTP_CONFIG_GAMES.has(gameId)) {
      res.status(404).json({ error: "This game's RTP config isn't stored on the server" });
      return;
    }
    const { config } = req.body ?? {};
    if (!isPlausibleConfig(config)) {
      res.status(400).json({ error: "config must be an object" });
      return;
    }
    if (JSON.stringify(config).length > 200_000) {
      res.status(400).json({ error: "config is too large" });
      return;
    }
    const field = req.query.table === "2" ? "altConfig" : "config";
    const doc = await ClientRtpConfig.findOneAndUpdate(
      { gameId },
      { $set: { gameId, [field]: config, updatedBy: req.userId ? String(req.userId) : null } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({ config: doc?.[field] ?? config, updatedAt: doc?.updatedAt ?? null });
  })
);

export default router;

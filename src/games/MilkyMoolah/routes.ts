import type { Request, Response } from "express";
import { requireAuth } from "../../middleware/requireAuth";
import { carriedFor } from "../../services/gameRounds";
import { asyncHandler } from "../../utils/asyncHandler";
import { createPlayRoutes } from "../shared/playRoutes";
import { milkyMoolahEngine, readMeters } from "./engine";

/** Results are decided here on the server (engine.ts); the browser only shows them. */
const router = createPlayRoutes(milkyMoolahEngine);

/** The player's FREE % meters, for when the game opens. */
router.get(
  "/meters",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ meters: readMeters(await carriedFor(milkyMoolahEngine, req.userId!)) });
  })
);

export default router;

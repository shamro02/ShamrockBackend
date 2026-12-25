import type { Request, Response } from "express";
import { requireAuth } from "../../middleware/requireAuth";
import { carriedFor } from "../../services/gameRounds";
import { asyncHandler } from "../../utils/asyncHandler";
import { createPlayRoutes } from "../shared/playRoutes";
import { ultimateKenoEngine } from "./engine";

const router = createPlayRoutes(ultimateKenoEngine);

/** The NEXT GAME bonuses still waiting on the player's cards, for when the game opens. */
router.get(
  "/bonuses",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    res.json({ bonuses: await carriedFor(ultimateKenoEngine, req.userId!) });
  })
);

export default router;

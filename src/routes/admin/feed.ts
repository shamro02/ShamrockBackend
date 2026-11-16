import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { getRecentSpins } from "../../controllers/admin/feedController";

/** Live Feed page data (live_feed.view). The live-event ticket is in routes/adminRoutes.ts — every
 * dashboard page uses the live events to update itself. */
const router = Router();

router.get("/spins/recent", asyncHandler(getRecentSpins));

export default router;

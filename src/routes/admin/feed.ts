import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { getRecentSpins, suggestFeedPlayers } from "../../controllers/admin/feedController";
import { getFeedBalanceLine, getFeedCandles } from "../../controllers/admin/feedCandlesController";

/** Live Feed page data (live_feed.view). The live-event ticket is in routes/adminRoutes.ts — every
 * dashboard page uses the live events to update itself. */
const router = Router();

router.get("/spins/recent", asyncHandler(getRecentSpins));
/** The search box's suggestions: players by username or full name. */
router.get("/spins/players", asyncHandler(suggestFeedPlayers));
/** The Live Feed's candlestick chart (house running profit per time frame). */
router.get("/spins/candles", asyncHandler(getFeedCandles));
/** The Live Feed's line chart (balance up / down at every spin). */
router.get("/spins/balance-line", asyncHandler(getFeedBalanceLine));

export default router;

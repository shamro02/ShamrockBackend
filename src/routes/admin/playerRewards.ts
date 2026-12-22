import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { listPlayerRewards, createPlayerReward, cancelPlayerReward, listRewardPools } from "../../controllers/admin/playerRewardsController";

/** Player Rewards — mounted under /api/admin for the Super Admin and vendors given player_rewards.manage
 * (a vendor only ever reaches its own players and rewards). */
const router = Router();

router.get("/", asyncHandler(listPlayerRewards));
router.get("/pools", asyncHandler(listRewardPools));
router.post("/", asyncHandler(createPlayerReward));
router.patch("/:id/cancel", asyncHandler(cancelPlayerReward));

export default router;

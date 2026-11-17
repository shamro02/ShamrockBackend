import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { listPlayerRewards, createPlayerReward, cancelPlayerReward } from "../../controllers/admin/playerRewardsController";

/** Player Rewards — mounted under /api/admin behind requireAdminStaff (Super Admin only). */
const router = Router();

router.get("/", asyncHandler(listPlayerRewards));
router.post("/", asyncHandler(createPlayerReward));
router.patch("/:id/cancel", asyncHandler(cancelPlayerReward));

export default router;

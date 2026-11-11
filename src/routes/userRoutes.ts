import { Router } from "express";
import { getBalance, getSpinHistory, getBalanceHistory, claimDemoCredits } from "../controllers/userController";
import { collectDailyBonus, getDailyBonus, pickDailyBonusBox } from "../controllers/dailyBonusController";
import { requireAuth } from "../middleware/requireAuth";
import { asyncHandler } from "../utils/asyncHandler";

const router = Router();

router.use(requireAuth);
router.get("/balance", asyncHandler(getBalance));
router.get("/spin-history", asyncHandler(getSpinHistory));
router.get("/balance-history", asyncHandler(getBalanceHistory));
router.post("/demo-credits", asyncHandler(claimDemoCredits));
router.get("/daily-bonus", asyncHandler(getDailyBonus));
router.post("/daily-bonus/pick", asyncHandler(pickDailyBonusBox));
router.post("/daily-bonus/collect", asyncHandler(collectDailyBonus));

export default router;

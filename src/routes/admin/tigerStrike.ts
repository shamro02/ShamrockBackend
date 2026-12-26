import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import {
  getTigerStrikeConfig,
  getTigerStrikeStats,
  listTigerStrikeSessions,
  updateTigerStrikeConfig,
  resetVendorTigerStrikeConfig,
} from "../../controllers/admin/tigerStrikeController";

const router = Router();

router.get("/config", asyncHandler(getTigerStrikeConfig));
router.put("/config", asyncHandler(updateTigerStrikeConfig));
router.delete("/config", asyncHandler(resetVendorTigerStrikeConfig));
router.get("/stats", asyncHandler(getTigerStrikeStats));
router.get("/sessions", asyncHandler(listTigerStrikeSessions));

export default router;

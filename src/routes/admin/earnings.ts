import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { getEarnings } from "../../controllers/admin/earningsController";
import { getVendorEarnings } from "../../controllers/admin/vendorEarningsController";

const router = Router();

router.get("/", asyncHandler(getEarnings));
// per Vendor, with each Vendor's house hold per game (dashboard → Vendor Earnings, Super Admin only)
router.get("/vendors", asyncHandler(getVendorEarnings));

export default router;

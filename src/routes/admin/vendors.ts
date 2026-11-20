import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import {
  listVendors,
  createVendor,
  updateVendor,
  updateVendorPermissions,
  resetVendorPassword,
  deleteVendor,
  purgeVendor,
  adjustVendorBalance,
  getVendorBalance,
} from "../../controllers/admin/vendorsController";
import { getVendorReport } from "../../controllers/admin/vendorReportController";
import { getVendorPools, getVendorGames, updateVendorGames } from "../../controllers/admin/vendorPoolsController";

/** Vendors — mounted under /api/admin behind requireAdminStaff, so admin-only. */
const router = Router();

router.get("/", asyncHandler(listVendors));
router.get("/report", asyncHandler(getVendorReport));
router.get("/pools", asyncHandler(getVendorPools));
router.get("/:id/games", asyncHandler(getVendorGames));
// the balance the admin assigns a Vendor to hand out to its players
router.get("/:id/balance", asyncHandler(getVendorBalance));
router.post("/:id/balance", asyncHandler(adjustVendorBalance));
router.put("/:id/games", asyncHandler(updateVendorGames));
router.post("/", asyncHandler(createVendor));
router.patch("/:id", asyncHandler(updateVendor));
router.patch("/:id/permissions", asyncHandler(updateVendorPermissions));
router.post("/:id/reset-password", asyncHandler(resetVendorPassword));
router.patch("/:id/delete", asyncHandler(deleteVendor));
router.delete("/:id/purge", asyncHandler(purgeVendor));

export default router;

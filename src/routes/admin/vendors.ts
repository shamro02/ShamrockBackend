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
} from "../../controllers/admin/vendorsController";
import { getVendorReport } from "../../controllers/admin/vendorReportController";

/** Vendors — mounted under /api/admin behind requireAdminStaff, so admin-only. */
const router = Router();

router.get("/", asyncHandler(listVendors));
router.get("/report", asyncHandler(getVendorReport));
router.post("/", asyncHandler(createVendor));
router.patch("/:id", asyncHandler(updateVendor));
router.patch("/:id/permissions", asyncHandler(updateVendorPermissions));
router.post("/:id/reset-password", asyncHandler(resetVendorPassword));
router.patch("/:id/delete", asyncHandler(deleteVendor));
router.delete("/:id/purge", asyncHandler(purgeVendor));

export default router;

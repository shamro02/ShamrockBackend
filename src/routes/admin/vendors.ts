import { Router } from "express";
import { Request, Response, NextFunction } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { requireAdminStaff, isPartnerRole } from "../../middleware/requireStaff";

function requireVendorListAccess(req: Request, res: Response, next: NextFunction): void {
  if (req.staff?.role === "admin" || isPartnerRole(req.staff?.role)) return next();
  res.status(403).json({ error: "You don't have access to this" });
}
function requireVendorCreateAccess(req: Request, res: Response, next: NextFunction): void {
  if (req.staff?.role === "admin" || req.staff?.role === "sub_distributor") return next();
  res.status(403).json({ error: "You don't have access to this" });
}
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

/**
 * Vendors — mounted under /api/admin (requireStaff).
 *  - list: the Super Admin all; a distributor / sub-distributor the vendors under it;
 *  - create: the Super Admin (must choose the sub-distributor) or a sub-distributor (under itself);
 *  - everything else: Super Admin only.
 */
const router = Router();

router.get("/", requireVendorListAccess, asyncHandler(listVendors));
router.post("/", requireVendorCreateAccess, asyncHandler(createVendor));

router.use(requireAdminStaff);
router.get("/report", asyncHandler(getVendorReport));
router.get("/pools", asyncHandler(getVendorPools));
router.get("/:id/games", asyncHandler(getVendorGames));
// the balance the admin assigns a Vendor to hand out to its players
router.get("/:id/balance", asyncHandler(getVendorBalance));
router.post("/:id/balance", asyncHandler(adjustVendorBalance));
router.put("/:id/games", asyncHandler(updateVendorGames));
router.patch("/:id", asyncHandler(updateVendor));
router.patch("/:id/permissions", asyncHandler(updateVendorPermissions));
router.post("/:id/reset-password", asyncHandler(resetVendorPassword));
router.patch("/:id/delete", asyncHandler(deleteVendor));
router.delete("/:id/purge", asyncHandler(purgeVendor));

export default router;

import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import {
  listPartners,
  createPartner,
  updatePartner,
  updatePartnerPermissions,
  resetPartnerPassword,
  setPartnerDisabled,
  deletePartner,
  purgePartner,
  getTree,
  moveAccount,
} from "../../controllers/admin/partnersController";

/**
 * The staff tree above the vendors — mounted under /api/admin (requireStaff). Each handler checks who
 * may do what (partnersController): the Super Admin everything; a distributor its own
 * sub-distributors; the parent of an account manages it.
 */
const router = Router();

router.get("/hierarchy/tree", asyncHandler(getTree));
router.post("/hierarchy/move", asyncHandler(moveAccount));

// /distributors and /sub-distributors
const kinds = "/:kind(distributors|sub-distributors)";
router.get(kinds, asyncHandler(listPartners));
router.post(kinds, asyncHandler(createPartner));
router.patch(`${kinds}/:id`, asyncHandler(updatePartner));
router.patch(`${kinds}/:id/permissions`, asyncHandler(updatePartnerPermissions));
router.post(`${kinds}/:id/reset-password`, asyncHandler(resetPartnerPassword));
router.patch(`${kinds}/:id/disable`, asyncHandler(setPartnerDisabled));
router.patch(`${kinds}/:id/delete`, asyncHandler(deletePartner));
router.delete(`${kinds}/:id/purge`, asyncHandler(purgePartner));

export default router;

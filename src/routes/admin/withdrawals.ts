import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { listWithdrawals, approveWithdrawal, rejectWithdrawal } from "../../controllers/admin/withdrawalsController";

/** Players' withdrawal requests — each Vendor its own players'; who may decide is checked in the controller. */
const router = Router();

router.get("/", asyncHandler(listWithdrawals));
router.post("/:id/approve", asyncHandler(approveWithdrawal));
router.post("/:id/reject", asyncHandler(rejectWithdrawal));

export default router;

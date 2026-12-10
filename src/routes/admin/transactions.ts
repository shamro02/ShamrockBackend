import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { getTransactions, exportTransactions } from "../../controllers/admin/transactionsController";

/** Dashboard → Transactions Report (mounted behind requireAccess("transactions.view")). */
const router = Router();
router.get("/", asyncHandler(getTransactions));
router.get("/export", asyncHandler(exportTransactions));

export default router;

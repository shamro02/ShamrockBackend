import express, { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { createComingSoon, deleteComingSoon, getLobbyGames, setGameEnabled, updateLobbyGame } from "../../controllers/lobbyController";
import { requireAdminStaff } from "../../middleware/requireStaff";
import { getVendorVisibility, setGameHiddenForVendors } from "../../controllers/lobbyVendorsController";

const router = Router();

router.get("/", asyncHandler(getLobbyGames));
// "Choose vendors": hide a game for chosen Vendors (their own game lists) — Super Admin only.
router.get("/vendor-visibility", requireAdminStaff, asyncHandler(getVendorVisibility));
router.put("/:slug/hidden-for", requireAdminStaff, asyncHandler(setGameHiddenForVendors));
router.put("/:slug", asyncHandler(updateLobbyGame));
// Games On/Off: the site-wide switch — Super Admin only (the lobby_games.manage permission isn't enough).
router.put("/:slug/enabled", requireAdminStaff, asyncHandler(setGameEnabled));
// Games On/Off → "Add coming soon card": the body is the card picture — Super Admin only.
router.post(
  "/coming-soon",
  requireAdminStaff,
  express.raw({ type: ["image/webp", "image/jpeg"], limit: "2mb" }),
  asyncHandler(createComingSoon)
);
router.delete("/coming-soon/:slug", requireAdminStaff, asyncHandler(deleteComingSoon));

export default router;

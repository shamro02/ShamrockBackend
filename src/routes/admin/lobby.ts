import express, { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { createComingSoon, deleteComingSoon, getLobbyGames, setGameEnabled, updateLobbyGame } from "../../controllers/lobbyController";
import { requireAdminStaff } from "../../middleware/requireStaff";

const router = Router();

router.get("/", asyncHandler(getLobbyGames));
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

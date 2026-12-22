import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { getLobbyGames, setGameEnabled, updateLobbyGame } from "../../controllers/lobbyController";
import { requireAdminStaff } from "../../middleware/requireStaff";

const router = Router();

router.get("/", asyncHandler(getLobbyGames));
router.put("/:slug", asyncHandler(updateLobbyGame));
// Games On/Off: the site-wide switch — Super Admin only (the lobby_games.manage permission isn't enough).
router.put("/:slug/enabled", requireAdminStaff, asyncHandler(setGameEnabled));

export default router;

import { Router } from "express";
import { getBalance, getSpinHistory, getBalanceHistory, claimDemoCredits } from "../controllers/userController";
import { collectDailyBonus, getDailyBonus, pickDailyBonusBox } from "../controllers/dailyBonusController";
import { requireAuth } from "../middleware/requireAuth";
import { getFavorites, setFavorite } from "../controllers/favoritesController";
import { getMyAnnouncements, markAnnouncementsRead, clearAnnouncements } from "../controllers/announcementsController";
import { getLeaderboard, getMyLevel } from "../controllers/leaderboardController";
import { playerVendorId, vendorBlockedGames } from "../services/vendorAccess";
import { claimReward, hasOpenReward } from "../services/playerRewards";
import { asyncHandler } from "../utils/asyncHandler";
import { changeMyPassword } from "../controllers/passwordController";
import { markInGame, markLeftGame } from "../realtime/inGame";
import { getMyWithdrawals, createWithdrawal, cancelWithdrawal } from "../controllers/withdrawalController";
import { balanceStream, balanceStreamTicket } from "../controllers/balanceStreamController";

const router = Router();

// The live balance stream authenticates with a short-lived ticket (EventSource can't send the
// Bearer header), so it stays outside requireAuth below.
router.get("/balance-stream", asyncHandler(balanceStream));

router.use(requireAuth);
router.get("/balance", asyncHandler(getBalance));
router.get("/balance-stream-ticket", asyncHandler(balanceStreamTicket));
/** A player changes their own password — once (controllers/passwordController.ts). */
router.post("/change-password", asyncHandler(changeMyPassword));
/** "Still active" signal from the browser while the player really is doing something (about once a
 * minute) — requireAuth above records it. Every account is logged out after 5 idle minutes
 * (services/playerIdle.ts). */
router.post("/activity", (_req, res) => {
  res.status(204).send();
});
/** Player Rewards: whether one is waiting (the game asks now and then), and — on the spin that
 * starts the reward round — claiming it for a game (returns what's left to pay). */
router.get(
  "/reward",
  asyncHandler(async (req, res) => {
    res.json({ waiting: await hasOpenReward(req.userId!) });
  })
);
router.post(
  "/reward/claim",
  asyncHandler(async (req, res) => {
    const gameId = typeof req.body?.gameId === "string" ? req.body.gameId : "";
    res.json({ reward: await claimReward(req.userId!, gameId) });
  })
);
/** Games switched off for this player's Vendor — the lobby hides them. Only the Vendor's list: the games
 * switched off site-wide (Games On/Off) reach the page live over its socket ("lobby"), so switching one
 * back on shows it without a reload. The server still refuses both (services/vendorAccess.ts). */
router.get(
  "/blocked-games",
  asyncHandler(async (req, res) => {
    res.json({ blockedGames: await vendorBlockedGames(await playerVendorId(req.userId!)) });
  })
);
/** Announcements from the player's own Vendor (home page megaphone) and marking them read. */
router.get("/announcements", asyncHandler(getMyAnnouncements));
router.post("/announcements/read", asyncHandler(markAnnouncementsRead));
router.post("/announcements/clear", asyncHandler(clearAnnouncements));
/** Leaderboard (weekly / monthly / all-time Rank Points, biggest wins) — the player's own Vendor only. */
router.get("/leaderboard", asyncHandler(getLeaderboard));
/** The player's level (tier from all-time Rank Points) for the home page header. */
router.get("/level", asyncHandler(getMyLevel));
/** Favourite games (♥ on the home page cards; the footer's "Favorites" shows only these). */
router.get("/favorites", asyncHandler(getFavorites));
router.put("/favorites/:gameId", asyncHandler(setFavorite));
/** In-game heartbeat (frontend GameAccessGate): while a player is in a game the dashboard can't
 * change their balance (realtime/inGame.ts). */
router.post("/in-game", (req, res) => {
  const gameId = typeof req.body?.gameId === "string" ? req.body.gameId.slice(0, 64) : "";
  if (!gameId) return void res.status(400).json({ error: "gameId required" });
  markInGame(req.userId!, gameId);
  res.status(204).send();
});
router.post("/in-game/leave", (req, res) => {
  markLeftGame(req.userId!);
  res.status(204).send();
});
router.get("/spin-history", asyncHandler(getSpinHistory));
router.get("/balance-history", asyncHandler(getBalanceHistory));
router.post("/demo-credits", asyncHandler(claimDemoCredits));
router.get("/daily-bonus", asyncHandler(getDailyBonus));
router.post("/daily-bonus/pick", asyncHandler(pickDailyBonusBox));
router.post("/daily-bonus/collect", asyncHandler(collectDailyBonus));
/** Withdrawals (home page → REDEEM): ask, see your requests, cancel a pending one. The admin
 * approves in the dashboard (controllers/admin/withdrawalsController.ts). */
router.get("/withdrawals", asyncHandler(getMyWithdrawals));
router.post("/withdrawals", asyncHandler(createWithdrawal));
router.post("/withdrawals/:id/cancel", asyncHandler(cancelWithdrawal));

export default router;

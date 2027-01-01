import express, { Router } from "express";
import { requireAuth } from "../middleware/requireAuth";
import { requireStaff, requireAccess, requireAdminStaff, requireVendorAccess } from "../middleware/requireStaff";
import { listAnnouncements, createAnnouncement, updateAnnouncement, deleteAnnouncement } from "../controllers/announcementsController";
import { asyncHandler } from "../utils/asyncHandler";
import { streamEvents, getSseTicket } from "../controllers/admin/feedController";
import { getProfile, updateProfile, updateAvatar, removeAvatar, changeOwnPassword } from "../controllers/admin/profileController";
import { getMyVendorBalance } from "../controllers/admin/vendorsController";
import { getAdminSiteProtection, updateSiteProtection } from "../controllers/siteProtectionController";
import { getAdminHomeBackground, uploadHomeBackground, removeHomeBackground } from "../controllers/homeBackgroundController";
import { resetAllData } from "../controllers/admin/dataResetController";
import usersRoutes from "./admin/users";
import vendorsRoutes from "./admin/vendors";
import partnersRoutes from "./admin/partners";
import playerRewardsRoutes from "./admin/playerRewards";
import transactionsRoutes from "./admin/transactions";
import forcedOutcomesRoutes from "./admin/forcedOutcomes";
import gameSettingsRoutes from "./admin/gameSettings";
import paytableRoutes from "./admin/paytable";
import earningsRoutes from "./admin/earnings";
import statsRoutes from "./admin/stats";
import feedRoutes from "./admin/feed";
import tigerStrikeRoutes from "./admin/tigerStrike";
import { listJackpotRecords } from "../controllers/admin/jackpotRecordsController";
import { adjustAccountBalance, getAccountBalance, getBalanceReport } from "../controllers/admin/staffBalanceController";
import jackpotRoutes from "./admin/jackpot";
import lobbyRoutes from "./admin/lobby";
import rtpConfigRoutes from "./admin/rtpConfig";
import generalRtpRoutes from "./admin/generalRtp";
import withdrawalsRoutes from "./admin/withdrawals";
import gameHoldRoutes from "./admin/gameHold";
import holdReportRoutes from "./admin/holdReport";
import vendorRewardsRoutes from "./admin/vendorRewards";

/**
 * The dashboard API — the admin (everything) and Vendors (their own dashboard: only the features
 * the admin gave them, see config/vendorPermissions.ts, and only their own players). Every section
 * checks the permission here on the server; the controllers limit a Vendor's data to its players.
 */
const router = Router();

// SSE authenticates itself via a short-lived ticket (EventSource can't send custom
// headers), so this must stay outside the Bearer-token gate below (it checks access itself).
router.get("/events", asyncHandler(streamEvents));

router.use(requireAuth, asyncHandler(requireStaff));
// Live updates for every dashboard page (spins, balance changes, who's online) — every Super Admin
// and Vendor; a Vendor's stream only carries events about its own players (feedController).
router.get("/sse-events-ticket", asyncHandler(getSseTicket));
// the caller's own profile — every Super Admin / Vendor, no permission needed
router.get("/profile", asyncHandler(getProfile));
router.patch("/profile", asyncHandler(updateProfile));
router.put("/profile/avatar", asyncHandler(updateAvatar));
router.delete("/profile/avatar", asyncHandler(removeAvatar));
// own password (Profile → Change password) — every Super Admin / Vendor, only its own
router.put("/profile/password", asyncHandler(changeOwnPassword));
// the caller's own balance (what the account above gave it to hand out) and its history — vendors,
// distributors and sub-distributors
router.get("/my-vendor-balance", asyncHandler(getMyVendorBalance));
// the balance chain (staffBalanceController): admin → distributor → sub-distributor → vendor. Each
// account gives to / takes back from only the accounts directly under it; the report is its own moves.
router.get("/accounts/:id/balance", asyncHandler(getAccountBalance));
router.post("/accounts/:id/balance", asyncHandler(adjustAccountBalance));
router.get("/balance-report", asyncHandler(getBalanceReport));
// players: per-action permissions in routes/admin/users.ts
router.use("/users", usersRoutes);
// vendors: who may do what is checked per route (routes/admin/vendors.ts)
router.use("/vendors", vendorsRoutes);
// the staff tree: distributors, sub-distributors, the tree view and moving accounts (partnersController)
router.use("/", partnersRoutes);
// the Overview page's "Inspect lock" switch (home page + games) — Super Admin only
router.get("/site-protection", requireAdminStaff, asyncHandler(getAdminSiteProtection));
router.put("/site-protection", requireAdminStaff, asyncHandler(updateSiteProtection));
// Overview → "Home page background": the lobby's background picture — Super Admin only. The upload's
// body is the WebP file itself (checked in homeBackgroundController: WebP, ≤ 1 MB, ≥ 1280×720).
router.get("/home-background", requireAdminStaff, asyncHandler(getAdminHomeBackground));
router.put(
  "/home-background",
  requireAdminStaff,
  express.raw({ type: "image/webp", limit: "2mb" }),
  asyncHandler(uploadHomeBackground)
);
router.delete("/home-background", requireAdminStaff, asyncHandler(removeHomeBackground));
// Overview → Danger zone: every balance / history back to 0 (accounts kept) — Super Admin only,
// needs "RESET" + the admin's password again (dataResetController)
router.post("/reset-data", requireAdminStaff, asyncHandler(resetAllData));
// Reward: the Super Admin, or a vendor the Super Admin gave "player_rewards.manage" (its own players only)
router.use("/player-rewards", requireAccess("player_rewards.manage"), playerRewardsRoutes);
// players' withdrawal (redeem) requests — every Vendor decides its own players' (the amount goes to
// its vendor balance); the Super Admin sees all and decides only for players without a Vendor
router.use("/withdrawals", withdrawalsRoutes);
// Jackpot Record: the jackpots won by the caller's own players (who won what) — view only, scoped
// like the Players page. Its own permission, separate from the Jackpot settings (jackpot.manage).
router.get("/jackpot-records", requireAccess("jackpot_records.view"), asyncHandler(listJackpotRecords));
// Game Hold: per game, normal play or collect-up-to-max / pay-back-down-to-min — Super Admin only
router.use("/game-hold", requireAdminStaff, gameHoldRoutes);
// Hold Report (view only): the Super Admin, or an account the Super Admin gave "hold_report.view" —
// only its own vendor(s), checked in the route
router.use("/hold-report", requireAccess("hold_report.view"), holdReportRoutes);
// Vendor Reward: house hold pool → benchmark pool, for a vendor's players to win — Super Admin only
router.use("/vendor-rewards", requireAdminStaff, vendorRewardsRoutes);
// Announcements: a Vendor manages its own (messages to its own players); the Super Admin views them
router.get("/announcements", requireAccess("announcements.manage"), asyncHandler(listAnnouncements));
router.post("/announcements", requireVendorAccess("announcements.manage"), asyncHandler(createAnnouncement));
router.put("/announcements/:id", requireVendorAccess("announcements.manage"), asyncHandler(updateAnnouncement));
router.delete("/announcements/:id", requireVendorAccess("announcements.manage"), asyncHandler(deleteAnnouncement));
router.use("/stats", requireAccess("overview.view"), statsRoutes);
router.use("/earnings", requireAccess("earnings.view"), earningsRoutes);
router.use("/transactions", requireAccess("transactions.view"), transactionsRoutes);
// Reward (forced outcomes) — Super Admin only
router.use("/forced-outcomes", requireAdminStaff, forcedOutcomesRoutes);
// site-wide settings (they change the game for every player)
router.use("/game-settings", requireAccess("rtp_control.manage", "game_rtp.manage"), gameSettingsRoutes);
router.use("/paytable", requireAccess("rtp_control.manage", "game_rtp.manage"), paytableRoutes);
router.use("/rtp-config", requireAccess("rtp_control.manage", "game_rtp.manage"), rtpConfigRoutes);
router.use("/general-rtp", requireAccess("general_rtp.manage"), generalRtpRoutes);
router.use("/tiger-strike", requireAccess("tiger_strike.manage"), tigerStrikeRoutes);
router.use("/jackpot", requireAccess("jackpot.manage"), jackpotRoutes);
router.use("/lobby", requireAccess("lobby_games.manage"), lobbyRoutes);
// live feed: /spins/recent and the SSE ticket
router.use("/", requireAccess("live_feed.view"), feedRoutes);

export default router;

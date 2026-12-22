import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { requireAccess, requireVendorAccess } from "../../middleware/requireStaff";
import {
  listUsers,
  onlineNow,
  createUser,
  getUser,
  updateUser,
  resetPassword,
  disableUser,
  deleteUser,
  purgeUser,
  adjustUserBalance,
} from "../../controllers/admin/usersController";

/**
 * Players.
 *  - Viewing (list, details): the admin (every player) or a Vendor with players.view (its own).
 *  - Creating: a Vendor with players.create (the player is its own), or the admin, who must pick
 *    the Vendor the new player belongs to (the controller checks that).
 *  - Managing (edit, reset password, disable, delete, purge, money): the player's Vendor only, with
 *    the matching permission — the admin gets 403. Money: balance.add / balance.remove, checked in
 *    the controller (it depends on the action).
 * The list is also needed by Force Outcome.
 */
const router = Router();

router.get("/online-now", requireAccess("players.view", "overview.view"), asyncHandler(onlineNow));
router.get("/", requireAccess("players.view", "player_rewards.manage"), asyncHandler(listUsers));
router.post("/", requireAccess("players.create"), asyncHandler(createUser));
router.get("/:id", requireAccess("players.view"), asyncHandler(getUser));
router.patch("/:id", requireVendorAccess("players.edit"), asyncHandler(updateUser));
router.post("/:id/reset-password", requireVendorAccess("players.reset_password"), asyncHandler(resetPassword));
router.patch("/:id/disable", requireVendorAccess("players.disable"), asyncHandler(disableUser));
router.patch("/:id/delete", requireVendorAccess("players.delete"), asyncHandler(deleteUser));
router.delete("/:id/purge", requireVendorAccess("players.delete"), asyncHandler(purgeUser));
router.post("/:id/balance-adjustments", requireVendorAccess("balance.add", "balance.remove"), asyncHandler(adjustUserBalance));

export default router;

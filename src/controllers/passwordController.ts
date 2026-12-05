import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { User } from "../models/User";
import { encryptPassword } from "../utils/passwordVault";
import { PLAYER_PASSWORD_MIN } from "./admin/usersController";

/**
 * POST /api/users/change-password { currentPassword, newPassword, confirmPassword }
 * A player changes their own password — ONCE. After that only their vendor can change it (Reset
 * password on the dashboard). The username can never be changed. The vendor still sees the new
 * password if it has "View passwords", as with any player password.
 */
export async function changeMyPassword(req: Request, res: Response): Promise<void> {
  const { currentPassword, newPassword, confirmPassword } = req.body ?? {};
  const user = await User.findById(req.userId).select("role passwordHash playerPasswordChangedAt deletedAt");
  if (!user || user.deletedAt) return void res.status(404).json({ error: "User not found" });
  if (user.role !== "user") return void res.status(403).json({ error: "Staff change their password from the dashboard" });
  if (user.playerPasswordChangedAt) {
    return void res
      .status(403)
      .json({ error: "You've already changed your password once. Please ask your vendor to change it.", code: "PASSWORD_CHANGE_USED" });
  }
  if (typeof currentPassword !== "string" || !(await bcrypt.compare(currentPassword, user.passwordHash))) {
    return void res.status(400).json({ error: "Your current password is wrong" });
  }
  if (typeof newPassword !== "string" || newPassword.length < PLAYER_PASSWORD_MIN) {
    return void res.status(400).json({ error: `The new password must be at least ${PLAYER_PASSWORD_MIN} characters` });
  }
  if (newPassword.length > 128) return void res.status(400).json({ error: "The new password is too long" });
  if (newPassword !== confirmPassword) return void res.status(400).json({ error: "The new passwords don't match" });
  if (newPassword === currentPassword) return void res.status(400).json({ error: "Choose a password different from the current one" });

  // only if it's still unused (two requests at once can't both change it)
  const updated = await User.updateOne(
    { _id: user._id, playerPasswordChangedAt: null },
    {
      $set: {
        passwordHash: await bcrypt.hash(newPassword, 10),
        passwordEncrypted: encryptPassword(newPassword),
        playerPasswordChangedAt: new Date(),
      },
    }
  );
  if (updated.modifiedCount === 0) {
    return void res
      .status(403)
      .json({ error: "You've already changed your password once. Please ask your vendor to change it.", code: "PASSWORD_CHANGE_USED" });
  }
  res.json({ ok: true });
}

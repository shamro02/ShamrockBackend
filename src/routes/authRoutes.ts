import { Router } from "express";
import rateLimit from "express-rate-limit";
import { login, me } from "../controllers/authController";
import { User } from "../models/User";
import { createCaptcha } from "../services/captcha";
import { requireAuth } from "../middleware/requireAuth";
import { asyncHandler } from "../utils/asyncHandler";

const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many login attempts. Please try again later." },
});

const router = Router();

// No sign-up / register route: nobody creates their own account. Players are created from the
// dashboard by their Vendor (or by the Super Admin under a chosen Vendor).
router.post("/login", loginRateLimiter, asyncHandler(login));
router.get("/me", requireAuth, asyncHandler(me));

const captchaRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Please try again later." },
});
/** A new code picture for the re-login after inactivity (services/captcha.ts): { id, svg }. */
router.get("/captcha", captchaRateLimiter, (_req, res) => {
  res.set("Cache-Control", "no-store").json(createCaptcha());
});
/** A Vendor's browser saw 60 minutes without activity: log the account out on the server now (its
 * next login needs the code). Other roles: nothing to do here. */
router.post(
  "/idle-lock",
  requireAuth,
  asyncHandler(async (req, res) => {
    await User.updateOne({ _id: req.userId, role: "vendor" }, { $set: { idleLocked: true } });
    res.status(204).send();
  })
);

export default router;

import { Router } from "express";
import rateLimit from "express-rate-limit";
import { login, me } from "../controllers/authController";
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

export default router;

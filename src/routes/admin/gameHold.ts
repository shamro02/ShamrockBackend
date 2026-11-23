import { Router } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { GameHoldSetting } from "../../models/GameHoldSetting";
import { VendorGameHold } from "../../models/VendorGameHold";
import { User } from "../../models/User";
import { GAME_METAS } from "../gameRoutes";
import { clearGameHoldCache, PAY_SPIN_CAP_PERCENT, PAY_SPIN_MIN_BET_X } from "../../services/houseHold";

/**
 * Dashboard → Game Hold (Super Admin only — mounted behind requireAdminStaff): per game, normal
 * play or Game Hold mode with its min / max hold and min / max RTP (models/GameHoldSetting.ts). One
 * setting per game for every Vendor; each Vendor's own hold for the game follows it.
 */
const router = Router();

const DEFAULTS = { enabled: false, minAmount: 20, maxAmount: 1000, rtpMin: 40, rtpMax: 120 };
const round = (n: number) => Math.round(n * 100) / 100;

/** GET /api/admin/game-hold — every game, its setting, and each Vendor's hold for it right now. */
router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const [settings, holds, vendors] = await Promise.all([
      GameHoldSetting.find().lean(),
      VendorGameHold.find().select("vendorKey gameId wagered won phase").lean(),
      User.find({ role: "vendor", deletedAt: null }).select("username").lean(),
    ]);
    const byGame = new Map(settings.map((s) => [s.gameId, s]));
    const vendorName = new Map(vendors.map((v) => [String(v._id), v.username]));
    res.json({
      paySpinCapPercent: PAY_SPIN_CAP_PERCENT,
      paySpinMinBetX: PAY_SPIN_MIN_BET_X,
      games: GAME_METAS.map((m) => {
        const s = byGame.get(m.id);
        return {
          gameId: m.id,
          name: m.name,
          setting: s
            ? { enabled: s.enabled, minAmount: s.minAmount, maxAmount: s.maxAmount, rtpMin: s.rtpMin, rtpMax: s.rtpMax, updatedAt: s.updatedAt }
            : { ...DEFAULTS, updatedAt: null },
          vendors: holds
            .filter((h) => h.gameId === m.id && (h.vendorKey === "none" || vendorName.has(h.vendorKey)))
            .map((h) => ({
              vendor: h.vendorKey === "none" ? "No vendor" : vendorName.get(h.vendorKey)!,
              /** bets − wins: the hold Game Hold mode works with */
              hold: round(h.wagered - h.won),
              phase: h.phase ?? "collect",
            }))
            .sort((a, b) => a.vendor.localeCompare(b.vendor)),
        };
      }),
    });
  })
);

/** PUT /api/admin/game-hold/:gameId { enabled, minAmount, maxAmount, rtpMin, rtpMax } */
router.put(
  "/:gameId",
  asyncHandler(async (req, res) => {
    const { gameId } = req.params;
    if (!GAME_METAS.some((m) => m.id === gameId)) return void res.status(404).json({ error: "Unknown game" });
    const b = req.body ?? {};
    const enabled = b.enabled === true;
    const nums = { minAmount: Number(b.minAmount), maxAmount: Number(b.maxAmount), rtpMin: Number(b.rtpMin), rtpMax: Number(b.rtpMax) };
    if (Object.values(nums).some((n) => !Number.isFinite(n))) return void res.status(400).json({ error: "Every field must be a number" });
    const { minAmount, maxAmount, rtpMin, rtpMax } = nums;
    if (enabled) {
      if (minAmount < 0) return void res.status(400).json({ error: "Min amount can't be below 0" });
      if (maxAmount <= minAmount) return void res.status(400).json({ error: "Max amount must be higher than min amount" });
      if (rtpMin < 0 || rtpMin >= 100) {
        return void res.status(400).json({ error: "Min RTP must be from 0 to below 100%, or the hold can never grow" });
      }
      if (rtpMax <= 100 || rtpMax > 300) {
        return void res.status(400).json({ error: "Max RTP must be above 100% (up to 300%), or the hold can never come down" });
      }
    }
    const setting = await GameHoldSetting.findOneAndUpdate(
      { gameId },
      { $set: { enabled, minAmount: round(minAmount), maxAmount: round(maxAmount), rtpMin: round(rtpMin), rtpMax: round(rtpMax), updatedBy: req.staff!.username } },
      { new: true, upsert: true }
    ).lean();
    // Each Vendor's hold for this game carries on from where it is now (bets − wins), checked
    // against the new min / max: at or above the max → pays back right away; at or below the min →
    // collects; in between → keeps what it was doing (no reset).
    if (enabled) {
      const r = { minAmount: round(minAmount), maxAmount: round(maxAmount) };
      await VendorGameHold.updateMany({ gameId, $expr: { $gte: [{ $subtract: ["$wagered", "$won"] }, r.maxAmount] } }, { $set: { phase: "pay" } });
      await VendorGameHold.updateMany({ gameId, $expr: { $lte: [{ $subtract: ["$wagered", "$won"] }, r.minAmount] } }, { $set: { phase: "collect" } });
    }
    clearGameHoldCache();
    res.json({ setting });
  })
);

export default router;

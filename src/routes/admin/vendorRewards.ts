import { Router } from "express";
import { Types } from "mongoose";
import { asyncHandler } from "../../utils/asyncHandler";
import { User } from "../../models/User";
import { emitVendorEvent } from "../../realtime/eventBus";
import { VendorReward } from "../../models/VendorReward";
import { addVendorReward, holdPool, holdRulesOf, houseHoldPool, vendorHold } from "../../services/houseHold";

/**
 * Dashboard → Vendor → Vendor Reward (Super Admin only — mounted behind requireAdminStaff): gives a
 * vendor's players an amount to win. It moves from the vendor's house hold pool (which may go below 0)
 * to its benchmark pool; the vendor's own Game Hold segments then pay it out and the house hold pool
 * recovers from normal play. What's left of it after a release carries on to the next segment
 * (services/houseHold.ts nextCycle).
 */
const router = Router();

const MAX_REWARD = 100_000;
const HISTORY_LIMIT = 100;
const round = (n: number) => Math.round(n * 100) / 100;

/** GET / — every sub-distributor and vendor to choose from (with the vendor's pools now), and the history. */
router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const [vendors, subs, history] = await Promise.all([
      User.find({ role: "vendor", deletedAt: null }).select("username parentId").sort({ username: 1 }).lean(),
      User.find({ role: "sub_distributor", deletedAt: null }).select("username").sort({ username: 1 }).lean(),
      VendorReward.find().sort({ createdAt: -1 }).limit(HISTORY_LIMIT).populate("vendorId", "username").lean(),
    ]);
    const rows = await Promise.all(
      vendors.map(async (v) => {
        const doc = await vendorHold(v._id as Types.ObjectId);
        const hold = holdPool(doc);
        return {
          vendorId: String(v._id),
          vendor: v.username,
          subDistributorId: v.parentId ? String(v.parentId) : null,
          /** Rewards only work in Game Hold mode. */
          holdOn: !!holdRulesOf(doc),
          hold: round(hold),
          housePool: round(houseHoldPool(doc)),
          rewardLeft: round(Math.min(Math.max(doc.vendorRewardLeft ?? 0, 0), Math.max(hold, 0))),
        };
      })
    );
    res.json({
      subDistributors: subs.map((s) => ({ id: String(s._id), username: s.username })),
      vendors: rows,
      history: history.map((h) => ({
        id: String(h._id),
        vendor: (h.vendorId as unknown as { username?: string } | null)?.username ?? "(deleted vendor)",
        amount: h.amount,
        holdAfter: h.holdAfter,
        housePoolAfter: h.housePoolAfter,
        createdBy: h.createdBy,
        createdAt: h.createdAt,
      })),
    });
  })
);

/** POST / { vendorId, amount } — gives the reward. */
router.post(
  "/",
  asyncHandler(async (req, res) => {
    const { vendorId } = req.body ?? {};
    const amount = round(Number(req.body?.amount));
    if (typeof vendorId !== "string" || !Types.ObjectId.isValid(vendorId)) return void res.status(400).json({ error: "Pick a vendor" });
    if (!Number.isFinite(amount) || amount < 0.01 || amount > MAX_REWARD) {
      return void res.status(400).json({ error: `Amount must be between 0.01 and ${MAX_REWARD.toLocaleString("en-US")}` });
    }
    const vendor = await User.findOne({ _id: vendorId, role: "vendor", deletedAt: null }).select("username").lean();
    if (!vendor) return void res.status(404).json({ error: "Vendor not found" });
    const pools = await addVendorReward(vendor._id as Types.ObjectId, amount);
    if (!pools) return void res.status(409).json({ error: `Game Hold is off for ${vendor.username}. Switch it on first (Game Hold page).` });
    // the money has moved: a history line that can't be saved must not look like a failed reward
    await VendorReward.create({
      vendorId: vendor._id,
      amount,
      holdAfter: round(pools.hold),
      housePoolAfter: round(pools.housePool),
      createdBy: req.staff!.username,
    }).catch((err) => console.error(`[vendor-reward] ${amount} given to ${vendorId}, but its history line wasn't saved`, err));
    // every open Super Admin dashboard updates by itself
    emitVendorEvent({ vendorId: String(vendor._id), change: "reward" });
    res.status(201).json({ ok: true, hold: round(pools.hold), housePool: round(pools.housePool) });
  })
);

export default router;

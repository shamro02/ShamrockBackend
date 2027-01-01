import { Router, Request, Response } from "express";
import { Types } from "mongoose";
import { ClientRtpConfig } from "../../models/ClientRtpConfig";
import { VendorRtpConfig } from "../../models/VendorRtpConfig";
import { User } from "../../models/User";
import { asyncHandler } from "../../utils/asyncHandler";
import { rtpConfigChanged } from "../../services/gameRounds";

/** Every game whose RTP config the admin page stores on the server — ids match each game's
 * /api/games/<id> routes, except "keno", the one config the Keno games share. */
export const SERVER_RTP_CONFIG_GAMES = new Set([
  "buffalo-777",
  "cash-machine",
  "crazy-777",
  "crystal-clover",
  "5x-rewind",
  "fruity-777",
  "gems-deluxe",
  "life-of-luxury",
  "mega-10x-pay",
  "rubber-duck",
  "shamrock-spin",
  "sizzling-7s",
  "the-finer-thing",
  "president-45",
  "crazy-7",
  "gold-bar-7s",
  "fortune-luck",
  "pancncks-gold",
  "top-dollar",
  "vegas-hits",
  "zeus-vs-hades",
  "gem-temple",
  "golden-dragon",
  "hot-7",
  "milky-moolah",
  "luck-shamrock",
  "lucky-777",
  "ultimate-keno",
  "keno",
]);

/** Loose shape check — each game's config has its own shape, and the game validates it in full
 * when it loads it (falling back to its default if it doesn't fit). */
function isPlausibleConfig(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * `?vendorId=` on any route below works on that Vendor's own settings for the game
 * (models/VendorRtpConfig.ts) instead of the shared ones. Super Admin only. Returns:
 * null = no vendorId (the shared settings), an ObjectId = a valid Vendor, false = already answered
 * with an error.
 */
export async function vendorParam(req: Request, res: Response): Promise<Types.ObjectId | null | false> {
  const raw = req.query.vendorId;
  if (raw === undefined || raw === "") return null;
  if (req.staff?.role !== "admin") {
    res.status(403).json({ error: "Only the Super Admin can change a Vendor's RTP" });
    return false;
  }
  if (typeof raw !== "string" || !Types.ObjectId.isValid(raw)) {
    res.status(400).json({ error: "Invalid vendorId" });
    return false;
  }
  const vendor = await User.findOne({ _id: raw, role: "vendor", deletedAt: null }).select("_id").lean();
  if (!vendor) {
    res.status(404).json({ error: "Vendor not found" });
    return false;
  }
  return vendor._id as Types.ObjectId;
}

function checkGame(gameId: string, res: Response): boolean {
  if (SERVER_RTP_CONFIG_GAMES.has(gameId)) return true;
  res.status(404).json({ error: "This game's RTP config isn't stored on the server" });
  return false;
}

/** A Vendor's settings document, created on its first change as a copy of the shared settings —
 * so saving only table 1 for a Vendor still leaves it a table 2 (and the toggle) to fall back on. */
async function vendorDocForWrite(vendorId: Types.ObjectId, gameId: string) {
  const existing = await VendorRtpConfig.findOne({ vendorId, gameId });
  if (existing) return existing;
  const shared = await ClientRtpConfig.findOne({ gameId }).lean();
  return new VendorRtpConfig({
    vendorId,
    gameId,
    config: shared?.config ?? null,
    altConfig: shared?.altConfig ?? null,
    useAlt: shared?.useAlt ?? false,
  });
}

const router = Router();

/** Every game a Vendor has its own settings for (the Vendor's RTP overview). Super Admin only. */
router.get(
  "/vendor/:vendorId/overview",
  asyncHandler(async (req: Request, res: Response) => {
    if (req.staff?.role !== "admin") {
      res.status(403).json({ error: "Admin access required" });
      return;
    }
    if (!Types.ObjectId.isValid(req.params.vendorId)) {
      res.status(400).json({ error: "Invalid vendorId" });
      return;
    }
    const docs = await VendorRtpConfig.find({ vendorId: req.params.vendorId }).select("gameId useAlt config altConfig updatedAt").lean();
    res.json({
      games: docs.map((d) => {
        const active = (d.useAlt && d.altConfig ? d.altConfig : d.config) as Record<string, unknown> | null;
        const target = active?.targetRtpPercent ?? active?.rtpPercent;
        return {
          gameId: d.gameId,
          useAlt: d.useAlt,
          targetRtpPercent: typeof target === "number" ? target : null,
          updatedAt: d.updatedAt,
        };
      }),
    });
  })
);

/** Both saved tables for a game (null when not saved yet) and which one players get. With
 * ?vendorId: that Vendor's (custom: true), or — when it has none — the shared ones (custom: false). */
router.get(
  "/:gameId",
  asyncHandler(async (req: Request, res: Response) => {
    const { gameId } = req.params;
    if (!checkGame(gameId, res)) return;
    const vendorId = await vendorParam(req, res);
    if (vendorId === false) return;
    const own = vendorId ? await VendorRtpConfig.findOne({ vendorId, gameId }).lean() : null;
    const doc = own ?? (await ClientRtpConfig.findOne({ gameId }).lean());
    res.json({
      config: doc?.config ?? null,
      altConfig: doc?.altConfig ?? null,
      useAlt: doc?.useAlt ?? false,
      custom: Boolean(own),
      updatedAt: doc?.updatedAt ?? null,
    });
  })
);

/** The admin's table toggle. Body: { useAlt: boolean }. Turning it on needs a saved table 2. */
router.put(
  "/:gameId/use-alt",
  asyncHandler(async (req: Request, res: Response) => {
    const { gameId } = req.params;
    if (!checkGame(gameId, res)) return;
    const vendorId = await vendorParam(req, res);
    if (vendorId === false) return;
    const useAlt = req.body?.useAlt;
    if (typeof useAlt !== "boolean") {
      res.status(400).json({ error: "useAlt must be true or false" });
      return;
    }
    const updatedBy = req.userId ? String(req.userId) : null;

    if (vendorId) {
      const doc = await vendorDocForWrite(vendorId, gameId);
      if (useAlt && !doc.altConfig) {
        res.status(400).json({ error: "Save table 2 before switching to it" });
        return;
      }
      doc.useAlt = useAlt;
      doc.updatedBy = updatedBy;
      await doc.save();
      rtpConfigChanged(gameId, vendorId);
      res.json({ useAlt: doc.useAlt });
      return;
    }

    if (useAlt) {
      const existing = await ClientRtpConfig.findOne({ gameId }).select("altConfig").lean();
      if (!existing?.altConfig) {
        res.status(400).json({ error: "Save table 2 before switching to it" });
        return;
      }
    }
    const doc = await ClientRtpConfig.findOneAndUpdate(
      { gameId },
      { $set: { useAlt, updatedBy } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    rtpConfigChanged(gameId, null);
    res.json({ useAlt: doc?.useAlt ?? useAlt });
  })
);

/** Saves (replaces) one of a game's tables. Body: { config }. `?table=2` saves table 2, otherwise
 * table 1. */
router.put(
  "/:gameId",
  asyncHandler(async (req: Request, res: Response) => {
    const { gameId } = req.params;
    if (!checkGame(gameId, res)) return;
    const vendorId = await vendorParam(req, res);
    if (vendorId === false) return;
    const { config } = req.body ?? {};
    if (!isPlausibleConfig(config)) {
      res.status(400).json({ error: "config must be an object" });
      return;
    }
    if (JSON.stringify(config).length > 200_000) {
      res.status(400).json({ error: "config is too large" });
      return;
    }
    const field = req.query.table === "2" ? "altConfig" : "config";
    const updatedBy = req.userId ? String(req.userId) : null;

    if (vendorId) {
      const doc = await vendorDocForWrite(vendorId, gameId);
      doc.set(field, config);
      doc.updatedBy = updatedBy;
      await doc.save();
      rtpConfigChanged(gameId, vendorId);
      res.json({ config: doc.get(field), updatedAt: doc.updatedAt });
      return;
    }

    const doc = await ClientRtpConfig.findOneAndUpdate(
      { gameId },
      { $set: { gameId, [field]: config, updatedBy } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    rtpConfigChanged(gameId, null);
    res.json({ config: doc?.[field] ?? config, updatedAt: doc?.updatedAt ?? null });
  })
);

/** "Back to default": deletes a Vendor's own settings for the game (?vendorId required). */
router.delete(
  "/:gameId",
  asyncHandler(async (req: Request, res: Response) => {
    const { gameId } = req.params;
    if (!checkGame(gameId, res)) return;
    const vendorId = await vendorParam(req, res);
    if (vendorId === false) return;
    if (!vendorId) {
      res.status(400).json({ error: "vendorId is required" });
      return;
    }
    await VendorRtpConfig.deleteOne({ vendorId, gameId });
    rtpConfigChanged(gameId, vendorId);
    res.json({ ok: true });
  })
);

export default router;

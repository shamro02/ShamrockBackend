import { Router, Request, Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { SpinHistory } from "../../models/SpinHistory";
import { ClientRtpConfig } from "../../models/ClientRtpConfig";
import { GeneralRtpSetting } from "../../models/GeneralRtpSetting";

/** Limits the page accepts (each game's own range is checked by the game itself). */
const MIN_RTP = 50;
const MAX_RTP = 100;
const WINDOW_CHOICES = [1, 7, 30, 90, 365];

const router = Router();

const targetOf = (config: unknown): number | null => {
  const t = (config as { targetRtpPercent?: unknown } | null)?.targetRtpPercent;
  return typeof t === "number" && Number.isFinite(t) ? t : null;
};

/**
 * Everything the General RTP page needs in one call:
 *  - settings: the overall target, the betting window (days) and the locked games;
 *  - betting: money bet / won and spins per game over that window (from SpinHistory — free spins
 *    are logged with a 0 bet, so their wins still count towards the game's real RTP);
 *  - configs: each game's saved target for table 1 and table 2, and which table players get.
 * `?days=` overrides the saved window for this one call.
 */
router.get(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const saved = await GeneralRtpSetting.findOne({ key: "general" }).lean();
    const settings = {
      targetRtpPercent: saved?.targetRtpPercent ?? 85,
      windowDays: saved?.windowDays ?? 30,
      locked: saved?.locked ?? [],
      generalLocked: saved?.generalLocked ?? true,
      updatedAt: saved?.updatedAt ?? null,
    };
    const daysParam = Number(req.query.days);
    const days = WINDOW_CHOICES.includes(daysParam) ? daysParam : settings.windowDays;
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const [betting, configs] = await Promise.all([
      SpinHistory.aggregate<{ _id: string; bet: number; win: number; spins: number }>([
        { $match: { createdAt: { $gte: since } } },
        { $group: { _id: "$gameId", bet: { $sum: "$betAmount" }, win: { $sum: "$winAmount" }, spins: { $sum: 1 } } },
      ]),
      ClientRtpConfig.find({}).select("gameId config altConfig useAlt").lean(),
    ]);

    res.json({
      settings,
      days,
      betting: betting.map((b) => ({ gameId: b._id, bet: b.bet, win: b.win, spins: b.spins })),
      configs: configs.map((c) => ({
        gameId: c.gameId,
        target: targetOf(c.config),
        altTarget: targetOf(c.altConfig),
        hasConfig: !!c.config,
        hasAltConfig: !!c.altConfig,
        useAlt: !!c.useAlt,
      })),
    });
  })
);

/** Saves the page's own settings. Body: { targetRtpPercent, windowDays, locked: string[], generalLocked?: boolean }. */
router.put(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const { targetRtpPercent, windowDays, locked, generalLocked } = req.body ?? {};
    if (typeof targetRtpPercent !== "number" || !(targetRtpPercent >= MIN_RTP && targetRtpPercent <= MAX_RTP)) {
      res.status(400).json({ error: `targetRtpPercent must be between ${MIN_RTP} and ${MAX_RTP}` });
      return;
    }
    if (!WINDOW_CHOICES.includes(windowDays)) {
      res.status(400).json({ error: `windowDays must be one of ${WINDOW_CHOICES.join(", ")}` });
      return;
    }
    if (!Array.isArray(locked) || !locked.every((g) => typeof g === "string" && g.length < 64) || locked.length > 100) {
      res.status(400).json({ error: "locked must be a list of game ids" });
      return;
    }
    if (generalLocked !== undefined && typeof generalLocked !== "boolean") {
      res.status(400).json({ error: "generalLocked must be true or false" });
      return;
    }
    const doc = await GeneralRtpSetting.findOneAndUpdate(
      { key: "general" },
      { $set: { targetRtpPercent, windowDays, locked, generalLocked: generalLocked ?? true, updatedBy: req.userId ? String(req.userId) : null } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({
      targetRtpPercent: doc.targetRtpPercent,
      windowDays: doc.windowDays,
      locked: doc.locked,
      generalLocked: doc.generalLocked,
      updatedAt: doc.updatedAt,
    });
  })
);

export default router;

import { Request, Response } from "express";
import { SpinHistory } from "../../models/SpinHistory";
import { userIdScope } from "../../middleware/requireStaff";

type Range = "today" | "week" | "month" | "year";

function rangeStart(range: Range): { start: Date; bucketUnit: "hour" | "day" | "month" } {
  const now = new Date();
  switch (range) {
    case "today":
      return { start: new Date(now.getFullYear(), now.getMonth(), now.getDate()), bucketUnit: "hour" };
    case "week":
      return { start: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000), bucketUnit: "day" };
    case "month":
      return { start: new Date(now.getFullYear(), now.getMonth() - 1, now.getDate()), bucketUnit: "day" };
    case "year":
      return { start: new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()), bucketUnit: "month" };
  }
}

/** "YYYY-MM-DD" → that day's local midnight, or null when missing or not a real date. */
function parseDay(v: unknown): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ""));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null;
}

/**
 * GET /api/admin/earnings?range=today|week|month|year[&gameId=]
 * or ?from=YYYY-MM-DD&to=YYYY-MM-DD (a custom range, both days included; overrides range) — points
 * per hour up to 2 days, per day up to ~3 months, per month beyond.
 */
export async function getEarnings(req: Request, res: Response): Promise<void> {
  const range = (["today", "week", "month", "year"].includes(String(req.query.range))
    ? req.query.range
    : "today") as Range;

  const from = parseDay(req.query.from);
  const toDay = parseDay(req.query.to);
  const custom = from !== null && toDay !== null && from <= toDay;
  const end = custom ? new Date(toDay.getFullYear(), toDay.getMonth(), toDay.getDate() + 1) : new Date();
  const days = custom ? (end.getTime() - from.getTime()) / 864e5 : 0;
  const { start, bucketUnit } = custom
    ? { start: from, bucketUnit: (days <= 2 ? "hour" : days <= 93 ? "day" : "month") as "hour" | "day" | "month" }
    : rangeStart(range);
  const gameId = typeof req.query.gameId === "string" && req.query.gameId ? req.query.gameId : undefined;
  // a Vendor: only its own players' spins
  const match: Record<string, unknown> = {
    createdAt: custom ? { $gte: start, $lt: end } : { $gte: start },
    ...(await userIdScope(req.staff!)),
  };
  if (gameId) match.gameId = gameId;

  const [series, summaryAgg] = await Promise.all([
    SpinHistory.aggregate([
      { $match: match },
      {
        $group: {
          _id: { $dateTrunc: { date: "$createdAt", unit: bucketUnit } },
          wagered: { $sum: "$betAmount" },
          totalWin: { $sum: "$winAmount" },
          spinCount: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
      {
        $project: {
          _id: 0,
          bucket: "$_id",
          wagered: 1,
          totalWin: 1,
          net: { $subtract: ["$wagered", "$totalWin"] },
          spinCount: 1,
        },
      },
    ]),
    SpinHistory.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          wagered: { $sum: "$betAmount" },
          totalWin: { $sum: "$winAmount" },
          spinCount: { $sum: 1 },
        },
      },
    ]),
  ]);

  const summary = summaryAgg[0] ?? { wagered: 0, totalWin: 0, spinCount: 0 };
  const net = summary.wagered - summary.totalWin;
  const holdPercent = summary.wagered > 0 ? (net / summary.wagered) * 100 : 0;
  const rtpActual = summary.wagered > 0 ? (summary.totalWin / summary.wagered) * 100 : 0;

  res.json({
    range,
    ...(custom ? { from: req.query.from, to: req.query.to } : {}),
    // the period and the size of each point (so the chart can show the whole period)
    start: start.toISOString(),
    end: end.toISOString(),
    bucketUnit,
    gameId: gameId ?? null,
    series,
    summary: {
      wagered: summary.wagered,
      paidOut: summary.totalWin,
      net,
      holdPercent,
      rtpActual,
      spinCount: summary.spinCount,
    },
  });
}

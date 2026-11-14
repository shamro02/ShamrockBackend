import { Request, Response } from "express";
import { SpinHistory } from "../../models/SpinHistory";
import { User } from "../../models/User";
import { mintSseTicket, consumeSseTicket } from "../../utils/sseTicket";
import { eventBus } from "../../realtime/eventBus";
import { registerSseClient } from "../../realtime/sse";
import { playerScope, userIdScope } from "../../middleware/requireStaff";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
/** How often a Vendor's live stream re-reads which players are its own (new / moved players). */
const VENDOR_REFRESH_MS = 30_000;

/** Recent spins — every player for the admin, a Vendor's own players for a Vendor. */
export async function getRecentSpins(req: Request, res: Response): Promise<void> {
  const staff = req.staff!;
  const gameId = typeof req.query.gameId === "string" && req.query.gameId ? req.query.gameId : undefined;
  const username = typeof req.query.username === "string" ? req.query.username.trim() : "";
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(req.query.limit) || DEFAULT_LIMIT));

  const filter: Record<string, unknown> = { ...(await userIdScope(staff)) };
  if (gameId) filter.gameId = gameId;

  if (username) {
    // Escape regex metacharacters so a literal search string (e.g. containing "+") can't break the query.
    const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const matchingUsers = await User.find({ ...playerScope(staff), username: { $regex: escaped, $options: "i" } }).select("_id");
    if (matchingUsers.length === 0) {
      res.json({ spins: [] });
      return;
    }
    filter.userId = { $in: matchingUsers.map((u) => u._id) };
  }

  const spins = await SpinHistory.find(filter).sort({ createdAt: -1 }).limit(limit).populate("userId", "username");
  res.json({ spins });
}

/** Only reached behind live_feed.view (routes/adminRoutes.ts). */
/** A one-time ticket for the live event stream — every Super Admin / Vendor (routes/adminRoutes.ts). */
export async function getSseTicket(req: Request, res: Response): Promise<void> {
  res.json({ ticket: mintSseTicket(req.userId as string) });
}

export async function streamEvents(req: Request, res: Response): Promise<void> {
  const ticket = String(req.query.ticket ?? "");
  const claim = consumeSseTicket(ticket);
  if (!claim) {
    res.status(401).json({ error: "Invalid or expired ticket" });
    return;
  }

  // Every Super Admin / Vendor gets live updates (its dashboard pages refresh themselves); a Vendor
  // only ever receives events about its own players (below).
  const user = await User.findById(claim.userId).select("role disabled deletedAt").lean();
  const allowed = !!user && !user.disabled && !user.deletedAt && (user.role === "admin" || user.role === "vendor");
  if (!allowed) {
    res.status(403).json({ error: "Dashboard access required" });
    return;
  }

  if (user.role === "admin") {
    registerSseClient(req, res, eventBus, ["spin", "balance", "presence"]);
    return;
  }

  // Vendor: only events about its own players.
  const own = new Set<string>();
  const refresh = async () => {
    const players = await User.find({ role: "user", vendorId: user._id }).select("_id").lean();
    own.clear();
    for (const p of players) own.add(String(p._id));
  };
  await refresh();
  const timer = setInterval(() => void refresh().catch(() => {}), VENDOR_REFRESH_MS);
  req.on("close", () => clearInterval(timer));
  registerSseClient(req, res, eventBus, ["spin", "balance", "presence"], (payload) =>
    own.has(String((payload as { userId?: string })?.userId))
  );
}

import { Request, Response } from "express";
import { User } from "../models/User";
import { eventBus, type BalanceEvent } from "../realtime/eventBus";
import { registerSseClient } from "../realtime/sse";
import { consumeSseTicket, mintSseTicket } from "../utils/sseTicket";

/**
 * The player's own balance, live: the home page keeps this stream open and the server pushes every
 * balance change made outside a spin (a Vendor adding / redeeming balance, an approved withdrawal,
 * the daily bonus, demo credits) — so the header balance follows at once, without a reload.
 */

/** GET /api/users/balance-stream-ticket — a short-lived, single-use ticket for the stream below
 * (EventSource can't send the Bearer header). */
export async function balanceStreamTicket(req: Request, res: Response): Promise<void> {
  res.json({ ticket: mintSseTicket(String(req.userId)) });
}

/** GET /api/users/balance-stream?ticket=… — `balance` events ({ newBalance, delta, … }) for this player only. */
export async function balanceStream(req: Request, res: Response): Promise<void> {
  const claimed = consumeSseTicket(String(req.query.ticket ?? ""));
  if (!claimed) return void res.status(401).json({ error: "Invalid or expired ticket" });
  const user = await User.findById(claimed.userId).select("disabled deletedAt").lean();
  if (!user || user.disabled || user.deletedAt) return void res.status(401).json({ error: "Account is no longer active" });
  registerSseClient(req, res, eventBus, ["balance"], (payload) => (payload as BalanceEvent).userId === claimed.userId);
}

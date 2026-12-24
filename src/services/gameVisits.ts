import { Types } from "mongoose";
import { GameVisit, type VisitExitReason } from "../models/GameVisit";
import { emitVisitEvent } from "../realtime/eventBus";
import { playerVendorId } from "./vendorAccess";

/**
 * Game visits for the Live Feed: a row when a player opens a game, closed when they leave it.
 * Called by realtime/inGame.ts (game:enter / game:leave on the socket, the /in-game heartbeat, and
 * its timeout sweep), so every way in or out of a game is covered in one place.
 *
 * Writes never block the caller: each player's writes run one after another (an exit is always
 * written before the next visit's enter), and a failed write is only logged.
 */

/** A visit to the same game closed less than this long ago is opened again instead of starting a
 * new one (a page reload, a short connection drop, the server coming back after a restart). */
const REOPEN_WITHIN_MS = 60_000;

const open = new Map<string, { id: Types.ObjectId; gameId: string; enteredAt: Date }>();
const queues = new Map<string, Promise<void>>();

function queue(userId: string, task: () => Promise<void>): void {
  const prev = queues.get(userId) ?? Promise.resolve();
  const next = prev
    .then(task)
    .catch((err) => console.error("[game visits] write failed", err))
    .finally(() => {
      if (queues.get(userId) === next) queues.delete(userId);
    });
  queues.set(userId, next);
}

async function close(userId: string, reason: VisitExitReason, at: Date): Promise<void> {
  const cur = open.get(userId);
  if (!cur) return;
  open.delete(userId);
  await GameVisit.updateOne({ _id: cur.id, exitedAt: null }, { $set: { exitedAt: at, exitReason: reason } });
  emitVisitEvent({
    id: String(cur.id),
    userId,
    gameId: cur.gameId,
    enteredAt: cur.enteredAt.toISOString(),
    exitedAt: at.toISOString(),
    exitReason: reason,
  });
}

/** The player is in `gameId` now (repeat calls for the same game do nothing). */
export function visitEntered(userId: string, gameId: string, at = new Date()): void {
  const cur = open.get(userId);
  if (cur && cur.gameId === gameId) return;
  queue(userId, async () => {
    const now = open.get(userId);
    if (now && now.gameId === gameId) return;
    if (now) await close(userId, "switched", at);
    const reopened = await GameVisit.findOneAndUpdate(
      // not one left for another game (A → B → A is two visits to A)
      { userId, gameId, exitedAt: { $gte: new Date(at.getTime() - REOPEN_WITHIN_MS) }, exitReason: { $ne: "switched" } },
      { $set: { exitedAt: null, exitReason: null } },
      { sort: { exitedAt: -1 }, new: true }
    ).lean();
    const visit =
      reopened ??
      (await GameVisit.create({ userId, vendorId: await playerVendorId(userId), gameId, enteredAt: at })).toObject();
    open.set(userId, { id: visit._id as Types.ObjectId, gameId, enteredAt: visit.enteredAt });
    emitVisitEvent({
      id: String(visit._id),
      userId,
      gameId,
      enteredAt: visit.enteredAt.toISOString(),
      exitedAt: null,
      exitReason: null,
    });
  });
}

/** The player is out of their game: `at` is when they were last seen in it. */
export function visitExited(userId: string, reason: VisitExitReason, at = new Date()): void {
  queue(userId, () => close(userId, reason, at));
}

/** On startup: visits still open were cut by the restart (players still in a game open them again
 * as their pages reconnect — see REOPEN_WITHIN_MS). */
export async function closeOpenVisits(): Promise<void> {
  await GameVisit.updateMany({ exitedAt: null }, { $set: { exitedAt: new Date(), exitReason: "restart" } });
}

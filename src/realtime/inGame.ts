import { emitPresenceEvent } from "./eventBus";
import { visitEntered, visitExited } from "../services/gameVisits";

/**
 * Which players are inside a game right now. Every open game page (frontend GameAccessGate) sends
 * a heartbeat with its game id every ~15 s, and "left" when it closes. A player whose heartbeat
 * stopped (tab killed, connection lost) counts as out after IN_GAME_TIMEOUT_MS.
 *
 * While a player is in a game their balance can't be changed from the dashboard (add / remove
 * money, approving a withdrawal): the game keeps its own running balance during play, so a change
 * made underneath it would be lost or shown wrong.
 */
const IN_GAME_TIMEOUT_MS = 40_000;
const SWEEP_INTERVAL_MS = 10_000;

const playing = new Map<string, { gameId: string; at: number }>();

export function markInGame(userId: string, gameId: string): void {
  const prev = playing.get(userId);
  playing.set(userId, { gameId, at: Date.now() });
  if (!prev || prev.gameId !== gameId) emitPresenceEvent({ userId, online: true, inGame: gameId });
  // the Live Feed's game visits (a repeat for the same game does nothing)
  visitEntered(userId, gameId);
}

export function markLeftGame(userId: string): void {
  if (playing.delete(userId)) {
    emitPresenceEvent({ userId, online: true, inGame: null });
    visitExited(userId, "left");
  }
}

/** The game the player is in right now, or null. */
export function inGameOf(userId: string): string | null {
  const entry = playing.get(userId);
  if (!entry) return null;
  if (Date.now() - entry.at > IN_GAME_TIMEOUT_MS) {
    playing.delete(userId);
    visitExited(userId, "timeout", new Date(entry.at));
    return null;
  }
  return entry.gameId;
}

export const PLAYER_IN_GAME_ERROR = "Player is in the game — the balance can't be changed until they leave it.";

setInterval(() => {
  const now = Date.now();
  for (const [userId, entry] of playing) {
    if (now - entry.at > IN_GAME_TIMEOUT_MS) {
      playing.delete(userId);
      emitPresenceEvent({ userId, online: true, inGame: null });
      // out since its last heartbeat
      visitExited(userId, "timeout", new Date(entry.at));
    }
  }
}, SWEEP_INTERVAL_MS).unref();

import fs from "fs";
import path from "path";
import { Types } from "mongoose";
import type { IGameRound } from "../models/GameRound";
import { onDrop, stampStillGood, trackSaving, watchStamp } from "./fastSpinWatch";
import { readHoldCopy, type HoldCopy } from "./houseHold";

/**
 * Fast spins: a player's spins answered from memory, saved to the database right after the answer.
 *
 * After a player's first spin (played the normal way), this keeps in memory what their next spins start
 * from: their balance, how their game plays (Vendor, RTP; only players without a reward boost or a
 * recovery), and their Vendor's hold. A spin is then drawn, its money taken from the hold copy and the
 * balance copy, written to a journal file on this server's disk, and answered — then saved to the database
 * in full (round, hold, balance, history), still in the player's turn: their next request waits for it.
 *
 * The copies stay true because every other write to a balance, a hold, or a player's rewards drops them
 * and waits for the fast spins already answered to be saved first (services/fastSpinWatch.ts). After a
 * crash, the journal's spins that weren't saved yet are saved at startup, before anything else runs.
 *
 * Only works with ONE server process (the copies live in its memory): FAST_SPINS=0 turns it off.
 */

export const FAST_SPINS_ON =
  process.env.FAST_SPINS !== "0" && !(process.env.exec_mode === "cluster_mode" && process.env.instances !== "1");

/** Game settings kept this long; then one spin goes the normal way and reads them again. */
const GAME_KEEP_MS = 60_000;
/** Answers kept for repeats of the same spin id (a lost answer asked again). */
const ANSWERS_KEPT = 20;

interface GameCopy {
  vendorId: Types.ObjectId | null;
  vendorKey: string;
  rtpPercent: number;
  at: number;
}

interface PlayerCopy {
  balance: number;
  games: Map<string, GameCopy>;
  answers: Map<string, unknown>;
}

const players = new Map<string, PlayerCopy>();
const holds = new Map<string, HoldCopy>();

onDrop("balance", (userId) => (userId === null ? players.clear() : players.delete(userId)));
onDrop("hold", (vendorKey) => (vendorKey === null ? holds.clear() : holds.delete(vendorKey)));
onDrop("extras", (userId) => {
  if (userId === null) for (const p of players.values()) p.games.clear();
  else players.get(userId)?.games.clear();
});

/** What a fast spin plays from, if this player's next spin of `gameId` can be one. */
export function fastSpinCopies(userId: string, gameId: string): { player: PlayerCopy; game: GameCopy; hold: HoldCopy } | null {
  if (!FAST_SPINS_ON || failedFor(userId)) return null;
  const player = players.get(userId);
  const game = player?.games.get(gameId);
  if (!player || !game || Date.now() - game.at > GAME_KEEP_MS) return null;
  const hold = holds.get(game.vendorKey);
  if (!hold) return null;
  return { player, game, hold };
}

/** Keeps an answer for a repeat of the same spin. */
export function keepAnswer(player: PlayerCopy, id: string, answer: unknown): void {
  player.answers.set(id, answer);
  if (player.answers.size > ANSWERS_KEPT) player.answers.delete(player.answers.keys().next().value as string);
}

/** Stops fast spins for this player (until a spin played the normal way brings them back). */
export function forgetPlayer(userId: string): void {
  players.delete(userId);
}

export function forgetHold(vendorKey: string): void {
  holds.delete(vendorKey);
}

/** A stamp to take BEFORE the balance a spin paid is known (see keepPlayer). */
export const balanceStamp = (userId: string): string | null => watchStamp("balance", userId);
export const extrasStamp = (userId: string): string | null => watchStamp("extras", userId);

/**
 * After a spin played the normal way: keeps the player's balance (as that spin left it) and how this game
 * plays for them, and reads their Vendor's hold if it isn't kept — each only if nothing else wrote it
 * since its stamp was taken.
 */
export async function keepPlayer(
  userId: string,
  gameId: string,
  balance: { value: number; stamp: string | null },
  game: { vendorId: Types.ObjectId | null; vendorKey: string; rtpPercent: number; stamp: string | null }
): Promise<void> {
  if (!FAST_SPINS_ON) return;
  if (!stampStillGood("balance", userId, balance.stamp)) return;
  let player = players.get(userId);
  if (!player || player.balance !== balance.value) {
    player = { balance: balance.value, games: player?.games ?? new Map(), answers: player?.answers ?? new Map() };
    players.set(userId, player);
  }
  if (!stampStillGood("extras", userId, game.stamp)) return;
  player.games.set(gameId, { vendorId: game.vendorId, vendorKey: game.vendorKey, rtpPercent: game.rtpPercent, at: Date.now() });
  if (holds.has(game.vendorKey)) return;
  const stamp = watchStamp("hold", game.vendorKey);
  if (stamp === null) return;
  const copy = await readHoldCopy(game.vendorKey);
  if (copy && stampStillGood("hold", game.vendorKey, stamp) && !holds.has(game.vendorKey)) holds.set(game.vendorKey, copy);
}

// --- Saving, and the journal -------------------------------------------------------------------------

/** One fast spin as the journal keeps it: everything needed to save it. */
export interface FastSpinEntry {
  round: IGameRound;
  vendorKey: string;
  /** What the hold set aside: the win + a bonus's biggest offer. */
  aside: number;
  rtpPercent: number;
  /** The Game Hold cycle has to move on after it. */
  syncCycle: boolean;
}

const JOURNAL = process.env.FAST_SPINS_JOURNAL || path.join(process.cwd(), "data", "fast-spins.journal");
/** The journal starts over (when nothing in it is waiting) past this size. */
const JOURNAL_MAX_BYTES = 5 * 1024 * 1024;
const RETRY_MS = 15_000;

let unsaved = 0;
/** Spins whose saving failed (database down…): tried again every RETRY_MS. */
const failed = new Map<string, { entry: FastSpinEntry; userId: string }>();
let saver: ((entry: FastSpinEntry) => Promise<void>) | null = null;

function failedFor(userId: string): boolean {
  for (const f of failed.values()) if (f.userId === userId) return true;
  return false;
}

function journalLine(line: Record<string, unknown>): void {
  fs.appendFileSync(JOURNAL, JSON.stringify(line) + "\n");
}

/**
 * Writes the spin to the journal (before its answer goes out), then `save` saves it to the database.
 * Writes to the player's balance or the Vendor's hold from elsewhere wait for that saving.
 */
export function saveFastSpin(entry: FastSpinEntry): Promise<void> {
  const userId = String(entry.round.userId);
  journalLine({ t: "spin", entry });
  unsaved++;
  const saving = runSave(entry).catch((err) => {
    console.error(`[fast spins] couldn't save ${entry.round._id} yet (tried again shortly)`, err);
    failed.set(entry.round._id, { entry, userId });
    forgetPlayer(userId);
    forgetHold(entry.vendorKey);
  });
  trackSaving("balance", userId, saving);
  trackSaving("hold", entry.vendorKey, saving);
  return saving;
}

async function runSave(entry: FastSpinEntry): Promise<void> {
  if (!saver) throw new Error("fast spins: no saver");
  await saver(entry);
  failed.delete(entry.round._id);
  journalLine({ t: "done", id: entry.round._id });
  unsaved = Math.max(0, unsaved - 1);
  if (unsaved === 0 && failed.size === 0) {
    try {
      if (fs.statSync(JOURNAL).size > JOURNAL_MAX_BYTES) fs.writeFileSync(JOURNAL, "");
    } catch {
      /* nothing to trim */
    }
  }
}

/** Tries this player's failed savings again now. False: some still can't be saved. */
export async function saveFailedFor(userId: string): Promise<boolean> {
  for (const [id, f] of [...failed]) {
    if (f.userId !== userId) continue;
    try {
      await runSave(f.entry);
    } catch (err) {
      console.error(`[fast spins] still can't save ${id}`, err);
      return false;
    }
  }
  return true;
}

/** A journal entry back from JSON: its ids and dates as the models want them. */
function revive(entry: FastSpinEntry): FastSpinEntry {
  const r = entry.round as any;
  const id = (v: unknown) => (v ? new Types.ObjectId(String(v)) : v);
  return {
    ...entry,
    round: {
      ...r,
      userId: id(r.userId),
      vendorId: r.vendorId ? id(r.vendorId) : null,
      historyId: id(r.historyId),
      bonusHistoryId: id(r.bonusHistoryId),
      rows: (r.rows ?? []).map((row: any) => ({ ...row, historyId: id(row.historyId) })),
      createdAt: new Date(r.createdAt),
      updatedAt: new Date(r.updatedAt),
    },
  };
}

/**
 * At startup, before the server takes requests or sweeps rounds: saves the journal's spins that weren't
 * saved (the server stopped right after answering them). `save` is how a fast spin is saved
 * (services/gameRounds.ts); it's safe to repeat.
 */
export async function startFastSpins(save: (entry: FastSpinEntry) => Promise<void>): Promise<void> {
  saver = save;
  fs.mkdirSync(path.dirname(JOURNAL), { recursive: true });
  let text = "";
  try {
    text = fs.readFileSync(JOURNAL, "utf8");
  } catch {
    /* no journal yet */
  }
  const waiting = new Map<string, FastSpinEntry>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec.t === "spin") waiting.set(rec.entry.round._id, revive(rec.entry));
      else if (rec.t === "done") waiting.delete(rec.id);
    } catch {
      console.error("[fast spins] skipped a broken journal line (the server stopped while writing it)");
    }
  }
  const left: FastSpinEntry[] = [];
  for (const entry of waiting.values()) {
    try {
      await save(entry);
    } catch (err) {
      console.error(`[fast spins] couldn't save ${entry.round._id} from the journal (tried again shortly)`, err);
      left.push(entry);
    }
  }
  if (waiting.size > 0) console.log(`[fast spins] saved ${waiting.size - left.length} of ${waiting.size} spins left in the journal`);
  // the journal starts over with only what's still waiting
  fs.writeFileSync(JOURNAL, left.map((entry) => JSON.stringify({ t: "spin", entry }) + "\n").join(""));
  unsaved = left.length;
  for (const entry of left) failed.set(entry.round._id, { entry, userId: String(entry.round.userId) });

  setInterval(async () => {
    for (const [id, f] of [...failed]) {
      try {
        await runSave(f.entry);
        console.log(`[fast spins] saved ${id} on a retry`);
      } catch {
        /* still down: next time */
      }
    }
  }, RETRY_MS).unref();
  console.log(`[fast spins] ${FAST_SPINS_ON ? "on" : "off"} (journal: ${JOURNAL})`);
}

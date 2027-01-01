import { Types } from "mongoose";
import { GameRound, type IGameRound, type RoundOffer } from "../models/GameRound";
import { SpinHistory } from "../models/SpinHistory";
import { User } from "../models/User";
import { PlayerCarry } from "../models/PlayerCarry";
import { ClientRtpConfig } from "../models/ClientRtpConfig";
import { VendorRtpConfig } from "../models/VendorRtpConfig";
import { emitSpinEvent } from "../realtime/eventBus";
import { betLevelOf, StakeError, type BuiltSpin, type PlayEngine, type Stake } from "../games/shared/playEngine";
import { drawSpin, notePlayed, type DrawContext } from "../games/shared/holdDraw";
import {
  cycleWouldMove,
  holdKeyOf,
  holdRtpPercent,
  payBoostBonus,
  playSnapshot,
  returnToHold,
  settleSpinWithHold,
  snapshotFromCopy,
  takeFromCopy,
  takeFromHold,
  takeFromHoldOnce,
  type PlaySnapshot,
} from "./houseHold";
import { asFastSpinWrite } from "./fastSpinWatch";
import {
  balanceStamp,
  extrasStamp,
  fastSpinCopies,
  forgetHold,
  FAST_SPINS_ON,
  forgetPlayer,
  keepAnswer,
  refreshGameCopy,
  keepPlayer,
  saveFailedFor,
  saveFastSpin,
  startFastSpins,
  type FastSpinEntry,
} from "./fastSpins";
import { playerVendorId } from "./vendorAccess";
import { recoveryLeft } from "./playerRecovery";
import { activeBoost } from "./rewardBoost";
import { NON_SLOT_GAMES } from "./jackpot";
import { rtpConfigIdOf } from "./kenoRtp";
import { claimReward, creditRewardSpin, hasOpenReward } from "./playerRewards";
import { InsufficientBalanceError } from "./spinBalance";

/**
 * Spins whose result the SERVER decides. The order is what keeps the screen and the balance the same:
 *
 *   1. draw a result the Vendor's hold can pay,
 *   2. set that money aside in the hold (in one step — if another player just took it, draw again),
 *   3. save the round,
 *   4. move the balance (−bet +win),
 *   5. only now answer the browser, which shows exactly that,
 *   6. then write the spin history and close the round (playSpin: the player doesn't wait for these).
 *
 * So a win is never cut after it was shown. A bonus sets aside its biggest offer when it starts; taking
 * an offer pays exactly that offer and the rest goes back to the hold. A free-spins round is decided whole
 * with the spin that starts it and paid with it; the browser only plays it back.
 *
 * Every step can safely be repeated: the browser asks again with the same id after a lost answer and
 * gets the same round, and rounds cut short (server restart) are finished by the sweeper.
 *
 * Fast spins (services/fastSpins.ts): after a player's first spin, their next ones do steps 1–4 on copies
 * kept in memory, write the spin to a journal on disk, answer, and then save every step to the database.
 */

/** How often a draw is tried again when the hold changed under it, before a sure loss is played. */
const MAX_TAKES = 12;
/** Finished rounds are kept this long to answer repeats. */
const KEEP_MS = 60 * 60_000;
/** A bonus nobody touched for this long is paid as it stands (the offer on screen). */
const BONUS_IDLE_MS = 30 * 60_000;
const SWEEP_MS = 60_000;
const CONFIG_CACHE_MS = 10_000;

export class PlayError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
    this.name = "PlayError";
  }
}

const cents = (n: number) => Math.round(n * 100) / 100;

// --- One thing at a time per player ---------------------------------------------------------------

const queues = new Map<string, Promise<unknown>>();
/** How many of the player's requests have started their turn (startSpinReads: did another one run in
 * between?). */
const turns = new Map<string, number>();
/** Runs `fn` after the player's earlier requests: double clicks and retries can't overlap. */
function oneAtATime<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const start = () => {
    turns.set(userId, (turns.get(userId) ?? 0) + 1);
    return fn();
  };
  const run = (queues.get(userId) ?? Promise.resolve()).then(start, start);
  const tail: Promise<unknown> = run
    .catch(() => {})
    .then(() => {
      if (queues.get(userId) === tail) queues.delete(userId);
    });
  queues.set(userId, tail);
  return run;
}

// --- The odds the player's Vendor plays -----------------------------------------------------------

/** What each Vendor plays (re-read every CONFIG_CACHE_MS). */
const configs = new Map<string, { config: unknown; at: number }>();
/** The odds as played, by game and saved settings: shared by every Vendor with the same settings, as
 * fitting them can take seconds (Shamrock Spin) and blocks the server meanwhile. */
const fitted = new Map<string, unknown>();
const MAX_FITTED = 2000;
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function fittedConfig(engine: PlayEngine, saved: unknown): unknown {
  const key = `${engine.gameId}|${JSON.stringify(saved)}`;
  if (fitted.has(key)) return fitted.get(key);
  // full: only the oldest goes, so the odds in play stay ready
  if (fitted.size >= MAX_FITTED) fitted.delete(fitted.keys().next().value as string);
  const config = engine.config(saved);
  fitted.set(key, config);
  return config;
}

/** The table a settings document plays (the admin can switch a game to its table 2). */
const tableOf = (doc: { useAlt?: boolean; altConfig?: unknown; config?: unknown } | null): unknown =>
  (doc?.useAlt && doc.altConfig ? doc.altConfig : doc?.config) ?? null;

async function readConfig(engine: PlayEngine, vendorId: Types.ObjectId | null, key: string): Promise<unknown> {
  const gameId = rtpConfigIdOf(engine.gameId); // the Kenos share one document
  const own = vendorId ? await VendorRtpConfig.findOne({ vendorId, gameId }).lean() : null;
  const doc = own ?? (await ClientRtpConfig.findOne({ gameId }).lean());
  const config = fittedConfig(engine, tableOf(doc));
  configs.set(key, { config, at: Date.now() });
  return config;
}

const refreshing = new Set<string>();

async function configFor(engine: PlayEngine, vendorId: Types.ObjectId | null): Promise<unknown> {
  const key = `${vendorId ?? "none"}|${engine.gameId}`;
  const hit = configs.get(key);
  if (hit && Date.now() - hit.at < CONFIG_CACHE_MS) return hit.config;
  return readConfig(engine, vendorId, key);
}

/** The odds as kept (a fast spin doesn't wait for the database): undefined when none are kept. One
 * kept longer than CONFIG_CACHE_MS is still played while it's read again (a change the admin saves
 * drops it at once: rtpConfigChanged). */
function keptConfig(engine: PlayEngine, vendorId: Types.ObjectId | null): unknown {
  const key = `${vendorId ?? "none"}|${engine.gameId}`;
  const hit = configs.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at >= CONFIG_CACHE_MS && !refreshing.has(key)) {
    refreshing.add(key);
    readConfig(engine, vendorId, key)
      .catch((err) => console.error(`[game rounds] couldn't read ${engine.gameId}'s odds again`, err))
      .finally(() => refreshing.delete(key));
  }
  return hit.config;
}

/** Fits a game's saved tables (admin's and every Vendor's own) ahead of the spins. */
async function warmGame(engine: PlayEngine, vendors: boolean): Promise<void> {
  const gameId = rtpConfigIdOf(engine.gameId);
  const docs = vendors ? await VendorRtpConfig.find({ gameId }).lean() : [await ClientRtpConfig.findOne({ gameId }).lean()];
  for (const doc of docs) {
    try {
      fittedConfig(engine, tableOf(doc));
    } catch (err) {
      console.error(`[game rounds] couldn't prepare ${engine.gameId}'s odds`, err);
    }
    await nextTurn(); // lets requests through between tables
  }
}

let engineList: PlayEngine[] = [];

/** Fits the odds the players play before they spin: the admin's (else the defaults) before the server
 * opens; then the Vendors' own, with the server already open. Fitting can take seconds (Shamrock Spin),
 * which a player's first spin would otherwise wait for. */
export async function warmConfigs(engines: PlayEngine[]): Promise<void> {
  engineList = engines;
  for (const engine of engines) await warmGame(engine, false).catch((err) => console.error(`[game rounds] couldn't prepare ${engine.gameId}'s odds`, err));
  setImmediate(async () => {
    for (const engine of engines) await warmGame(engine, true).catch((err) => console.error(`[game rounds] couldn't prepare ${engine.gameId}'s Vendor odds`, err));
  });
}

/** The admin or a Vendor just saved a game's odds (or switched its table): fits them now, not on a
 * player's next spin, and lets the spins pick them up at once. `gameId` as the settings store it. */
export function rtpConfigChanged(gameId: string, vendorId: Types.ObjectId | null): void {
  for (const key of configs.keys()) if (key.endsWith(`|${gameId}`) || rtpConfigIdOf(key.split("|")[1]) === gameId) configs.delete(key);
  setImmediate(async () => {
    try {
      for (const engine of engineList.filter((e) => rtpConfigIdOf(e.gameId) === gameId)) {
        const own = vendorId ? await VendorRtpConfig.findOne({ vendorId, gameId }).lean() : null;
        fittedConfig(engine, tableOf(own ?? (await ClientRtpConfig.findOne({ gameId }).lean())));
        await nextTurn();
      }
    } catch (err) {
      console.error(`[game rounds] couldn't prepare ${gameId}'s new odds`, err);
    }
  });
}

// --- Money ----------------------------------------------------------------------------------------

interface Paid {
  balance: number;
  username: string;
}

/** Moves the balance for one payment, once: a payment id already in `recentRounds` changes nothing.
 * Throws InsufficientBalanceError when the bet isn't covered. */
async function moveBalance(userId: Types.ObjectId, paymentId: string, bet: number, win: number): Promise<Paid> {
  const delta = cents(win - bet);
  const updated = await User.findOneAndUpdate(
    { _id: userId, recentRounds: { $ne: paymentId }, ...(bet > 0 ? { balance: { $gte: bet - 1e-6 } } : {}) },
    [
      {
        $set: {
          balance: { $round: [{ $add: ["$balance", delta] }, 2] },
          recentRounds: { $slice: [{ $concatArrays: [{ $ifNull: ["$recentRounds", []] }, [{ $literal: paymentId }]] }, -20] },
        },
      },
    ],
    { new: true, projection: { balance: 1, username: 1 } }
  ).lean();
  if (updated) return { balance: updated.balance, username: updated.username };
  const user = await User.findById(userId).select("balance username +recentRounds").lean();
  if (!user) throw new PlayError(404, "User not found");
  if (user.recentRounds?.includes(paymentId)) return { balance: user.balance, username: user.username };
  throw new InsufficientBalanceError(user.balance);
}

/** One row in the spin history and the Live Feed (a repeat writes nothing: the row's id is fixed). */
async function record(
  round: IGameRound,
  row: Paid & { id: Types.ObjectId; bet: number; win: number; rewardId?: Types.ObjectId; reelSymbols?: string[][]; at?: Date }
): Promise<void> {
  let createdAt: Date;
  try {
    const doc = await SpinHistory.create({
      _id: row.id,
      userId: round.userId,
      gameId: round.gameId,
      betAmount: row.bet,
      winAmount: row.win,
      rewardId: row.rewardId ?? null,
      reelSymbols: row.reelSymbols ?? round.reelSymbols,
      balanceAfter: row.balance,
      ...(row.at ? { createdAt: row.at } : {}),
      tier: null,
      forced: false,
      forcedOutcomeId: null,
    });
    createdAt = doc.createdAt;
  } catch (err: any) {
    if (err?.code === 11000) return; // already recorded
    throw err;
  }
  emitSpinEvent({
    userId: String(round.userId),
    username: row.username,
    gameId: round.gameId,
    bet: row.bet,
    winAmount: row.win,
    tier: null,
    forced: false,
    balanceAfter: row.balance,
    createdAt: createdAt.toISOString(),
    rewardId: row.rewardId ? String(row.rewardId) : null,
  });
}

/** How many of a round's free spins are written at once. */
const ROWS_AT_ONCE = 20;

/** The paid spin and, after it, each free spin of its round — every row with the balance as the player
 * sees it at that moment (the last one is what was really paid). */
async function recordSpins(round: IGameRound, paid: Paid): Promise<void> {
  const rows = round.rows ?? [];
  let balance = cents(paid.balance - rows.reduce((sum, r) => sum + r.win, 0));
  const paidWin = cents(round.win - rows.reduce((sum, r) => sum + r.win, 0));
  const start = Date.now();
  await record(round, { id: round.historyId, bet: round.bet, win: paidWin, username: paid.username, balance, at: new Date(start) });
  const writes = rows.map((r, i) => {
    balance = cents(balance + r.win);
    const row = { id: r.historyId, bet: 0, win: r.win, username: paid.username, balance, reelSymbols: r.reelSymbols, at: new Date(start + i + 1) };
    return () => record(round, row);
  });
  for (let i = 0; i < writes.length; i += ROWS_AT_ONCE) await Promise.all(writes.slice(i, i + ROWS_AT_ONCE).map((w) => w()));
}

// --- What a round leaves for the player's next one (PlayEngine.carry) ---------------------------------

/** As saved, for fast spins (which don't read the database). Not in here: not known, so the next spin goes
 * the normal way. */
const carried = new Map<string, unknown>();
const MAX_CARRIED = 20_000;
const carryKey = (userId: string, gameId: string) => `${userId}:${gameId}`;

function rememberCarried(key: string, data: unknown): void {
  if (carried.size >= MAX_CARRIED && !carried.has(key)) carried.clear();
  carried.set(key, data);
}

async function readCarried(engine: PlayEngine, userId: string): Promise<unknown> {
  if (!engine.carry) return null;
  const key = carryKey(userId, engine.gameId);
  const data = (await PlayerCarry.findById(key).lean())?.data ?? null;
  rememberCarried(key, data);
  return data;
}

/** Saves what a paid round leaves. Safe to repeat; a round finished late never replaces a newer one's. */
async function saveCarried(round: IGameRound): Promise<void> {
  if (round.carry === undefined) return;
  const key = carryKey(String(round.userId), round.gameId);
  carried.delete(key); // if saving fails, the old one must not be played again from memory
  try {
    await PlayerCarry.updateOne({ _id: key, at: { $lte: round.createdAt } }, { $set: { data: round.carry, at: round.createdAt } }, { upsert: true });
  } catch (err: any) {
    if (err?.code === 11000) return; // a newer round's is saved
    throw err;
  }
  rememberCarried(key, round.carry);
}

/** What's waiting for the player's next round, for the game to show as it opens. */
export function carriedFor(engine: PlayEngine, userId: string): Promise<unknown> {
  return oneAtATime(userId, async () => {
    await finishOpen(userId, engine.gameId);
    return readCarried(engine, userId);
  });
}

// --- Finishing a round (also used by the sweeper) ---------------------------------------------------

/** Moves the balance for a decided round (−bet +win). The balance was spent elsewhere at the same
 * moment: the spin never happened — its money goes back to the hold, the round is removed, and this
 * throws InsufficientBalanceError. */
async function payRound(round: IGameRound, ownWrite = false): Promise<Paid> {
  try {
    const move = () => moveBalance(round.userId, round._id, round.bet, round.win);
    // ownWrite: playSpin keeps this balance for fast spins (its stamp, taken before, checks nothing else wrote)
    return await (ownWrite ? asFastSpinWrite(move) : move());
  } catch (err) {
    if (err instanceof InsufficientBalanceError) {
      if (round.funding === "hold") {
        const rtp = await holdRtpPercent(round.vendorId, round.gameId);
        await returnToHold(round.vendorId, cents(round.win + round.reserved), round.bet, rtp);
      }
      await GameRound.deleteOne({ _id: round._id });
    }
    throw err;
  }
}

async function finishSpin(round: IGameRound): Promise<IGameRound> {
  return closeRound(round, await payRound(round));
}

/** A paid round's records: its spin history rows, then the round itself marked done (or bonus). Safe to
 * repeat: every row has a fixed id, and the round only moves on from "decided". */
async function closeRound(round: IGameRound, paid: Paid): Promise<IGameRound> {
  await saveCarried(round);
  await recordSpins(round, paid);
  const open = !!round.bonus;
  const set = {
    status: open ? ("bonus" as const) : ("done" as const),
    open,
    balanceAfter: paid.balance,
    expireAt: open ? null : new Date(Date.now() + KEEP_MS),
  };
  await GameRound.updateOne({ _id: round._id, status: "decided" }, { $set: set });
  return { ...round, ...set };
}

/** Pays the offer taken, exactly, and puts the rest of what was set aside back. */
async function finishBonus(round: IGameRound): Promise<IGameRound> {
  const win = round.bonusWin!;
  // marked first: if the server stops in between, the hold is off by this round — never the player
  const mine = round.holdSettled ? null : await GameRound.updateOne({ _id: round._id, holdSettled: false }, { $set: { holdSettled: true } });
  if (mine?.modifiedCount === 1) {
    if (round.funding === "boost") await payBoostBonus(String(round.userId), round.vendorId, round.gameId, win);
    else await returnToHold(round.vendorId, cents(round.reserved - win));
  }
  const paid = await moveBalance(round.userId, `${round._id}:bonus`, 0, win);
  await record(round, { id: round.bonusHistoryId, bet: 0, win, ...paid });
  const set = { status: "done" as const, open: false, bonusBalanceAfter: paid.balance, expireAt: new Date(Date.now() + KEEP_MS) };
  await GameRound.updateOne({ _id: round._id }, { $set: set });
  return { ...round, ...set };
}

/** Takes the offer on screen, or the feature picked (already taken: just returns the round). */
async function takeOffer(round: IGameRound, choice?: number): Promise<IGameRound> {
  if (round.status === "done") return round;
  let current = round;
  if (round.status === "bonus") {
    const { index, offers } = round.bonus!;
    const taken = round.bonus!.choice && choice !== undefined ? choice : index;
    const updated = await GameRound.findOneAndUpdate(
      { _id: round._id, status: "bonus", "bonus.index": index },
      { $set: { status: "paying", bonusWin: offers[taken].amount, "bonus.index": taken } },
      { new: true }
    ).lean<IGameRound>();
    current = updated ?? (await GameRound.findById(round._id).lean<IGameRound>())!;
    if (current.status !== "paying") return takeOffer(current, choice); // changed by another server process
  }
  return finishBonus(current);
}

/** Finishes whatever this player left open in the game. Returns the bonus money paid. */
async function finishOpen(userId: string, gameId: string): Promise<number> {
  const open = await GameRound.find({ userId, gameId, open: true }).lean<IGameRound[]>();
  let paid = 0;
  for (const r of open) {
    const round = r.status === "decided" ? await finishSpin(r) : r;
    if (round.status === "bonus" || round.status === "paying") paid = cents(paid + ((await takeOffer(round)).bonusWin ?? 0));
  }
  return paid;
}

// --- Playing ----------------------------------------------------------------------------------------

function offerView(offers: RoundOffer[], index: number) {
  return {
    currentOffer: offers[index].amount,
    currentOfferX: offers[index].x,
    offerNumber: index + 1,
    offerCount: offers.length,
    isLastOffer: index === offers.length - 1,
  };
}

/** The browser's answer for a spin — the same however often it's asked. */
function spinAnswer(round: IGameRound, rewardPaid = 0) {
  return {
    ...round.view,
    winAmount: round.win,
    balance: cents((round.balanceAfter ?? 0) + rewardPaid),
    rewardPaid,
    ...(round.bonus ? { bonusId: round._id.slice(round._id.indexOf(":") + 1) } : {}),
    ...(round.bonus && !round.bonus.choice ? offerView(round.bonus.offers, 0) : {}),
  };
}

const roundId = (userId: string, spinId: unknown): string => {
  if (typeof spinId !== "string" || !/^[\w-]{8,64}$/.test(spinId)) throw new PlayError(400, "Invalid spin id");
  return `${userId}:${spinId}`;
};

/** Everything a spin starts from (a repeat or an open bonus doesn't use the rest). */
function spinReads(engine: PlayEngine, userId: string, id: string) {
  return Promise.all([
    GameRound.findById(id).lean<IGameRound>(),
    GameRound.exists({ userId, gameId: engine.gameId, open: true }),
    playSnapshot(userId, engine.gameId),
    User.findById(userId).select("balance").lean(),
  ]);
}

/** A spin's reads, started while the login was still being checked (see startSpinReads). */
export interface EarlySpinReads {
  userId: string;
  spinId: unknown;
  /** The player's turns started when the reads began: only if none ran since are they still true. */
  turn: number;
  reads: ReturnType<typeof spinReads>;
}

/**
 * Starts a spin's reads at the same time as the login check (they're only reads: a refused login just
 * drops them), so the player waits for one trip to the database instead of two. Only when the player has
 * nothing else going on: reads taken while an earlier request is still changing things wouldn't be true.
 * `userId` comes from the login token (requireAuth checks it, and playSpin uses these reads only for the
 * same player).
 */
export function startSpinReads(engine: PlayEngine, userId: string, spinId: unknown): EarlySpinReads | null {
  if (queues.has(userId) || fastSpinCopies(userId, engine.gameId)) return null;
  let id: string;
  try {
    id = roundId(userId, spinId);
  } catch {
    return null;
  }
  const reads = spinReads(engine, userId, id);
  reads.catch(() => {}); // dropped (refused login): its failure doesn't matter
  return { userId, spinId, turn: turns.get(userId) ?? 0, reads };
}

/** A spin answered slower than this logs how long each step took (LOG_SPIN_TIMING=1: every spin). */
const SLOW_SPIN_MS = 300;

/** Times a spin's steps, for the server log (a slow spin: which step took the time). */
function spinTimer(gameId: string) {
  const start = Date.now();
  let last = start;
  const steps: string[] = [];
  let answeredAt = 0;
  return {
    step(name: string) {
      const now = Date.now();
      steps.push(`${name} ${now - last}ms`);
      last = now;
    },
    answered() {
      answeredAt = Date.now() - start;
    },
    log() {
      if (answeredAt < SLOW_SPIN_MS && process.env.LOG_SPIN_TIMING !== "1") return;
      console.log(`[spin timing] ${gameId}: answered in ${answeredAt}ms, all saved in ${Date.now() - start}ms (${steps.join(", ")})`);
    },
  };
}

/**
 * Plays one spin. `spinId` is the browser's own id for it: the same id always gets the same spin.
 *
 * The answer goes out as soon as the money is safe — the result drawn, its money set aside in the hold,
 * the round saved, the balance moved — so the player isn't kept waiting for the records. Its spin history
 * rows and the round's closing are written right after, still in this player's turn (their next request
 * waits for them). If that's cut short, the round stays "decided" and the sweeper writes them (both steps
 * are safe to repeat), so every record is still kept.
 */
export function playSpin(engine: PlayEngine, userId: string, body: Record<string, unknown>, early: EarlySpinReads | null = null) {
  const id = roundId(userId, body.spinId);
  return new Promise<ReturnType<typeof spinAnswer>>((answer, fail) => {
    oneAtATime(userId, async () => {
      const timer = spinTimer(engine.gameId);
      // from memory, if this player's spins can be fast ones (services/fastSpins.ts)
      const fast = fastSpin(engine, userId, id, body);
      if (fast) {
        answer(fast.answer);
        timer.answered();
        timer.step("fast: answered from memory");
        await fast.saving;
        timer.step("saved");
        timer.log();
        return;
      }
      // the normal way: nothing kept for this player is used (keepPlayer below keeps it anew)
      forgetPlayer(userId);
      if (!(await saveFailedFor(userId))) throw new PlayError(503, "The game is busy. Please spin again.");
      // read during the login check, if nothing else of this player's ran since; else read now
      const fresh = early && early.userId === userId && early.spinId === body.spinId && turns.get(userId) === early.turn + 1;
      const [known, open, snap, user] = await (fresh ? early.reads : spinReads(engine, userId, id));
      timer.step(fresh ? "reads (with the login)" : "reads");
      if (known) {
        if (known.status === "void" || known.gameId !== engine.gameId) throw new PlayError(409, "This spin was cancelled. Please spin again.");
        answer(spinAnswer(known.status === "decided" ? await finishSpin(known) : known));
        return;
      }
      if (!user) throw new PlayError(404, "User not found");
      // a bonus left open (page closed): it's paid before anything new is played (the hold and the
      // balance then changed, so they're read again)
      if (open) {
        await finishOpen(userId, engine.gameId);
        timer.step("open bonus paid");
      }

      // the hold's cycle update waits for after the answer
      const later: Array<() => Promise<void>> = [];
      const round = await decide(engine, userId, id, body, open ? null : { snap, balance: user.balance }, later);
      timer.step("drawn, hold set aside, round saved");
      // taken before the balance moves: if anything else writes it meanwhile, it's not kept (keepPlayer)
      const paidStamp = balanceStamp(userId);
      const paid = await payRound(round, true);
      timer.step("balance moved");
      const rewardPaid = await payOldReward(round);
      const answered = spinAnswer({ ...round, balanceAfter: paid.balance }, rewardPaid);
      answer(answered);
      timer.answered();

      for (const task of later) {
        try {
          await task();
        } catch (err) {
          console.error("[game rounds] couldn't update the hold's cycle (the next spin does)", err);
        }
      }
      timer.step("hold cycle updated");
      try {
        await closeRound(round, paid);
        timer.step("history saved, round closed");
      } catch (err) {
        console.error(`[game rounds] couldn't close ${round._id} yet (the sweeper finishes it)`, err);
      }
      // the next spins can be fast ones (not after a bonus: it's still open)
      if (!round.bonus) {
        try {
          await keepForFastSpins(engine, userId, { value: cents(paid.balance + rewardPaid), stamp: paidStamp }, { id, answer: answered });
          timer.step("kept for fast spins");
        } catch (err) {
          console.error("[game rounds] couldn't keep this player for fast spins", err);
        }
      }
      timer.log();
    }).catch(fail); // after the answer went out this changes nothing
  });
}

// --- Fast spins (services/fastSpins.ts) ----------------------------------------------------------------

/** After a spin played the normal way: keeps what this player's next spins of the game start from. */
async function keepForFastSpins(
  engine: PlayEngine,
  userId: string,
  balance: { value: number; stamp: string | null },
  spin?: { id: string; answer: unknown }
): Promise<void> {
  if (!noOldReward.has(userId)) return;
  const stamp = extrasStamp(userId);
  const vendorId = await playerVendorId(userId);
  const [rtpPercent, left, boost] = await Promise.all([
    holdRtpPercent(vendorId, engine.gameId),
    recoveryLeft(userId),
    NON_SLOT_GAMES.has(engine.gameId) ? Promise.resolve(null) : activeBoost(userId),
  ]);
  // a recovery or a boost steers each spin from the database: those players' spins stay the normal way
  if (left > 0 || (boost && boost.left > 0)) return;
  await keepPlayer(userId, engine.gameId, balance, { vendorId, vendorKey: holdKeyOf(vendorId), rtpPercent, stamp }, spin);
}

const refreshingGames = new Set<string>();

/** Reads a kept game's settings again (the player's Vendor, the game's RTP, no boost or recovery), in the
 * background: the spin that asked doesn't wait. */
function refreshFastGame(engine: PlayEngine, userId: string): void {
  const key = `${userId}|${engine.gameId}`;
  if (refreshingGames.has(key)) return;
  refreshingGames.add(key);
  (async () => {
    const stamp = extrasStamp(userId);
    const vendorId = await playerVendorId(userId);
    const [rtpPercent, left, boost] = await Promise.all([
      holdRtpPercent(vendorId, engine.gameId),
      recoveryLeft(userId),
      NON_SLOT_GAMES.has(engine.gameId) ? Promise.resolve(null) : activeBoost(userId),
    ]);
    const steered = left > 0 || (boost && boost.left > 0);
    refreshGameCopy(userId, engine.gameId, steered ? null : { vendorId, vendorKey: holdKeyOf(vendorId), rtpPercent }, stamp);
  })()
    .catch((err) => console.error("[game rounds] couldn't read a kept game's settings again", err))
    .finally(() => refreshingGames.delete(key));
}

/**
 * A spin decided from memory, the same way decide() does it (same draw, same hold checks, same round),
 * then answered at once and saved right after. null: this spin goes the normal way.
 */
function fastSpin(engine: PlayEngine, userId: string, id: string, body: Record<string, unknown>) {
  const copies = fastSpinCopies(userId, engine.gameId);
  if (!copies) return null;
  const { player, game, hold } = copies;
  // kept a while (the player paused): still played, and read again in the background for the next spins
  if (copies.stale) refreshFastGame(engine, userId);
  const repeat = player.answers.get(id);
  if (repeat) return { answer: repeat as ReturnType<typeof spinAnswer>, saving: Promise.resolve() };
  if (!noOldReward.has(userId)) return null;
  const config = keptConfig(engine, game.vendorId);
  if (config === undefined) return null;
  const key = carryKey(userId, engine.gameId);
  if (engine.carry && !carried.has(key)) return null;
  const stake = stakeFor(engine, config, userId, body, carried.get(key));
  // not enough balance: the normal way says so, with the balance as saved
  if (stake.once || player.balance < stake.cost - 1e-6) return null;
  const snap = snapshotFromCopy(hold, game.vendorId, game.rtpPercent);
  if (!snap) return null;

  const { bet, cost, options } = stake;
  const ctx: DrawContext = { info: snap.info, bet: cost, gameId: engine.gameId, vendorKey: snap.vendorKey, userId };
  const loss = () => engine.loss(config, bet, options);
  for (let attempt = 0; attempt <= MAX_TAKES; attempt++) {
    const outcome =
      attempt < MAX_TAKES
        ? drawSpin(ctx, () => engine.draw(config, bet, options), (o) => engine.maxWin(o), loss, {
            isBonus: engine.isBonus && ((o) => engine.isBonus!(o)),
            releaseBonus: engine.releaseBonus?.(config, bet),
            moreBonus: engine.moreBonus?.(options) ?? null,
            drawBonus: engine.drawBonus && ((cap: number) => engine.drawBonus!(config, bet, options, cap)),
          })
        : loss();
    const built = engine.build(outcome, bet, config, options);
    const offers: RoundOffer[] | undefined = built.choices ?? built.offers;
    const reserved = offers ? Math.max(...offers.map((o) => o.amount)) : 0;
    const aside = cents(built.win + reserved);
    if (!takeFromCopy(hold, snap, cost, aside, stake.sure)) continue;
    notePlayed(ctx, engine.maxWin(outcome));

    const round = newRound(engine, userId, id, snap, stake, built, offers, reserved, engine.carry?.(outcome));
    player.balance = cents(player.balance - cost + built.win);
    const answer = spinAnswer({ ...round, balanceAfter: player.balance });
    keepAnswer(player, id, answer);
    // a bonus stays open: the next spin goes the normal way (it pays a bonus left open first)
    if (round.bonus) forgetPlayer(userId);
    const entry: FastSpinEntry = { round, vendorKey: game.vendorKey, aside, rtpPercent: game.rtpPercent, syncCycle: cycleWouldMove(hold) };
    if (entry.syncCycle) forgetHold(game.vendorKey); // the cycle moves on first (a write): then it's read again
    return { answer, saving: saveFastSpin(entry) };
  }
  return null; // not reached: a loss always fits
}

/**
 * Saves a fast spin to the database: the round, its money taken from the hold, the balance moved, then its
 * records. Every step is safe to repeat (a restart saves the journal's spins again).
 */
function saveFastRound(entry: FastSpinEntry): Promise<void> {
  return asFastSpinWrite(async () => {
    const { round } = entry;
    const userId = String(round.userId);
    try {
      await GameRound.create(round);
    } catch (err: any) {
      if (err?.code !== 11000) throw err;
      const saved = await GameRound.findById(round._id).select("historyId").lean<{ historyId?: Types.ObjectId }>();
      if (!saved || String(saved.historyId) !== String(round.historyId)) {
        // the same spin id was played elsewhere first (never expected): that one stands, nothing moved here
        console.error(`[fast spins] ${round._id} was already played another way: the answer from memory wasn't saved`);
        forgetPlayer(userId);
        forgetHold(entry.vendorKey);
        return;
      }
    }
    await takeFromHoldOnce(entry.vendorKey, round._id, round.bet, entry.aside, entry.rtpPercent);
    let paid: Paid;
    try {
      paid = await moveBalance(round.userId, round._id, round.bet, round.win);
    } catch (err) {
      if (!(err instanceof InsufficientBalanceError)) throw err;
      // never expected (every other balance write waits for this saving): logged for the records
      console.error(`[fast spins] ${round._id} was shown, but the balance didn't cover its bet any more: not paid, its money went back to the hold`);
      await returnToHold(round.vendorId, cents(round.win + round.reserved), round.bet, entry.rtpPercent);
      await GameRound.deleteOne({ _id: round._id });
      forgetPlayer(userId);
      forgetHold(entry.vendorKey);
      return;
    }
    await closeRound(round, paid);
  });
}

/** At startup, before requests: fast spins answered but not saved when the server stopped are saved. */
export function startFastSpinSaving(): Promise<void> {
  return startFastSpins(saveFastRound);
}

/** What the player asked to play, checked against the game as it is now. `balance`: already read. */
async function stakeOf(engine: PlayEngine, config: unknown, userId: string, body: Record<string, unknown>, balance?: number): Promise<Stake> {
  const stake = stakeFor(engine, config, userId, body, await readCarried(engine, userId));
  if (balance === undefined) {
    const user = await User.findById(userId).select("balance").lean();
    if (!user) throw new PlayError(404, "User not found");
    balance = user.balance;
  }
  if (balance < stake.cost - 1e-6) throw new InsufficientBalanceError(balance);
  return stake;
}

/** What the player asked to play, checked against the game (not against the balance). */
function stakeFor(engine: PlayEngine, config: unknown, userId: string, body: Record<string, unknown>, left: unknown): Stake {
  let stake: Stake;
  try {
    if (engine.stake) stake = engine.stake(config, body, userId, left);
    else {
      const bet = betLevelOf(engine.betLevels, body.betAmount);
      stake = { bet, cost: bet };
    }
  } catch (err) {
    if (err instanceof StakeError) throw new PlayError(err.stale ? 409 : 400, err.message);
    throw err;
  }
  // never charged another price than the one on the player's screen
  if (typeof body.cost === "number" && Math.abs(body.cost - stake.cost) > 0.005) {
    throw new PlayError(409, "The price changed. Please reload the game.");
  }
  return stake;
}

/** Draws the result, sets its money aside and saves the round. `first`: the hold and the balance as just
 * read (the first try uses them; a try again reads the hold anew). */
async function decide(
  engine: PlayEngine,
  userId: string,
  id: string,
  body: Record<string, unknown>,
  first: { snap: PlaySnapshot; balance: number } | null = null,
  /** Given: the hold's cycle update is left here for after the answer (takeFromHold). */
  later?: Array<() => Promise<void>>
): Promise<IGameRound> {
  let stake: Stake | null = null;
  /** What it's for was already used by another round: it can't win anything again. */
  let used = false;
  for (let attempt = 0; attempt < MAX_TAKES + 8; attempt++) {
    const snap = attempt === 0 && first ? first.snap : await playSnapshot(userId, engine.gameId);
    const config = await configFor(engine, snap.vendorId);
    if (!stake) {
      stake = await stakeOf(engine, config, userId, body, first?.balance);
      used = !!stake.once && !!(await GameRound.exists({ once: stake.once }));
    }
    const { bet, cost, options } = stake;
    const ctx: DrawContext = { info: snap.info, bet: cost, gameId: engine.gameId, vendorKey: snap.vendorKey, userId };
    const loss = () => engine.loss(config, bet, options);
    const outcome =
      attempt < MAX_TAKES && !used
        ? drawSpin(ctx, () => engine.draw(config, bet, options), (o) => engine.maxWin(o), loss, {
            isBonus: engine.isBonus && ((o) => engine.isBonus!(o)),
            releaseBonus: engine.releaseBonus?.(config, bet),
            moreBonus: engine.moreBonus?.(options) ?? null,
            drawBonus: engine.drawBonus && ((cap: number) => engine.drawBonus!(config, bet, options, cap)),
          })
        : loss();
    const built = engine.build(outcome, bet, config, options);
    const offers: RoundOffer[] | undefined = built.choices ?? built.offers;
    // during a boost a bonus is paid when it's taken (that money doesn't run out), so nothing's kept now
    const reserved = offers && !snap.boost ? Math.max(...offers.map((o) => o.amount)) : 0;
    const aside = cents(built.win + reserved);
    if (!(await takeFromHold(snap, engine.gameId, userId, cost, aside, later, stake.sure))) continue;
    notePlayed(ctx, engine.maxWin(outcome));

    const round = newRound(engine, userId, id, snap, stake, built, offers, reserved, engine.carry?.(outcome));
    try {
      await GameRound.create(round);
      return round;
    } catch (err: any) {
      // the cycle as the take left it first, then the money back (as it ran before the answer waited)
      for (const task of later?.splice(0) ?? []) await task();
      if (!snap.boost) await returnToHold(snap.vendorId, aside, cost, snap.info.rtpPercent);
      if (err?.code !== 11000) throw err;
      // the same spin reached another server process first: its result is the one
      const theirs = await GameRound.findById(id).lean<IGameRound>();
      if (theirs && theirs.status !== "void") return theirs;
      throw new PlayError(409, "This spin was cancelled. Please spin again.");
    }
  }
  throw new PlayError(503, "The game is busy. Please spin again.");
}

/** A decided round, as saved (status "decided" until its records are written). */
function newRound(
  engine: PlayEngine,
  userId: string,
  id: string,
  snap: PlaySnapshot,
  stake: Stake,
  built: BuiltSpin,
  offers: RoundOffer[] | undefined,
  reserved: number,
  /** What it leaves for the next round (undefined: a game without that). */
  carry: unknown
): IGameRound {
  const now = new Date();
  return {
    _id: id,
    userId: new Types.ObjectId(userId),
    vendorId: snap.vendorId,
    gameId: engine.gameId,
    status: "decided",
    open: true,
    bet: stake.cost,
    win: built.win,
    rows: (built.rows ?? []).slice(1).map((r) => ({ historyId: new Types.ObjectId(), ...r })),
    ...(stake.once ? { once: stake.once } : {}),
    ...(carry !== undefined ? { carry } : {}),
    view: built.view,
    reelSymbols: built.reelSymbols,
    funding: snap.boost ? "boost" : "hold",
    reserved,
    bonus: offers ? { offers, index: 0, choice: !!built.choices } : null,
    bonusWin: null,
    holdSettled: false,
    balanceAfter: null,
    bonusBalanceAfter: null,
    historyId: new Types.ObjectId(),
    bonusHistoryId: new Types.ObjectId(),
    createdAt: now,
    updatedAt: now,
    expireAt: null,
  };
}

/** Players known to have no old reward (new ones are never made), so a spin needn't ask every time. */
const noOldReward = new Set<string>();

/** Rewards from before boosts (paid as free spins then): the whole rest is paid with the next spin, shown
 * to the player as its own amount — never hidden inside a reels win. */
async function payOldReward(round: IGameRound): Promise<number> {
  const userId = String(round.userId);
  if (noOldReward.has(userId)) return 0;
  try {
    const claimed = (await hasOpenReward(userId)) ? await claimReward(userId, round.gameId) : null;
    if (!claimed) {
      if (noOldReward.size > 20_000) noOldReward.clear();
      noOldReward.add(userId);
      return 0;
    }
    const credited = await creditRewardSpin(userId, claimed.rewardId, claimed.amount);
    if (!credited || credited.win <= 0) return 0;
    await settleSpinWithHold(userId, round.gameId, 0, credited.win, true);
    const paid = await moveBalance(round.userId, `${round._id}:reward`, 0, credited.win);
    await record(round, { id: new Types.ObjectId(), bet: 0, win: credited.win, rewardId: credited.rewardId, ...paid });
    return credited.win;
  } catch (err) {
    console.error("[game rounds] couldn't pay an old reward", err);
    return 0;
  }
}

/** "Try again": shows the next offer. `from` = the offer number on the player's screen, so a repeated
 * request never skips one. */
export async function nextOffer(engine: PlayEngine, userId: string, bonusId: unknown, from: unknown) {
  const id = roundId(userId, bonusId);
  return oneAtATime(userId, async () => {
    const round = await GameRound.findOne({ _id: id, gameId: engine.gameId }).lean<IGameRound>();
    if (!round?.bonus || round.bonus.choice || round.status !== "bonus") throw new PlayError(409, "This bonus has already been paid.");
    const { offers, index } = round.bonus;
    if (from === index) return offerView(offers, index); // a repeat: already moved on
    if (from !== index + 1) throw new PlayError(409, "This bonus has moved on. Please reload the game.");
    if (index >= offers.length - 1) throw new PlayError(409, "Already on the last offer");
    const moved = await GameRound.updateOne({ _id: id, status: "bonus", "bonus.index": index }, { $set: { "bonus.index": index + 1 } });
    if (moved.modifiedCount !== 1) throw new PlayError(409, "This bonus has already been paid.");
    return offerView(offers, index + 1);
  });
}

/** "Take it": pays the offer on screen — or the feature picked (`choice`), and shows what it plays. */
export async function takeBonus(engine: PlayEngine, userId: string, bonusId: unknown, choice?: unknown) {
  const id = roundId(userId, bonusId);
  const answer = await oneAtATime(userId, async () => {
    const round = await GameRound.findOne({ _id: id, gameId: engine.gameId }).lean<IGameRound>();
    if (!round?.bonus || round.status === "decided") throw new PlayError(404, "No pending bonus round found");
    if (round.bonus.choice && round.status === "bonus" && !(Number.isInteger(choice) && round.bonus.offers[choice as number])) {
      throw new PlayError(400, "Unknown choice");
    }
    const done = await takeOffer(round, round.bonus.choice ? (choice as number) : undefined);
    const { offers, index } = done.bonus!;
    return { ...(offers[index].view ?? {}), choice: index, winAmount: done.bonusWin ?? 0, balance: done.bonusBalanceAfter ?? 0 };
  });
  // A spin that lands a bonus switches this player's fast spins off (the bonus is open), and before this
  // only a spin played the normal way switched them back on — so the first spin after every bonus went
  // the slow way (~1.4 s on the live server, several database trips). Now that it's paid, they're got
  // ready again right away, in the player's turn, while the bonus plays on their screen.
  oneAtATime(userId, () => readyAfterBonus(engine, userId)).catch((err) =>
    console.error("[game rounds] couldn't get this player ready for fast spins after a bonus", err)
  );
  return answer;
}

/** After a bonus is paid: fast spins again, unless something is still open (the next spin pays that first,
 * the normal way). */
async function readyAfterBonus(engine: PlayEngine, userId: string): Promise<void> {
  if (await GameRound.exists({ userId, gameId: engine.gameId, open: true })) return;
  await readyForFastSpins(engine, userId);
}

/**
 * The game opened, or comes back after a lost connection. Finishes anything left open and tells the
 * browser the real balance. `spinId`: a spin it never got an answer for — played: `spin` says what it
 * won; never arrived: cancelled for good, so it can't be played (and charged) later.
 */
export async function recoverPlay(engine: PlayEngine, userId: string, spinId?: unknown) {
  const id = spinId === undefined || spinId === null ? null : roundId(userId, spinId);
  const recovered = recoverTurn(engine, userId, id);
  // the game is opening (or coming back): right after, in the player's turn, the first spin gets ready too
  oneAtATime(userId, () => readyForFastSpins(engine, userId)).catch((err) =>
    console.error("[game rounds] couldn't get this player ready for fast spins", err)
  );
  return recovered;
}

/**
 * While the game loads: reads what a fast spin starts from (the balance, this game's odds and settings, the
 * Vendor's hold) and keeps it, so the first spin is fast too. Only reads: nothing is drawn or moved, and
 * anything written meanwhile drops it (stamps). A spin pressed before it's ready waits for it in the
 * player's turn, then plays fast; a player with an old reward, a boost or a recovery plays the normal way.
 */
async function readyForFastSpins(engine: PlayEngine, userId: string): Promise<void> {
  if (!FAST_SPINS_ON || fastSpinCopies(userId, engine.gameId)) return;
  const stamp = balanceStamp(userId);
  const [oldReward, user, vendorId] = await Promise.all([
    noOldReward.has(userId) ? Promise.resolve(false) : hasOpenReward(userId),
    User.findById(userId).select("balance").lean(),
    playerVendorId(userId),
  ]);
  if (oldReward || !user) return; // an old reward is paid with the next spin, the normal way
  noOldReward.add(userId);
  await configFor(engine, vendorId); // the odds, kept for keptConfig
  await keepForFastSpins(engine, userId, { value: user.balance, stamp });
}

function recoverTurn(engine: PlayEngine, userId: string, id: string | null) {
  return oneAtATime(userId, async () => {
    forgetPlayer(userId);
    if (!(await saveFailedFor(userId))) throw new PlayError(503, "The game is busy. Please try again.");
    const bonusPaid = await finishOpen(userId, engine.gameId);
    let round = id ? await GameRound.findById(id).lean<IGameRound>() : null;
    if (id && !round) {
      try {
        await GameRound.create({ _id: id, userId, gameId: engine.gameId, status: "void", expireAt: new Date(Date.now() + KEEP_MS) });
      } catch (err: any) {
        if (err?.code !== 11000) throw err;
        round = await GameRound.findById(id).lean<IGameRound>();
      }
    }
    const user = await User.findById(userId).select("balance").lean();
    return {
      balance: user?.balance ?? 0,
      bonusPaid,
      spin: round && round.status !== "void" ? { bet: round.bet, win: cents(round.win + (round.bonusWin ?? 0)) } : null,
    };
  });
}

// --- Rounds cut short -------------------------------------------------------------------------------

/** Finishes interrupted spins and pays abandoned bonuses. */
export async function sweepRounds(now = Date.now()): Promise<void> {
  const stuck = await GameRound.find({ open: true, updatedAt: { $lt: new Date(now - SWEEP_MS) } })
    .sort({ updatedAt: 1 })
    .limit(500)
    .lean<IGameRound[]>();
  for (const found of stuck) {
    if (found.status === "bonus" && now - found.updatedAt.getTime() < BONUS_IDLE_MS) continue;
    try {
      await oneAtATime(String(found.userId), async () => {
        const round = await GameRound.findById(found._id).lean<IGameRound>();
        if (!round?.open) return;
        if (round.status === "decided") await finishSpin(round);
        else if (round.status === "paying" || now - round.updatedAt.getTime() >= BONUS_IDLE_MS) await takeOffer(round);
      });
    } catch (err) {
      if (!(err instanceof InsufficientBalanceError)) console.error(`[game rounds] couldn't finish ${found._id}`, err);
    }
  }
}

/** Runs the sweep at startup and then once a minute. */
export function startRoundSweeper(): void {
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    sweepRounds()
      .catch((err) => console.error("[game rounds] sweep failed", err))
      .finally(() => (running = false));
  };
  run();
  setInterval(run, SWEEP_MS).unref();
}

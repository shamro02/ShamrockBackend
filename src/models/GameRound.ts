import { Schema, model, Types } from "mongoose";

/**
 * One spin of a game whose results the SERVER decides (services/gameRounds.ts). Saved before any money
 * moves, under the browser's own id for the spin, so asking again for the same spin always gets the
 * same result, and a spin interrupted half-way is finished later with exactly what was decided.
 *
 * decided → result drawn and set aside in the house hold, the balance not moved yet.
 * bonus   → bet taken; a bonus is open, waiting for the player to take an offer.
 * paying  → the bonus's offer was taken, not paid yet.
 * done    → finished.
 * void    → the browser gave up on this id before the server had seen it: it can never be played.
 */
export type GameRoundStatus = "decided" | "bonus" | "paying" | "done" | "void";

export interface RoundOffer {
  /** Dollars: what taking it pays, exactly. */
  amount: number;
  /** The offer as an x of the bet, before any doubling (what the bonus board shows). */
  x: number;
  /** A feature the player can pick (`bonus.choice`): what the browser plays once it's picked. */
  view?: Record<string, unknown>;
}

/** A spin of a round after the first, in the spin history. */
export interface RoundRow {
  historyId: Types.ObjectId;
  win: number;
  reelSymbols: string[][];
}

export interface IGameRound {
  /** `${userId}:${the browser's spin id}` */
  _id: string;
  userId: Types.ObjectId;
  vendorId: Types.ObjectId | null;
  gameId: string;
  status: GameRoundStatus;
  /** Not finished yet (decided / bonus / paying). */
  open: boolean;
  /** What the spin cost. */
  bet: number;
  /** Paid with the spin, its whole free-spins round included (a bonus pays separately). */
  win: number;
  /** The free-spins round's spins (their wins are part of `win`). */
  rows: RoundRow[];
  /** Something only one round may use (Stake.once). */
  once?: string;
  /** What it leaves for the player's next round of the game (PlayEngine.carry); null: nothing. Missing: the
   * game has no such thing. */
  carry?: unknown;
  /** What the browser shows: reels etc. */
  view: Record<string, unknown>;
  reelSymbols: string[][];
  /** hold: paid from the Vendor's hold. boost: a Player Reward boost was running. */
  funding: "hold" | "boost";
  /** Set aside in the hold for the bonus: its biggest offer. The rest goes back when one is taken. */
  reserved: number;
  /** `choice`: the offers are features to pick from, not offers shown one by one. */
  bonus: { offers: RoundOffer[]; index: number; choice?: boolean } | null;
  bonusWin: number | null;
  /** The bonus's money was settled with the hold. */
  holdSettled: boolean;
  balanceAfter: number | null;
  bonusBalanceAfter: number | null;
  /** SpinHistory ids, chosen up front so a repeated finish can't record a spin twice. */
  historyId: Types.ObjectId;
  bonusHistoryId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
  /** Finished rounds are deleted after this (they're only kept for repeats; the history is in SpinHistory). */
  expireAt: Date | null;
}

const gameRoundSchema = new Schema<IGameRound>(
  {
    _id: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    vendorId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    gameId: { type: String, required: true },
    status: { type: String, enum: ["decided", "bonus", "paying", "done", "void"], required: true },
    open: { type: Boolean, default: false },
    bet: { type: Number, default: 0 },
    win: { type: Number, default: 0 },
    rows: { type: [{ _id: false, historyId: Schema.Types.ObjectId, win: Number, reelSymbols: [[String]] }], default: [] },
    once: { type: String },
    carry: { type: Schema.Types.Mixed },
    view: { type: Schema.Types.Mixed, default: {} },
    reelSymbols: { type: [[String]], default: [] },
    funding: { type: String, enum: ["hold", "boost"], default: "hold" },
    reserved: { type: Number, default: 0 },
    bonus: {
      type: new Schema(
        {
          offers: [{ _id: false, amount: Number, x: Number, view: { type: Schema.Types.Mixed, default: undefined } }],
          index: { type: Number, default: 0 },
          choice: { type: Boolean, default: false },
        },
        { _id: false, minimize: false }
      ),
      default: null,
    },
    bonusWin: { type: Number, default: null },
    holdSettled: { type: Boolean, default: false },
    balanceAfter: { type: Number, default: null },
    bonusBalanceAfter: { type: Number, default: null },
    historyId: { type: Schema.Types.ObjectId },
    bonusHistoryId: { type: Schema.Types.ObjectId },
    expireAt: { type: Date, default: null },
  },
  { timestamps: true, minimize: false }
);

// unfinished rounds only (few exist at any time, so these indexes stay tiny)
gameRoundSchema.index({ userId: 1, gameId: 1 }, { partialFilterExpression: { open: true }, name: "open_by_player" });
gameRoundSchema.index({ updatedAt: 1 }, { partialFilterExpression: { open: true }, name: "open_by_age" });
gameRoundSchema.index({ once: 1 }, { partialFilterExpression: { once: { $exists: true } }, name: "once" });
gameRoundSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export const GameRound = model<IGameRound>("GameRound", gameRoundSchema);

import { Schema, model, Document } from "mongoose";
import { keyOfVendorFilter, watchSchema } from "../services/fastSpinWatch";

/**
 * One Vendor's house hold for ALL its games — gameId "all" (services/houseHold.ts ALL_GAMES). Every
 * paid spin of the Vendor's players, in any game, adds its bet × that game's RTP % to `payable`;
 * every win takes from it. A player can never win more than `payable` (the server caps the credited
 * win, the games re-roll outcomes that would pay more), so a Vendor's games pay only out of what that
 * Vendor's own players put in, and the house always keeps its (100 − RTP) % cut. Player Rewards are
 * taken out of it too.
 *
 * Documents with a real game id are the older per-game holds: added into the "all" one when it was
 * first created, no longer used.
 *
 * vendorKey is the Vendor's id, or "none" for players without a Vendor.
 */
export interface IVendorGameHold extends Document {
  vendorKey: string;
  gameId: string;
  /** What players may still win (can go below 0 after an RTP change; then nothing pays until it's back). */
  payable: number;
  /** Totals since the hold started (non-reward spins). */
  wagered: number;
  won: number;
  /** Game Hold mode: collecting the stage's amount, or paying back (releasing) it. */
  phase: "collect" | "pay";
  /** Game Hold mode: the stage (0-based, of the setting's 4) the hold is in. */
  holdStage: number;
  /** Game Hold mode: the hold (bets − wins) when the current phase started; null = not started. */
  holdMark: number | null;
  /** No longer used (segment collect amounts count the whole benchmark pool). */
  holdBase: number | null;
  /** Game Hold mode: the HOUSE HOLD POOL — what the house kept from the segments (each segment's % of
   * what's left after its release), less what topped up releases bigger than the benchmark pool.
   * Out of play. (Named from when it was the Vendor's pool.) */
  vendorShareTaken: number;
  /** Game Hold mode: what's left of the Vendor Rewards (routes/admin/vendorRewards.ts) in the benchmark
   * pool. Releases use it up first; until then it carries from segment to segment instead of going
   * to the house hold pool. */
  vendorRewardLeft?: number;
  /** Game Hold mode: when the current phase started, and the totals then (for the Hold Report). */
  phaseStartedAt: Date | null;
  phaseWagered: number | null;
  phaseWon: number | null;
  /** The last fast spins already taken from this hold (services/fastSpins.ts). */
  recentTakes?: string[];
  /** This Vendor's own Game Hold setting (dashboard → Game Hold, Super Admin), for all its games.
   * null / enabled false = normal play: every game plays its own RTP. */
  setting: {
    enabled: boolean;
    /** 4 segments, played in turn and then again from the first: collect to this much, release that
     * much, then `percent` % of what's left to the house hold pool. */
    stages: { collect: number; release: number; collectRtp?: number | null; releaseRtp?: number | null; percent?: number | null }[];
    /** The house's share of each cycle (%): the releases are scaled so they total (100 − this)% of the
     * collects, and every segment sends 100% of what's left to the house hold pool. null = saved before it. */
    housePercent?: number | null;
    rtpMin: number;
    rtpMax: number;
    updatedBy: string | null;
    updatedAt: Date | null;
  } | null;
  createdAt: Date;
  updatedAt: Date;
}

const vendorGameHoldSchema = new Schema<IVendorGameHold>(
  {
    vendorKey: { type: String, required: true },
    gameId: { type: String, required: true },
    payable: { type: Number, required: true, default: 0 },
    wagered: { type: Number, required: true, default: 0 },
    won: { type: Number, required: true, default: 0 },
    phase: { type: String, enum: ["collect", "pay"], default: "collect" },
    holdStage: { type: Number, default: 0 },
    holdMark: { type: Number, default: null },
    holdBase: { type: Number, default: null },
    vendorShareTaken: { type: Number, default: 0 },
    vendorRewardLeft: { type: Number, default: 0 },
    phaseStartedAt: { type: Date, default: null },
    phaseWagered: { type: Number, default: null },
    phaseWon: { type: Number, default: null },
    // the last fast spins whose money was taken (services/fastSpins.ts): saving one again changes nothing
    recentTakes: { type: [String], default: undefined, select: false },
    setting: {
      type: new Schema(
        {
          enabled: { type: Boolean, default: false },
          stages: {
            type: [
              new Schema(
                {
                  collect: { type: Number, required: true },
                  release: { type: Number, required: true },
                  // this stage's own RTPs (null on a stage saved before them: rtpMin / rtpMax below)
                  collectRtp: { type: Number, default: null },
                  releaseRtp: { type: Number, default: null },
                  percent: { type: Number, default: 0 },
                },
                { _id: false }
              ),
            ],
            default: undefined,
          },
          housePercent: { type: Number, default: null },
          rtpMin: { type: Number, default: 40 },
          rtpMax: { type: Number, default: 120 },
          updatedBy: { type: String, default: null },
          updatedAt: { type: Date, default: null },
        },
        { _id: false }
      ),
      default: null,
    },
  },
  { timestamps: true }
);

vendorGameHoldSchema.index({ vendorKey: 1, gameId: 1 }, { unique: true });

// fast spins keep Vendors' holds in memory: other hold writes drop those copies (services/fastSpinWatch.ts)
watchSchema(vendorGameHoldSchema, {
  area: "hold",
  keyOfFilter: keyOfVendorFilter,
  keyOfDoc: (doc) => (typeof doc.vendorKey === "string" ? doc.vendorKey : null),
});

export const VendorGameHold = model<IVendorGameHold>("VendorGameHold", vendorGameHoldSchema);

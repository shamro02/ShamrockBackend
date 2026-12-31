export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];
export const MIN_BET = BET_LEVELS[0];
export const MAX_BET = BET_LEVELS[BET_LEVELS.length - 1];

/** A session that hasn't sent a batch (the client also sends an empty heartbeat batch every
 * ~30s) for this long is treated as abandoned — tab closed, crash, lost connection — and closed. */
export const SESSION_TIMEOUT_MS = 2 * 60 * 1000;
export const SESSION_SWEEP_INTERVAL_MS = 30 * 1000;
/** The client flushes about once a second at ~5 shots/sec; this leaves room for a batch that got
 * delayed (slow network) without letting one request carry an unbounded amount of work. */
export const MAX_HITS_PER_BATCH = 100;

export const DEFAULT_RTP_PERCENT = 75; // was 95 until 2026-11-24
export const MIN_RTP_PERCENT = 50;
export const MAX_RTP_PERCENT = 99;

/** Kill chance per hit is rtp / multiplier, so a multiplier below the RTP would need a kill
 * chance above 100% to hold the target — this floor keeps every species' math valid. */
export const MIN_MULTIPLIER = 2;
export const MAX_MULTIPLIER = 1000;

export interface TigerStrikeSpeciesDefault {
  /** Matches the species' asset folder under frontEnd/public/symbols/tigerStrike/ — the frontend
   * sends this back as `speciesId` on every hit. */
  id: string;
  name: string;
  multiplier: number;
  /** Catching it sets off a blast that takes other creatures with it. `multiplier` is then the AVERAGE
   * prize: each catch draws its own (engine.ts drawPrizeFactor). */
  special?: boolean;
  /** Catching it catches everything on screen: it pays its own multiplier plus CLEARED_SHARE of each of theirs. */
  clearsScreen?: boolean;
}

/** The laser: a free shot, earned by hitting. This part of what hits pay back is saved for it instead (so
 * the RTP stays the same), and after LASER_HITS hits one shot pays out what was saved, times a drawn factor. */
export const LASER_SHARE = 0.07;
export const LASER_HITS = 200;

/** The part of its pay each creature adds to a clearsScreen catch. In full a whole screen is worth about
 * 1,000x, which at the same RTP is only one catch in ~1,400 hits; like this it's 200-250x, one in ~320. */
export const CLEARED_SHARE = 0.2;
/** Most creatures a clearsScreen catch takes along (more than ever fit on the screen). */
export const MAX_CLEARED = 120;

/** Every species the frontend can spawn, with its default "×N" payout. Admins override the
 * multiplier per species (see models/TigerStrikeConfig.ts); adding a new creature to the game
 * means adding a row here too, or its hits are rejected as an unknown species. */
export const TIGER_STRIKE_SPECIES: TigerStrikeSpeciesDefault[] = [
  { id: "GoldenFish", name: "Golden Fish", multiplier: 2 },
  { id: "turtle", name: "Turtle", multiplier: 4 },
  { id: "fish3", name: "Pufferfish", multiplier: 8 },
  { id: "fish4", name: "Spiky Blue Fish", multiplier: 10 },
  { id: "fish5", name: "Angelfish", multiplier: 12 },
  { id: "fish6", name: "Fish 6", multiplier: 15 },
  { id: "fish7", name: "Fish 7", multiplier: 18 },
  { id: "fish8", name: "Green Spotted Fish", multiplier: 20 },
  { id: "fish9", name: "Small Green Fish", multiplier: 22 },
  { id: "fish10", name: "Goggle Dolphin", multiplier: 25 },
  { id: "fish11", name: "Ribbon Fin Fish", multiplier: 28 },
  { id: "fish13", name: "Spotted Ribbon Fish", multiplier: 35 },
  { id: "fish14", name: "Manta Ray", multiplier: 40 },
  { id: "fish15", name: "Swirl Shark", multiplier: 45 },
  { id: "fish16", name: "Needle Fish", multiplier: 50 },
  { id: "fish17", name: "Armored Fish", multiplier: 55 },
  { id: "fish22", name: "Hammerhead", multiplier: 60 },
  { id: "creature", name: "Rainbow Urchin", multiplier: 65 },
  { id: "shark", name: "Great White Shark", multiplier: 70 },
  { id: "crab1", name: "Jeweled Crab", multiplier: 75, special: true },
  { id: "crab2", name: "Clockwork Crab", multiplier: 80 },
  { id: "crab3", name: "Bomb Crab", multiplier: 85, special: true },
  { id: "tiger2", name: "Orange Tiger", multiplier: 100 },
  { id: "tiger3", name: "Blue Tiger", multiplier: 110 },
  { id: "tiger1", name: "White Tiger", multiplier: 150 },
  { id: "wheel", name: "Treasure Wheel", multiplier: 50, clearsScreen: true },
  // Special: catching it freezes every creature's movement for 10–15s (client-side effect only;
  // payout math is the same as any other creature).
  { id: "frozenIce", name: "Frozen Ice", multiplier: 20 },
  { id: "pot", name: "Treasure Chest", multiplier: 60 },
  { id: "lightning", name: "Electric Fish", multiplier: 50, special: true },
  { id: "whirlwind", name: "Whirlwind", multiplier: 60, special: true },
  { id: "missile", name: "Missile", multiplier: 80, special: true },
];

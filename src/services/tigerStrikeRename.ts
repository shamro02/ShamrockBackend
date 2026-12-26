import mongoose from "mongoose";

/**
 * The "Fish Game" became "Tiger Strike" (2026-12-26): its id, permission and collections were renamed
 * in the code, so what was saved under the old names moves too — play history, RTP and multipliers
 * (shared and each vendor's), vendors' blocked games, favourites, the lobby settings.
 *
 * Runs before anything else reads the database. Once: the marker is only written when all of it
 * worked, and every step can safely run again. Nothing is removed: the old collections (fishsessions,
 * fishgameconfigs) and the old lobby row stay as they were, unused.
 */
const MARKER = "fish-game-to-tiger-strike";
const OLD_ID = "fish-game";
const NEW_ID = "tiger-strike";
const OLD_PERMISSION = "fish_game.manage";
const NEW_PERMISSION = "tiger_strike.manage";

/** Copied under the new name. */
const COLLECTIONS = [
  ["fishsessions", "tigerstrikesessions"],
  ["fishgameconfigs", "tigerstrikeconfigs"],
] as const;

/** Every other collection with a gameId. */
const BY_GAME_ID = [
  "spinhistories",
  "gamevisits",
  "gamerounds",
  "vendorrtpconfigs",
  "vendorgameholds",
  "clientrtpconfigs",
  "gameholdsettings",
  "gamesettings",
  "paytableconfigs",
  "forcedoutcomes",
  "jackpothits",
  "playerrewards",
];

export async function migrateFishGameToTigerStrike(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) throw new Error("no database connection");
  const markers = db.collection<{ _id: string; at: Date }>("migrations");
  if (await markers.findOne({ _id: MARKER })) return;
  const names = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  const moved: Record<string, number> = {};

  for (const [from, to] of COLLECTIONS) {
    if (!names.has(from)) continue;
    await db
      .collection(from)
      .aggregate([
        { $set: { gameId: NEW_ID } },
        { $merge: { into: to, on: "_id", whenMatched: "keepExisting", whenNotMatched: "insert" } },
      ])
      .toArray();
    moved[to] = await db.collection(from).countDocuments();
  }

  for (const name of BY_GAME_ID) {
    if (!names.has(name)) continue;
    const res = await db.collection(name).updateMany({ gameId: OLD_ID }, { $set: { gameId: NEW_ID } });
    if (res.modifiedCount) moved[name] = res.modifiedCount;
  }

  // the game's own lobby settings (on / off, shown, badge) replace those of the locked "Tiger Strike"
  // coming-soon card whose name it took
  const lobby = db.collection("lobbygames");
  const own = await lobby.findOne({ slug: OLD_ID });
  if (own) {
    const now = new Date();
    await lobby.updateOne(
      { slug: NEW_ID },
      {
        $set: { visible: own.visible !== false, enabled: own.enabled !== false, tag: own.tag ?? null, updatedAt: now },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    );
    moved.lobbygames = 1;
  }

  const users = db.collection("users");
  for (const [field, from, to] of [
    ["blockedGames", OLD_ID, NEW_ID],
    ["favoriteGames", OLD_ID, NEW_ID],
    ["permissions", OLD_PERMISSION, NEW_PERMISSION],
  ] as const) {
    const res = await users.updateMany({ [field]: from }, [
      { $set: { [field]: { $setUnion: [{ $setDifference: [`$${field}`, [from]] }, [to]] } } },
    ]);
    if (res.modifiedCount) moved[`users.${field}`] = res.modifiedCount;
  }

  await markers.updateOne({ _id: MARKER }, { $set: { at: new Date() } }, { upsert: true });
  console.log("[tiger strike] saved Fish Game data carried over to the new name:", JSON.stringify(moved));
}

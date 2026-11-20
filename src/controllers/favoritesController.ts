import { Request, Response } from "express";
import { User } from "../models/User";

/**
 * A player's favourite games — the ♥ on the home page cards; the footer's "Favorites" shows only
 * these. Stored on the account (User.favoriteGames), so they follow the player to any device.
 */

/** Game ids look like "crazy-777", "5x-rewind". */
const GAME_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** More than enough for every game in the lobby. */
const MAX_FAVORITES = 100;

/** GET /api/users/favorites */
export async function getFavorites(req: Request, res: Response): Promise<void> {
  const user = await User.findById(req.userId).select("favoriteGames").lean();
  res.json({ favoriteGames: user?.favoriteGames ?? [] });
}

/** PUT /api/users/favorites/:gameId { favorite: boolean } — mark / unmark one game. */
export async function setFavorite(req: Request, res: Response): Promise<void> {
  const gameId = String(req.params.gameId ?? "");
  const favorite = req.body?.favorite;
  if (!GAME_ID.test(gameId)) {
    res.status(400).json({ error: "Invalid game" });
    return;
  }
  if (typeof favorite !== "boolean") {
    res.status(400).json({ error: "favorite must be true or false" });
    return;
  }

  if (favorite) {
    const current = await User.findById(req.userId).select("favoriteGames").lean();
    const list = current?.favoriteGames ?? [];
    if (!list.includes(gameId) && list.length >= MAX_FAVORITES) {
      res.status(400).json({ error: "Too many favourite games" });
      return;
    }
  }

  // one atomic update — two quick taps on different cards can't overwrite each other
  const updated = await User.findByIdAndUpdate(
    req.userId,
    favorite ? { $addToSet: { favoriteGames: gameId } } : { $pull: { favoriteGames: gameId } },
    { new: true, projection: { favoriteGames: 1 } }
  ).lean();
  if (!updated) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  res.json({ favoriteGames: updated.favoriteGames ?? [] });
}

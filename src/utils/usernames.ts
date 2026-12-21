import { User } from "../models/User";
import { RetiredUsername } from "../models/RetiredUsername";

/** 3–32 characters: letters, numbers, dot, dash or underscore (players and staff alike). */
export const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;
export const USERNAME_RULE = "Username must be 3–32 characters: letters, numbers, dot, dash or underscore";
export const USERNAME_TAKEN = "That username is already taken";

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * True when the username can't be used: some account has it (players, vendors, distributors,
 * admins — deleted ones too, in any letter case), or it belonged to an account that was purged.
 * A username is given out once, ever.
 */
export async function isUsernameTaken(username: string): Promise<boolean> {
  const name = username.trim();
  const [account, retired] = await Promise.all([
    User.exists({ username: new RegExp(`^${escapeRegex(name)}$`, "i") }),
    RetiredUsername.exists({ username: name.toLowerCase() }),
  ]);
  return Boolean(account || retired);
}

/** Call when an account is purged: its username is never given out again. */
export async function retireUsername(username: string): Promise<void> {
  await RetiredUsername.updateOne(
    { username: username.trim().toLowerCase() },
    { $setOnInsert: { retiredAt: new Date() } },
    { upsert: true }
  );
}

/** What players see of other players (leaderboard, jackpot record) — never the real username:
 * "robert" → "ro***rt". Always three stars, so the length doesn't show. Short names show less:
 * 3–4 letters keep the first and last ("bob" → "b***b"), 1–2 only the first ("al" → "a***"). */
export function maskUsername(name: string): string {
  const n = [...name.trim()];
  if (n.length >= 5) return `${n.slice(0, 2).join("")}***${n.slice(-2).join("")}`;
  if (n.length >= 3) return `${n[0]}***${n[n.length - 1]}`;
  return `${n[0] ?? "p"}***`;
}

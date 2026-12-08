import { randomUUID } from "crypto";
import svgCaptcha from "svg-captcha";

/**
 * The code a Vendor types to log in again after being logged out for inactivity
 * (services/playerIdle.ts → idleLocked; controllers/authController.ts → login).
 *
 * The server makes the code and keeps it: the browser only gets a picture of it (svg-captcha draws
 * each character as a wavy shape with noise lines — the characters are not in the picture as text)
 * and an id. A code is checked once (right or wrong, it's used up) and expires after 2 minutes.
 * Kept in memory: a restart just means "get a new code".
 */

const TTL_MS = 2 * 60_000;
const MAX_KEPT = 5000;
/** capitals and digits without the look-alikes (0/O, 1/I/L) */
const CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const codes = new Map<string, { code: string; expires: number }>();

function prune(now: number): void {
  for (const [id, c] of codes) if (c.expires <= now) codes.delete(id);
  // still too many (someone asking for codes in a loop): drop the oldest
  while (codes.size > MAX_KEPT) codes.delete(codes.keys().next().value as string);
}

/** A new code: its id and its picture (an SVG document). */
export function createCaptcha(): { id: string; svg: string } {
  const now = Date.now();
  prune(now);
  const c = svgCaptcha.create({ size: 5, charPreset: CHARS, noise: 3, color: true, background: "#f3efe2", width: 150, height: 50, fontSize: 52 });
  const id = randomUUID();
  codes.set(id, { code: c.text.toUpperCase(), expires: now + TTL_MS });
  return { id, svg: c.data };
}

/** Is `typed` the code with this id? Used up either way. */
export function checkCaptcha(id: unknown, typed: unknown): boolean {
  if (typeof id !== "string" || typeof typed !== "string") return false;
  const c = codes.get(id);
  codes.delete(id);
  if (!c || c.expires <= Date.now()) return false;
  return typed.trim().toUpperCase() === c.code;
}

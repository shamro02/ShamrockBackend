import { randomInt, randomUUID } from "crypto";
import path from "path";
import svgCaptcha from "svg-captcha";

/**
 * The code a Vendor types to log in again after being logged out for inactivity
 * (services/playerIdle.ts → idleLocked; controllers/authController.ts → login).
 *
 * The server makes the code and keeps it: the browser only gets a picture of it (each character is
 * drawn as a shape — the characters are not in the picture as text) and an id. A code is checked
 * once (right or wrong, it's used up) and expires after 2 minutes. Kept in memory: a restart just
 * means "get a new code".
 *
 * The code: one letter, then 4 digits — mostly two doubled pairs (A7733, R8899), sometimes
 * a straight run (A4567). The letter is drawn capital or small at random (A7733 / a7733); the answer
 * is accepted in either case (a shown "A" may be typed "a", a shown "a" may be typed "A"). Drawn white on the login form's blue, one space after the letter and two between the digits, the
 * letter in Source Sans 3 SemiBold and the digits in Source Code Pro SemiBold (sibling Adobe designs) (backEnd/fonts, OFL licence).
 */

const TTL_MS = 2 * 60_000;
const MAX_KEPT = 5000;
/** capitals without the look-alikes of 1 and 0 (I, L, O) */
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ";
/** share of codes whose letter is drawn small (the rest capital) — the answer ignores case */
const SMALL_SHARE = 0.5;
/** share of codes whose digits are two doubled pairs (the rest are a straight run) */
const DOUBLED_SHARE = 0.7;

/** Same blue as the "Type code" box on the login form. */
const CODE_BG = "#1e3a8a";
const CODE_TEXT = "#ffffff";
const WIDTH = 150;
const HEIGHT = 50;
const FONT_SIZE = 25;

/** The bit of an opentype.js font used here (svg-captcha loads fonts with it). */
interface GlyphFont {
  getPath(text: string, x: number, y: number, fontSize: number): { toPathData(decimals?: number): string };
  getAdvanceWidth(text: string, fontSize: number): number;
}

/** if a font file is missing: svg-captcha's own built-in font (read before any font is loaded) */
const FALLBACK_FONT = (svgCaptcha.options as unknown as { font: GlyphFont }).font;

/** Loads a font file through svg-captcha and returns it (null if the file is missing). */
function loadFont(file: string): GlyphFont | null {
  try {
    svgCaptcha.loadFont(path.join(__dirname, "../../fonts", file)); // same path from src/ and dist/
    return (svgCaptcha.options as unknown as { font: GlyphFont }).font;
  } catch {
    return null;
  }
}
const DIGIT_FONT = loadFont("SourceCodePro-Semibold.ttf");
const LETTER_FONT = loadFont("SourceSans3-Semibold.ttf") ?? DIGIT_FONT;

/** A new code as it is drawn: e.g. A7733 / a7733 (doubled pairs) or A4567 / a4567 (a run). */
function makeCode(): string {
  const capital = LETTERS[randomInt(LETTERS.length)];
  // capital or small (LETTERS has no I, L, O — so no i, l, o either: nothing looks like 1 or 0)
  const letter = Math.random() < SMALL_SHARE ? capital.toLowerCase() : capital;
  let digits: string;
  if (Math.random() < DOUBLED_SHARE) {
    const a = randomInt(10);
    let b = randomInt(9);
    if (b >= a) b += 1; // two different digits
    digits = `${a}${a}${b}${b}`;
  } else {
    const start = randomInt(7); // 0123 … 6789
    digits = [0, 1, 2, 3].map((i) => start + i).join("");
  }
  return letter + digits;
}

/** The picture: white characters, centred, on the blue: one space after the letter, two between the digits. */
function drawCode(code: string): string {
  const fontFor = (i: number) => (i === 0 ? LETTER_FONT : DIGIT_FONT) ?? FALLBACK_FONT;
  // a "space" = one space character of the letter font
  const space = (LETTER_FONT ?? FALLBACK_FONT).getAdvanceWidth(" ", FONT_SIZE);
  // the gap after character i: one space after the letter, two between the digits
  const gapAfter = (i: number) => (i === 0 ? space : 2 * space);
  const widths = [...code].map((ch, i) => fontFor(i).getAdvanceWidth(ch, FONT_SIZE));
  const total = widths.reduce((s, w, i) => s + w + (i < code.length - 1 ? gapAfter(i) : 0), 0);
  // capitals and digits are ~0.7 of the font size tall: this baseline centres them vertically
  const baseline = HEIGHT / 2 + FONT_SIZE * 0.35;
  let x = (WIDTH - total) / 2;
  const paths = [...code].map((ch, i) => {
    const d = fontFor(i).getPath(ch, x, baseline, FONT_SIZE).toPathData(2);
    x += widths[i] + gapAfter(i);
    return `<path fill="${CODE_TEXT}" d="${d}"/>`;
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0,0,${WIDTH},${HEIGHT}">` +
    `<rect width="100%" height="100%" fill="${CODE_BG}"/>${paths.join("")}</svg>`
  );
}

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
  const shown = makeCode();
  const id = randomUUID();
  // kept in capitals: the check ignores the case the letter was drawn (or typed) in
  codes.set(id, { code: shown.toUpperCase(), expires: now + TTL_MS });
  return { id, svg: drawCode(shown) };
}

/** Is `typed` the code with this id? Spaces and capital / small letters are ignored. Used up either way. */
export function checkCaptcha(id: unknown, typed: unknown): boolean {
  if (typeof id !== "string" || typeof typed !== "string") return false;
  const c = codes.get(id);
  codes.delete(id);
  if (!c || c.expires <= Date.now()) return false;
  return typed.replace(/\s+/g, "").toUpperCase() === c.code;
}

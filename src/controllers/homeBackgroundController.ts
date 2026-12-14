import { Request, Response } from "express";
import { HomeBackground } from "../models/HomeBackground";

/**
 * The home page's background picture (Super Admin → Overview → "Home page background").
 *
 * Upload rules (the dashboard shows them too): WebP only, at most 1 MB, landscape, at least
 * 1280×720 — 1920×1080 recommended. The file is checked here from its own bytes (not from what the
 * browser says it is).
 */
export const HOME_BG_MAX_BYTES = 1024 * 1024;
export const HOME_BG_MIN_WIDTH = 1280;
export const HOME_BG_MIN_HEIGHT = 720;

/** Width / height of a WebP file, read from its header — null if it isn't a WebP image. */
export function webpSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30) return null;
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") return null;
  const chunk = buf.toString("ascii", 12, 16);
  if (chunk === "VP8 ") {
    // lossy: key frame start code 9d 01 2a, then 14-bit width / height
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === "VP8L") {
    // lossless: signature 0x2f, then 14-bit (width - 1) and (height - 1)
    if (buf[20] !== 0x2f) return null;
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    // extended: 24-bit (canvas width - 1) and (canvas height - 1)
    return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  return null;
}

/* ---------- the current version (asked on every home page load — cached briefly) ---------- */
const CACHE_MS = 15_000;
let cachedVersion: { version: number | null; at: number } | null = null;

async function currentVersion(): Promise<number | null> {
  if (cachedVersion && Date.now() - cachedVersion.at < CACHE_MS) return cachedVersion.version;
  const doc = await HomeBackground.findOne({ key: "home" }).select("updatedAt").lean();
  const version = doc?.updatedAt ? new Date(doc.updatedAt).getTime() : null;
  cachedVersion = { version, at: Date.now() };
  return version;
}

/**
 * GET /api/home-background — public: { version } of the uploaded background (null = none, use the
 * built-in picture). The picture itself is at /api/home-background/image?v=<version>.
 */
export async function getHomeBackgroundInfo(_req: Request, res: Response): Promise<void> {
  res.json({ version: await currentVersion() });
}

/**
 * GET /api/home-background/image?v=<version> — public: the picture. Each upload gets a new version
 * (the URL changes), so browsers may keep a copy for a year.
 */
export async function getHomeBackgroundImage(_req: Request, res: Response): Promise<void> {
  // not lean(): a full document gives `data` as a real Node Buffer (lean gives Mongo's Binary type)
  const doc = await HomeBackground.findOne({ key: "home" }).select("data");
  if (!doc?.data) {
    res.status(404).json({ error: "No background uploaded" });
    return;
  }
  // the home page is on another domain than this API — let it show the picture (helmet's default
  // Cross-Origin-Resource-Policy "same-origin" would block it)
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.type("image/webp").send(Buffer.from(doc.data));
}

const adminView = (doc: { width?: number; height?: number; size?: number; updatedAt?: Date } | null) =>
  doc
    ? { uploaded: true, width: doc.width ?? 0, height: doc.height ?? 0, size: doc.size ?? 0, version: doc.updatedAt ? new Date(doc.updatedAt).getTime() : null, updatedAt: doc.updatedAt ?? null }
    : { uploaded: false, width: 0, height: 0, size: 0, version: null, updatedAt: null };

/** GET /api/admin/home-background — Super Admin: what's uploaded (no bytes). */
export async function getAdminHomeBackground(_req: Request, res: Response): Promise<void> {
  const doc = await HomeBackground.findOne({ key: "home" }).select("width height size updatedAt").lean();
  res.json(adminView(doc));
}

/** PUT /api/admin/home-background — Super Admin only; the body is the WebP file itself. */
export async function uploadHomeBackground(req: Request, res: Response): Promise<void> {
  const body = req.body;
  if (!Buffer.isBuffer(body) || body.length === 0) {
    res.status(400).json({ error: "Send a WebP image" });
    return;
  }
  if (body.length > HOME_BG_MAX_BYTES) {
    res.status(413).json({ error: "The image is larger than 1 MB" });
    return;
  }
  const size = webpSize(body);
  if (!size) {
    res.status(400).json({ error: "Only WebP images can be uploaded" });
    return;
  }
  if (size.width <= size.height) {
    res.status(400).json({ error: "The image must be landscape (wider than it is tall)" });
    return;
  }
  if (size.width < HOME_BG_MIN_WIDTH || size.height < HOME_BG_MIN_HEIGHT) {
    res.status(400).json({ error: `The image must be at least ${HOME_BG_MIN_WIDTH}×${HOME_BG_MIN_HEIGHT}` });
    return;
  }
  const doc = await HomeBackground.findOneAndUpdate(
    { key: "home" },
    { $set: { data: body, width: size.width, height: size.height, size: body.length, updatedBy: String(req.userId ?? "") || null } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  )
    .select("width height size updatedAt")
    .lean();
  cachedVersion = null; // the home page picks it up on its next load
  res.json(adminView(doc));
}

/** DELETE /api/admin/home-background — Super Admin only: back to the built-in picture. */
export async function removeHomeBackground(_req: Request, res: Response): Promise<void> {
  await HomeBackground.deleteOne({ key: "home" });
  cachedVersion = null;
  res.json(adminView(null));
}

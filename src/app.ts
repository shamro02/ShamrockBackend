import express, { Express, Request, Response, NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import { env } from "./config/env";
import authRoutes from "./routes/authRoutes";
import userRoutes from "./routes/userRoutes";
import gameRoutes from "./routes/gameRoutes";
import adminRoutes from "./routes/adminRoutes";
import jackpotRoutes from "./routes/jackpotRoutes";
import lobbyRoutes from "./routes/lobbyRoutes";
import { getSiteProtection } from "./controllers/siteProtectionController";
import { getHomeBackgroundInfo, getHomeBackgroundImage } from "./controllers/homeBackgroundController";
import { asyncHandler } from "./utils/asyncHandler";

const LAN_ORIGIN_PATTERN =
  /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+|192\.168\.\d+\.\d+)(:\d+)?$/;

/** Which pages may call the API (and open the socket — realtime/playerSocket.ts). */
export function originAllowed(origin: string | undefined): boolean {
  // No Origin header (curl, server-to-server, mobile webviews) — allow.
  if (!origin) return true;
  if (env.corsOrigins.includes(origin)) return true;
  // In development, also allow any localhost/private-LAN origin so the app can be
  // opened from a phone on the same network (e.g. http://192.168.x.x:5173) without
  // hardcoding that IP into CORS_ORIGIN, which changes across networks/DHCP leases.
  return env.nodeEnv !== "production" && LAN_ORIGIN_PATTERN.test(origin);
}

export function createApp(): Express {
  const app = express();
  // real visitor IP behind a reverse proxy (rate limits, logs) — see env.trustProxy
  app.set("trust proxy", env.trustProxy);

  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (originAllowed(origin)) return callback(null, true);
        callback(new Error("Not allowed by CORS"));
      },
      credentials: true,
      // Lets the browser cache the preflight OPTIONS response instead of re-sending it
      // before every single authenticated request (e.g. every spin) — without this the
      // default cache window is only a few seconds, so cross-origin prod traffic (frontend
      // and backend on different domains) pays a full extra round-trip almost every time.
      maxAge: 86400,
    })
  );
  // 400 KB: room for a profile picture upload (dashboard → Profile, max ≈ 220 KB); other requests are small
  app.use(express.json({ limit: "400kb" }));
  // Keep every API response out of search engines / caches of crawlers (the frontend also has a
  // noindex robots meta tag and robots.txt).
  app.use((_req, res, next) => {
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
    next();
  });
  // Crawlers asking the API host itself: disallow everything.
  app.get("/robots.txt", (_req, res) => {
    res.type("text/plain").send("User-agent: *\nDisallow: /\n");
  });

  app.get("/health", (_req, res) => res.json({ status: "ok" }));

  // API answers are live data (balances, players…): no browser, proxy or CDN may keep a copy and
  // hand it out later — a stale balance once undid a Vendor's deposit on the player's screen.
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.use("/api/auth", authRoutes);
  app.use("/api/users", userRoutes);
  app.use("/api/games", gameRoutes);
  app.use("/api/admin", adminRoutes);
  app.use("/api/jackpot", jackpotRoutes);
  app.use("/api/lobby", lobbyRoutes);
  // Public: is "Inspect" locked on the home page and games? (the Super Admin's Overview switch)
  app.get("/api/site-protection", asyncHandler(getSiteProtection));
  // Public: the home page's background picture uploaded by the Super Admin (version, then the image)
  app.get("/api/home-background", asyncHandler(getHomeBackgroundInfo));
  app.get("/api/home-background/image", asyncHandler(getHomeBackgroundImage));

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Must be registered last and keep all 4 params so Express treats it as an error handler.
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    console.error("[error]", err);

    // a spin report whose bet the balance doesn't cover (services/spinBalance.ts) — the browser
    // shows `balance`, the real one
    if (err?.name === "InsufficientBalanceError") {
      res.status(400).json({ error: "Insufficient balance", balance: err.balance });
      return;
    }
    // an upload over its route's size limit (e.g. the home page background)
    if (err?.type === "entity.too.large") {
      res.status(413).json({ error: "The file is too large" });
      return;
    }
    if (err?.name === "CastError") {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    if (err?.code === 11000) {
      res.status(409).json({ error: "Duplicate value" });
      return;
    }
    if (err?.name === "ValidationError") {
      res.status(400).json({ error: err.message });
      return;
    }

    res.status(500).json({ error: "Internal server error" });
  });

  return app;
}

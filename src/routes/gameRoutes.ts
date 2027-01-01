import { requireAuth } from "../middleware/requireAuth";
import { asyncHandler } from "../utils/asyncHandler";
import { ClientRtpConfig } from "../models/ClientRtpConfig";
import { VendorRtpConfig } from "../models/VendorRtpConfig";
import { gameAccessGuard, isGameBlockedForPlayer, playerVendorId, tokenUserId } from "../services/vendorAccess";
import { SERVER_RTP_CONFIG_GAMES } from "./admin/rtpConfig";
import { Router, Request, Response, NextFunction } from "express";
import { SpinLogReceipt } from "../models/SpinLogReceipt";
import { balanceShortFor } from "../services/spinBalance";
import shamrockSpinRoutes from "../games/ShamrockSpin/routes";
import { shamrockSpinMeta } from "../games/ShamrockSpin/meta";
import cashMachineRoutes from "../games/CashMachine/routes";
import { cashMachineMeta } from "../games/CashMachine/meta";
import buffalo777Routes from "../games/Buffalo777/routes";
import { buffalo777Meta } from "../games/Buffalo777/meta";
import crazy777Routes from "../games/Crazy777/routes";
import { crazy777Meta } from "../games/Crazy777/meta";
import fiveXRewindRoutes from "../games/FiveXRewind/routes";
import { fiveXRewindMeta } from "../games/FiveXRewind/meta";
import sizzlingSevensRoutes from "../games/SizzlingSevens/routes";
import { sizzlingSevensMeta } from "../games/SizzlingSevens/meta";
import crystalCloverRoutes from "../games/CrystalClover/routes";
import { crystalCloverMeta } from "../games/CrystalClover/meta";
import fruity777Routes from "../games/Fruity777/routes";
import { fruity777Meta } from "../games/Fruity777/meta";
import mega10xPayRoutes from "../games/Mega10XPay/routes";
import { mega10xPayMeta } from "../games/Mega10XPay/meta";
import vegasHitsRoutes from "../games/VegasHits/routes";
import { vegasHitsMeta } from "../games/VegasHits/meta";
import lifeOfLuxuryRoutes from "../games/LifeOfLuxury/routes";
import { lifeOfLuxuryMeta } from "../games/LifeOfLuxury/meta";
import theFinerThingRoutes from "../games/TheFinerThing/routes";
import { theFinerThingMeta } from "../games/TheFinerThing/meta";
import president45Routes from "../games/President45/routes";
import { president45Meta } from "../games/President45/meta";
import crazy7Routes from "../games/Crazy7/routes";
import { crazy7Meta } from "../games/Crazy7/meta";
import goldBar7sRoutes from "../games/GoldBar7s/routes";
import { goldBar7sMeta } from "../games/GoldBar7s/meta";
import fortuneLuckRoutes from "../games/FortuneLuck/routes";
import { fortuneLuckMeta } from "../games/FortuneLuck/meta";
import pancncksGoldRoutes from "../games/PancncksGold/routes";
import { pancncksGoldMeta } from "../games/PancncksGold/meta";
import rubberDuckRoutes from "../games/RubberDuck/routes";
import { rubberDuckMeta } from "../games/RubberDuck/meta";
import topDollarRoutes from "../games/TopDollar/routes";
import { topDollarMeta } from "../games/TopDollar/meta";
import gemsDeluxeRoutes from "../games/GemsDeluxe/routes";
import { gemsDeluxeMeta } from "../games/GemsDeluxe/meta";
import hexaKenoRoutes from "../games/HexaKeno/routes";
import { hexaKenoMeta } from "../games/HexaKeno/meta";
import superKenoBallsRoutes from "../games/SuperKenoBalls/routes";
import { superKenoBallsMeta } from "../games/SuperKenoBalls/meta";
import superNovaKenoRoutes from "../games/SuperNovaKeno/routes";
import { superNovaKenoMeta } from "../games/SuperNovaKeno/meta";
import zeusVsHadesRoutes from "../games/ZeusVsHades/routes";
import { zeusVsHadesMeta } from "../games/ZeusVsHades/meta";
import ultimateKenoRoutes from "../games/UltimateKeno/routes";
import { ultimateKenoMeta } from "../games/UltimateKeno/meta";
import gemTempleRoutes from "../games/GemTemple/routes";
import { gemTempleMeta } from "../games/GemTemple/meta";
import goldenDragonRoutes from "../games/GoldenDragon/routes";
import { goldenDragonMeta } from "../games/GoldenDragon/meta";
import hot7Routes from "../games/Hot7/routes";
import { hot7Meta } from "../games/Hot7/meta";
import milkyMoolahRoutes from "../games/MilkyMoolah/routes";
import { milkyMoolahMeta } from "../games/MilkyMoolah/meta";
import luckShamrockRoutes from "../games/LuckShamrock/routes";
import { luckShamrockMeta } from "../games/LuckShamrock/meta";
import lucky777Routes from "../games/Lucky777/routes";
import { lucky777Meta } from "../games/Lucky777/meta";
import tigerStrikeRoutes from "../games/TigerStrike/routes";
import { tigerStrikeMeta } from "../games/TigerStrike/meta";
import { holdForPlayer } from "../services/houseHold";

// Add each new game's meta + router here as it's built.
const games = [
  { meta: shamrockSpinMeta, router: shamrockSpinRoutes },
  { meta: cashMachineMeta, router: cashMachineRoutes },
  { meta: buffalo777Meta, router: buffalo777Routes },
  { meta: crazy777Meta, router: crazy777Routes },
  { meta: fiveXRewindMeta, router: fiveXRewindRoutes },
  { meta: sizzlingSevensMeta, router: sizzlingSevensRoutes },
  { meta: crystalCloverMeta, router: crystalCloverRoutes },
  { meta: fruity777Meta, router: fruity777Routes },
  { meta: mega10xPayMeta, router: mega10xPayRoutes },
  { meta: vegasHitsMeta, router: vegasHitsRoutes },
  { meta: lifeOfLuxuryMeta, router: lifeOfLuxuryRoutes },
  { meta: theFinerThingMeta, router: theFinerThingRoutes },
  { meta: president45Meta, router: president45Routes },
  { meta: crazy7Meta, router: crazy7Routes },
  { meta: goldBar7sMeta, router: goldBar7sRoutes },
  { meta: fortuneLuckMeta, router: fortuneLuckRoutes },
  { meta: pancncksGoldMeta, router: pancncksGoldRoutes },
  { meta: rubberDuckMeta, router: rubberDuckRoutes },
  { meta: topDollarMeta, router: topDollarRoutes },
  { meta: gemsDeluxeMeta, router: gemsDeluxeRoutes },
  { meta: hexaKenoMeta, router: hexaKenoRoutes },
  { meta: superKenoBallsMeta, router: superKenoBallsRoutes },
  { meta: superNovaKenoMeta, router: superNovaKenoRoutes },
  { meta: ultimateKenoMeta, router: ultimateKenoRoutes },
  { meta: zeusVsHadesMeta, router: zeusVsHadesRoutes },
  { meta: gemTempleMeta, router: gemTempleRoutes },
  { meta: goldenDragonMeta, router: goldenDragonRoutes },
  { meta: hot7Meta, router: hot7Routes },
  { meta: milkyMoolahMeta, router: milkyMoolahRoutes },
  { meta: luckShamrockMeta, router: luckShamrockRoutes },
  { meta: lucky777Meta, router: lucky777Routes },
  { meta: tigerStrikeMeta, router: tigerStrikeRoutes },
];

/** Every game's meta (id, name…) — e.g. for the dashboard's Game Hold page. */
export const GAME_METAS = games.map((g) => g.meta);

const router = Router();

router.get("/", (_req, res) => {
  res.json({ games: games.map((g) => g.meta) });
});

/** The admin-saved RTP config for a game (set from its admin RTP page), read by the game every
 * time it loads — before it finishes loading — so every player plays on it. { config: null }
 * until an admin has saved one; the game then keeps its built-in default. Read-only: saving is
 * admin-only (PUT /api/admin/rtp-config/:gameId). Registered before the per-game routers. */
/** The player's Vendor's house hold for this game: what they can still win, and the RTP % each bet
 * adds to it (services/houseHold.ts). The game draws its outcomes within it. */
router.get(
  "/:gameId/hold",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    if (!games.some((g) => g.meta.id === req.params.gameId)) return void res.status(404).json({ error: "Unknown game" });
    res.json(await holdForPlayer(req.userId!, req.params.gameId));
  })
);

router.get(
  "/:gameId/rtp-config",
  requireAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const { gameId } = req.params;
    if (!SERVER_RTP_CONFIG_GAMES.has(gameId)) {
      res.status(404).json({ error: "This game's RTP config isn't stored on the server" });
      return;
    }
    if (await isGameBlockedForPlayer(req.userId!, gameId)) {
      res.status(403).json({ error: "This game isn't available for your account", code: "GAME_BLOCKED" });
      return;
    }
    // The player's Vendor's own settings for the game when the admin gave it some, else the shared ones.
    const vendorId = await playerVendorId(req.userId!);
    const own = vendorId ? await VendorRtpConfig.findOne({ vendorId, gameId }).lean() : null;
    const doc = own ?? (await ClientRtpConfig.findOne({ gameId }).lean());
    // The table switched on: table 2 when the toggle is on (and it's saved), else table 1.
    const active = doc?.useAlt && doc.altConfig ? doc.altConfig : doc?.config ?? null;
    res.json({ config: active, updatedAt: doc?.updatedAt ?? null });
  })
);

/**
 * Spin reports carry the browser's own id for the spin (clientSpinId); the browser re-sends a
 * report that failed (frontEnd api/spinLogQueue.ts). A report already recorded is answered "ok"
 * without recording it again — so a retry can never count a spin (or move a balance) twice.
 *
 * A report whose bet the player's balance doesn't cover is refused (400, with the real balance)
 * before anything is recorded — not in the Game Hold, not in the history. The balance update itself
 * checks it again atomically (services/spinBalance.ts), for two reports arriving at once.
 */
const inProgress = new Set<string>();
router.post(
  "/:gameId/spin-log",
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const id = req.body?.clientSpinId;
    const hasId = typeof id === "string" && id.length >= 8 && id.length <= 80;
    if (hasId && (inProgress.has(id) || (await SpinLogReceipt.exists({ clientSpinId: id })))) {
      res.json({ ok: true, duplicate: true });
      return;
    }
    const userId = tokenUserId(req);
    const short = userId ? await balanceShortFor(userId, Number(req.body?.betAmount)) : null;
    if (short !== null) {
      res.status(400).json({ error: "Insufficient balance", balance: short });
      return;
    }
    if (!hasId) return next();
    inProgress.add(id);
    res.on("finish", () => {
      const userId = tokenUserId(req);
      if (res.statusCode < 400 && userId) {
        SpinLogReceipt.create({ clientSpinId: id, userId })
          .catch(() => {})
          .finally(() => inProgress.delete(id));
      } else {
        inProgress.delete(id);
      }
    });
    next();
  })
);

for (const game of games) {
  // A game the player's Vendor has switched off answers 403 (lobby card hidden too — see lobby).
  router.use(`/${game.meta.id}`, gameAccessGuard(game.meta.id), game.router);
}

export default router;

import { Router, Request, Response, NextFunction } from "express";
import { User } from "../../models/User";
import { requireAuth } from "../../middleware/requireAuth";
import { verifyToken } from "../../utils/jwt";
import { asyncHandler } from "../../utils/asyncHandler";
import { PlayError, nextOffer, playSpin, recoverPlay, startSpinReads, takeBonus, type EarlySpinReads } from "../../services/gameRounds";
import type { PlayEngine } from "./playEngine";

/** Every game whose results the server decides (their odds are prepared at startup). */
export const playEngines: PlayEngine[] = [];

/** The routes of a game whose results the server decides (services/gameRounds.ts). */
export function createPlayRoutes(engine: PlayEngine): Router {
  playEngines.push(engine);
  const router = Router();
  const route = (path: string, run: (req: Request, res: Response) => Promise<unknown>, ...before: Array<(req: Request, res: Response, next: NextFunction) => void>) =>
    router.post(
      path,
      ...before,
      requireAuth,
      asyncHandler(async (req: Request, res: Response) => {
        try {
          res.json(await run(req, res));
        } catch (err) {
          if (!(err instanceof PlayError)) throw err; // InsufficientBalanceError: answered in app.ts
          res.status(err.status).json({ error: err.message });
        }
      })
    );

  // a spin's reads start with the login check (services/gameRounds.ts → startSpinReads); a login
  // requireAuth then refuses just drops them
  const readEarly = (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    try {
      if (header?.startsWith("Bearer ")) {
        const { userId } = verifyToken(header.slice("Bearer ".length));
        res.locals.earlySpinReads = startSpinReads(engine, userId, req.body?.spinId);
      }
    } catch {
      /* not a valid login: requireAuth answers it */
    }
    next();
  };
  route(
    "/play",
    (req, res) => playSpin(engine, req.userId!, req.body ?? {}, (res.locals.earlySpinReads as EarlySpinReads | null | undefined) ?? null),
    readEarly
  );
  route("/bonus/next", (req) => nextOffer(engine, req.userId!, req.body?.bonusId, req.body?.from));
  route("/bonus/take", (req) => takeBonus(engine, req.userId!, req.body?.bonusId, req.body?.choice));
  route("/recover", (req) => recoverPlay(engine, req.userId!, req.body?.spinId));

  // The browser used to decide this game's results and report them here. Not accepted any more (a
  // report could claim any win): a page still open from before gets its real balance back.
  router.post(
    "/spin-log",
    requireAuth,
    asyncHandler(async (req: Request, res: Response) => {
      const user = await User.findById(req.userId).select("balance").lean();
      res.status(400).json({ error: "This game was updated. Please reload the page.", balance: user?.balance ?? 0 });
    })
  );
  return router;
}

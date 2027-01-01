import { createServer } from "http";
import { createApp } from "./app";
import { attachPlayerSocket } from "./realtime/playerSocket";
import { connectDb } from "./config/db";
import { env } from "./config/env";
import { startSessionSweeper } from "./games/TigerStrike/sessions";
import { startFastSpinSaving, startRoundSweeper, warmConfigs } from "./services/gameRounds";
import { playEngines } from "./games/shared/playRoutes";
import { startJackpotScheduler } from "./services/jackpot";
import { backfillSpinVendors } from "./services/vendorBackfill";
import { migrateFishGameToTigerStrike } from "./services/tigerStrikeRename";
import { closeOpenVisits } from "./services/gameVisits";
import { migrateViewPasswordsDefault } from "./services/staffPasswords";
import { backfillStartingBalances, backfillTransactions, migrateJackpotRecordsPermission, migrateTransactionsPermission } from "./services/transactions";

async function main() {
  await connectDb();
  // what was saved under Tiger Strike's old name moves to the new one (once) — before anything reads it
  await migrateFishGameToTigerStrike();
  // fast spins the server answered but hadn't saved when it stopped: saved before anything else runs
  await startFastSpinSaving();
  startSessionSweeper();
  startJackpotScheduler();
  startRoundSweeper();
  // Old spins get their player's Vendor (Vendor Pools) — in the background, never blocks startup.
  backfillSpinVendors().catch((err) => console.error("[vendor backfill] failed", err));
  // Transactions Report: old Add balance / Redeem rows, and the renamed permission — in the background.
  // ...then the starting balances (after the first, so an empty collection is still filled by it)
  backfillTransactions()
    .catch((err) => console.error("[transactions backfill] failed", err))
    .then(() => backfillStartingBalances())
    .catch((err) => console.error("[starting balances backfill] failed", err));
  migrateTransactionsPermission().catch((err) => console.error("[transactions permission] failed", err));
  // Jackpot Record: existing vendors / distributors get the new view permission — once
  migrateJackpotRecordsPermission().catch((err) => console.error("[jackpot records permission] failed", err));
  // View passwords (of their own accounts) on for the distributors / sub-distributors already there — once
  migrateViewPasswordsDefault().catch((err) => console.error("[view passwords] failed", err));
  const app = createApp();
  // the games' odds, fitted before the first spin (some take seconds: never while players wait)
  await warmConfigs(playEngines);
  const server = createServer(app);
  // Live Feed game visits cut by the restart: closed before any page reconnects (they reopen)
  await closeOpenVisits().catch((err) => console.error("[game visits] closing open visits failed", err));
  // one live connection per open page (balance, jackpot, lobby, maintenance…) — spins stay requests
  attachPlayerSocket(server);
  server.listen(env.port, () => {
    console.log(`[server] listening on port ${env.port}`);
  });
}

main().catch((err) => {
  console.error("[server] failed to start", err);
  process.exit(1);
});

import { createApp } from "./app";
import { connectDb } from "./config/db";
import { env } from "./config/env";
import { startSessionSweeper } from "./games/FishGame/sessions";
import { startJackpotScheduler } from "./services/jackpot";
import { backfillSpinVendors } from "./services/vendorBackfill";
import { backfillTransactions, migrateJackpotRecordsPermission, migrateTransactionsPermission } from "./services/transactions";

async function main() {
  await connectDb();
  startSessionSweeper();
  startJackpotScheduler();
  // Old spins get their player's Vendor (Vendor Pools) — in the background, never blocks startup.
  backfillSpinVendors().catch((err) => console.error("[vendor backfill] failed", err));
  // Transactions Report: old Add balance / Redeem rows, and the renamed permission — in the background.
  backfillTransactions().catch((err) => console.error("[transactions backfill] failed", err));
  migrateTransactionsPermission().catch((err) => console.error("[transactions permission] failed", err));
  // Jackpot Record: existing vendors / distributors get the new view permission — once
  migrateJackpotRecordsPermission().catch((err) => console.error("[jackpot records permission] failed", err));
  const app = createApp();
  app.listen(env.port, () => {
    console.log(`[server] listening on port ${env.port}`);
  });
}

main().catch((err) => {
  console.error("[server] failed to start", err);
  process.exit(1);
});

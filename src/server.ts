import { createApp } from "./app";
import { connectDb } from "./config/db";
import { env } from "./config/env";
import { startSessionSweeper } from "./games/FishGame/sessions";
import { startJackpotScheduler } from "./services/jackpot";
import { backfillSpinVendors } from "./services/vendorBackfill";

async function main() {
  await connectDb();
  startSessionSweeper();
  startJackpotScheduler();
  // Old spins get their player's Vendor (Vendor Pools) — in the background, never blocks startup.
  backfillSpinVendors().catch((err) => console.error("[vendor backfill] failed", err));
  const app = createApp();
  app.listen(env.port, () => {
    console.log(`[server] listening on port ${env.port}`);
  });
}

main().catch((err) => {
  console.error("[server] failed to start", err);
  process.exit(1);
});

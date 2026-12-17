import { createPlayRoutes } from "../shared/playRoutes";
import { vegasHitsEngine } from "./engine";

/** Results are decided here on the server (engine.ts); the browser only shows them. */
export default createPlayRoutes(vegasHitsEngine);

import { createPlayRoutes } from "../shared/playRoutes";
import { theFinerThingEngine } from "./engine";

/** Results are decided here on the server (engine.ts); the browser only shows them. */
export default createPlayRoutes(theFinerThingEngine);

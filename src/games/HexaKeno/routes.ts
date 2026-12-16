import { createPlayRoutes } from "../shared/playRoutes";
import { makeKenoEngine } from "../shared/kenoEngine";
import { hexaKenoMeta } from "./meta";

/** Draws are decided here on the server (shared/kenoEngine.ts); the browser only shows them. */
export default createPlayRoutes(makeKenoEngine(hexaKenoMeta.id));

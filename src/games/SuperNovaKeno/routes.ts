import { createPlayRoutes } from "../shared/playRoutes";
import { makeKenoEngine } from "../shared/kenoEngine";
import { superNovaKenoMeta } from "./meta";

/** Draws are decided here on the server (shared/kenoEngine.ts); the browser only shows them. */
export default createPlayRoutes(makeKenoEngine(superNovaKenoMeta.id));

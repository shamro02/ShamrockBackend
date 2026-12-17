import { createPlayRoutes } from "../shared/playRoutes";
import { goldBar7sEngine } from "./engine";

/** Results are decided here on the server (engine.ts); the browser only shows them. */
export default createPlayRoutes(goldBar7sEngine);

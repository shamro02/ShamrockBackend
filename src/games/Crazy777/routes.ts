import { createPlayRoutes } from "../shared/playRoutes";
import { crazy777Engine } from "./engine";

/** Results are decided here on the server (engine.ts); the browser only shows them. */
export default createPlayRoutes(crazy777Engine);

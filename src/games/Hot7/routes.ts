import { createPlayRoutes } from "../shared/playRoutes";
import { hot7Engine } from "./engine";

/** Results are decided here on the server (engine.ts); the browser only shows them. */
export default createPlayRoutes(hot7Engine);

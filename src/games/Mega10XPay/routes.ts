import { createPlayRoutes } from "../shared/playRoutes";
import { mega10xPayEngine } from "./engine";

/** Results are decided here on the server (engine.ts); the browser only shows them. */
export default createPlayRoutes(mega10xPayEngine);

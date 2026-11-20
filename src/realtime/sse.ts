import { Request, Response } from "express";
import { EventEmitter } from "events";

const PING_INTERVAL_MS = 20_000;
/** How long the browser waits before reconnecting after the stream drops. */
const RETRY_MS = 3_000;

/** Subscribes this response to the named events on bus and streams them as SSE until the client
 * disconnects. `allow` (optional) decides per event whether this client gets it — a Vendor only
 * gets events about its own players.
 *
 * Live server: nginx sits in front of Node and by default BUFFERS proxied responses — it would hold
 * the stream (headers included) until several KB pile up, so the dashboards only saw new spins after
 * a reload. `X-Accel-Buffering: no` turns that off for this response only, and `no-transform` stops
 * any proxy from compressing (= buffering) it. The opening comment line goes out at once, so the
 * browser sees the stream open immediately. */
export function registerSseClient(
  req: Request,
  res: Response,
  bus: EventEmitter,
  eventNames: string[],
  allow?: (payload: unknown) => boolean
): void {
  // a long-lived stream: no socket timeout, and small writes go out right away
  req.socket.setTimeout(0);
  req.socket.setNoDelay(true);
  req.socket.setKeepAlive(true);

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  res.write(`retry: ${RETRY_MS}\n: connected\n\n`);

  const listeners: Array<{ name: string; fn: (payload: unknown) => void }> = eventNames.map((name) => {
    const fn = (payload: unknown) => {
      if (allow && !allow(payload)) return;
      res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
    };
    bus.on(name, fn);
    return { name, fn };
  });

  const pingId = setInterval(() => {
    res.write(": ping\n\n");
  }, PING_INTERVAL_MS);

  req.on("close", () => {
    clearInterval(pingId);
    for (const { name, fn } of listeners) bus.off(name, fn);
  });
}

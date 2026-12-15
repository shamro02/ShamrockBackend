/** The Keno games share one RTP config document ("keno"), with each game's settings under its id. */
const KENO_GAMES = new Set(["hexa-keno", "super-keno-balls", "supernova-keno"]);
export const isKenoGame = (gameId: string): boolean => KENO_GAMES.has(gameId);

/** What a Keno game plays at when no target is saved for it — the same value as the games' own
 * default (frontEnd: DEFAULT_KENO_TARGET_RTP_PERCENT in src/games/shared/keno.ts). */
export const DEFAULT_KENO_RTP_PERCENT = 85;

/** Spin game id → the RTP config it plays on. */
export const rtpConfigIdOf = (gameId: string): string => (isKenoGame(gameId) ? "keno" : gameId);

/** One Keno game's target RTP % in the shared document. */
export function kenoTargetOf(doc: { config?: unknown } | null | undefined, gameId: string): number {
  const games = doc?.config as Record<string, { targetRtpPercent?: unknown } | undefined> | null | undefined;
  const t = games?.[gameId]?.targetRtpPercent;
  return typeof t === "number" && Number.isFinite(t) ? t : DEFAULT_KENO_RTP_PERCENT;
}

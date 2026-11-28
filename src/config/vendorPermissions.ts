/**
 * Every dashboard feature an admin can give a Vendor (dashboard → Vendor → Add Vendor). The same
 * keys are listed, with labels, in the frontend (admin/vendorPermissions.ts) — keep both in step.
 *
 * "site" permissions change the game for EVERY player on the site (all Vendors' players), not
 * just the Vendor's own.
 */
export const VENDOR_PERMISSION_KEYS = [
  // Dashboard
  "overview.view",
  // Players (the Vendor's own)
  "players.view",
  "players.create",
  "players.edit",
  "players.reset_password",
  "players.view_password",
  "players.disable",
  "players.delete",
  // Money
  "balance.add",
  "balance.remove",
  // Reports
  "earnings.view",
  "balance_report.view",
  "live_feed.view",
  // Game control (the Vendor's own players)
  "force_outcome.manage",
  // Messages to the Vendor's own players (home page megaphone)
  "announcements.manage",
  // Site-wide game & site settings (every player)
  "jackpot.manage",
  "lobby_games.manage",
  "rtp_control.manage",
  "general_rtp.manage",
  "game_rtp.manage",
  "fish_game.manage",
] as const;

export type VendorPermission = (typeof VENDOR_PERMISSION_KEYS)[number];

const KEYS = new Set<string>(VENDOR_PERMISSION_KEYS);

/**
 * The access every new Vendor starts with (the same as the "jhonsmith" Vendor's): the Overview,
 * managing its own players, and adding / removing their money. The admin can change it in the
 * Dashboard access popup, where these come pre-ticked (frontend admin/vendorPermissions.ts).
 */
export const DEFAULT_VENDOR_PERMISSIONS: VendorPermission[] = [
  "overview.view",
  "players.view",
  "players.create",
  "players.edit",
  "players.reset_password",
  "players.view_password",
  "players.disable",
  "players.delete",
  "balance.add",
  "balance.remove",
  "announcements.manage",
];

/** Known keys only, without duplicates, in the list's order — or null if anything is unknown.
 * Nothing sent (undefined / null) → the default access. */
export function cleanVendorPermissions(value: unknown): VendorPermission[] | null {
  if (value === undefined || value === null) return [...DEFAULT_VENDOR_PERMISSIONS];
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && KEYS.has(v))) return null;
  const wanted = new Set(value);
  return VENDOR_PERMISSION_KEYS.filter((k) => wanted.has(k));
}

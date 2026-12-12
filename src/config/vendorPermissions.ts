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
  "transactions.view",
  "live_feed.view",
  // Jackpot Record: who of its own players won which jackpot (view only — not the Jackpot settings)
  "jackpot_records.view",
  // Game control — Reward is Super Admin only now: never given to anyone (kept as a key so accounts
  // that still have it stored load without errors)
  "force_outcome.manage",
  // Distributors / sub-distributors: managing the accounts directly under them (a distributor its
  // sub-distributors, a sub-distributor its vendors)
  "accounts.create",
  "accounts.edit",
  "accounts.reset_password",
  "accounts.view_password",
  "accounts.disable",
  "accounts.delete",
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
 * managing its own players, adding / removing their money, announcements and the Jackpot Record. The admin can change it in the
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
  "jackpot_records.view",
];

/** Known keys only, without duplicates, in the list's order — or null if anything is unknown.
 * Nothing sent (undefined / null) → the default access. */
export function cleanVendorPermissions(value: unknown): VendorPermission[] | null {
  if (value === undefined || value === null) return [...DEFAULT_VENDOR_PERMISSIONS];
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && KEYS.has(v))) return null;
  const wanted = new Set(value);
  return VENDOR_PERMISSION_KEYS.filter((k) => wanted.has(k));
}

/** Site-wide settings (they change the game for every player): never given to a distributor or
 * sub-distributor — RTP and game settings stay with the Super Admin. */
export const SITE_PERMISSION_KEYS: VendorPermission[] = [
  "jackpot.manage",
  "lobby_games.manage",
  "rtp_control.manage",
  "general_rtp.manage",
  "game_rtp.manage",
  "fish_game.manage",
];

/**
 * What a new distributor / sub-distributor starts with when nothing is chosen: watching the vendors
 * and players below it (reports, Live Feed), plus everything a new vendor gets by default — an
 * account can only pass on what it has itself, so a sub-distributor needs these to give them to its
 * vendors. (Managing players stays the vendor's job — requireVendorAccess.)
 */
export const DEFAULT_PARTNER_PERMISSIONS: VendorPermission[] = VENDOR_PERMISSION_KEYS.filter(
  (k) =>
    DEFAULT_VENDOR_PERMISSIONS.includes(k) ||
    k === "earnings.view" ||
    k === "transactions.view" ||
    k === "live_feed.view" ||
    k.startsWith("accounts.")
);

/** Managing the accounts below: only distributors / sub-distributors (a vendor has none). */
export const ACCOUNT_PERMISSION_KEYS: VendorPermission[] = VENDOR_PERMISSION_KEYS.filter((k) => k.startsWith("accounts."));
/** Never given to anyone — Super Admin only. */
export const ADMIN_ONLY_PERMISSION_KEYS: VendorPermission[] = ["force_outcome.manage"];

/**
 * The permissions an account gets, from what was sent:
 *  - unknown keys → null (refused);
 *  - nothing sent → the default for its role;
 *  - a distributor / sub-distributor never gets the site-wide settings;
 *  - given by a distributor / sub-distributor (`giverPermissions`): only what the giver has itself.
 *    The Super Admin passes null (no limit).
 */
export function permissionsFor(
  value: unknown,
  role: "distributor" | "sub_distributor" | "vendor",
  giverPermissions: string[] | null
): VendorPermission[] | null {
  const partner = role !== "vendor";
  const cleaned = value === undefined || value === null ? [...(partner ? DEFAULT_PARTNER_PERMISSIONS : DEFAULT_VENDOR_PERMISSIONS)] : cleanVendorPermissions(value);
  if (!cleaned) return null;
  return cleaned.filter(
    (k) =>
      !ADMIN_ONLY_PERMISSION_KEYS.includes(k) &&
      !(partner && SITE_PERMISSION_KEYS.includes(k)) &&
      !(!partner && ACCOUNT_PERMISSION_KEYS.includes(k)) &&
      (giverPermissions === null || giverPermissions.includes(k))
  );
}

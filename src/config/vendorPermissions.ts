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
  // Hold Report (view only — not the Game Hold settings): a Vendor its own, a distributor /
  // sub-distributor the vendors under it. Only the Super Admin can give it
  "hold_report.view",
  // Game control — Reward is Super Admin only now: never given to anyone (kept as a key so accounts
  // that still have it stored load without errors)
  "force_outcome.manage",
  // Reward for the Vendor's own players, paid from its own reward money — only the Super Admin can give
  // it, and only to a vendor. A new key on purpose: force_outcome.manage may still be stored on old
  // accounts and must stay dead.
  "player_rewards.manage",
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
  "tiger_strike.manage",
] as const;

export type VendorPermission = (typeof VENDOR_PERMISSION_KEYS)[number];

const KEYS = new Set<string>(VENDOR_PERMISSION_KEYS);

/**
 * The access every new Vendor starts with: the Overview, managing its own players (not viewing
 * their passwords — Super Admin grant only), adding / removing their money, the Transactions Report and the
 * Jackpot Record. The parent can untick any of them in the Dashboard access popup, where these come
 * pre-ticked (frontend admin/vendorPermissions.ts).
 */
export const DEFAULT_VENDOR_PERMISSIONS: VendorPermission[] = [
  "overview.view",
  "players.view",
  "players.create",
  "players.edit",
  "players.reset_password",
  "players.disable",
  "players.delete",
  "balance.add",
  "balance.remove",
  "transactions.view",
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
  "tiger_strike.manage",
];

/** Managing the accounts below: only distributors / sub-distributors (a vendor has none). */
export const ACCOUNT_PERMISSION_KEYS: VendorPermission[] = VENDOR_PERMISSION_KEYS.filter((k) => k.startsWith("accounts."));
/** Never given to anyone — Super Admin only. */
export const ADMIN_ONLY_PERMISSION_KEYS: VendorPermission[] = ["force_outcome.manage"];
/** Only the Super Admin may tick these for an account — a distributor / sub-distributor never sees
 * or changes them: viewing passwords, Earnings, the Hold Report, Announcements and the site-wide settings. Never ticked by default. */
export const ADMIN_GRANT_ONLY_KEYS: VendorPermission[] = [
  "players.view_password",
  "accounts.view_password",
  "earnings.view",
  "hold_report.view",
  "announcements.manage",
  "player_rewards.manage",
  ...SITE_PERMISSION_KEYS,
];

/**
 * What each kind of account may ever hold (whoever gives it). Each role has its own list, so a
 * parent can give its child anything on the child's list without holding it itself:
 *  - vendor: its own players and their money, reports, announcements, site-wide settings;
 *  - distributor / sub-distributor: watching what's below (Overview, players list, reports) and
 *    managing the accounts directly under it — never player actions or money (the vendor's work).
 */
export const VENDOR_ALLOWED_KEYS: VendorPermission[] = VENDOR_PERMISSION_KEYS.filter(
  (k) => !ADMIN_ONLY_PERMISSION_KEYS.includes(k) && !ACCOUNT_PERMISSION_KEYS.includes(k)
);
export const PARTNER_ALLOWED_KEYS: VendorPermission[] = [
  "overview.view",
  "players.view",
  "earnings.view",
  "transactions.view",
  "live_feed.view",
  "jackpot_records.view",
  "hold_report.view",
  ...ACCOUNT_PERMISSION_KEYS,
];

/** Super-Admin-only keys a new distributor / sub-distributor still gets ON from the start (whoever
 * creates it): View passwords — of the accounts directly under it only (canManage / seesVendorPassword).
 * Only the Super Admin can switch it off again. */
export const PARTNER_ON_BY_DEFAULT_KEYS: VendorPermission[] = ["accounts.view_password"];

/** What a new distributor / sub-distributor starts with: everything on its list except what only
 * the Super Admin may grant (but PARTNER_ON_BY_DEFAULT_KEYS). The parent can untick what it may give. */
export const DEFAULT_PARTNER_PERMISSIONS: VendorPermission[] = PARTNER_ALLOWED_KEYS.filter(
  (k) => !ADMIN_GRANT_ONLY_KEYS.includes(k) || PARTNER_ON_BY_DEFAULT_KEYS.includes(k)
);

export type AccountRole = "distributor" | "sub_distributor" | "vendor";
export const allowedKeysFor = (role: AccountRole): VendorPermission[] => (role === "vendor" ? VENDOR_ALLOWED_KEYS : PARTNER_ALLOWED_KEYS);

/**
 * The permissions an account gets, from what was sent:
 *  - unknown keys → null (refused);
 *  - nothing sent → the default for its role;
 *  - only what the account's role may hold (allowedKeysFor) — whatever the giver holds itself;
 *  - given by a distributor / sub-distributor (`byAdmin` false): the Super-Admin-only keys
 *    (ADMIN_GRANT_ONLY_KEYS) can't be given or taken away — the account keeps the ones it has now
 *    (`current`), whatever was sent.
 */
export function permissionsFor(
  value: unknown,
  role: AccountRole,
  byAdmin: boolean,
  current: readonly string[] = []
): VendorPermission[] | null {
  const cleaned =
    value === undefined || value === null ? [...(role === "vendor" ? DEFAULT_VENDOR_PERMISSIONS : DEFAULT_PARTNER_PERMISSIONS)] : cleanVendorPermissions(value);
  if (!cleaned) return null;
  const allowed = allowedKeysFor(role);
  const wanted = new Set<string>(cleaned);
  if (!byAdmin) {
    for (const k of ADMIN_GRANT_ONLY_KEYS) {
      if (current.includes(k)) wanted.add(k);
      else wanted.delete(k);
    }
  }
  return allowed.filter((k) => wanted.has(k));
}

import { Schema, model, Document, Types } from "mongoose";
import { keyOfUserFilter, userBalanceChanges, watchSchema } from "../services/fastSpinWatch";

/**
 * user = player · admin = Super Admin (the dashboard) · the staff tree under the admin:
 * distributor → sub_distributor → vendor → player (middleware/requireStaff.ts).
 */
export type UserRole = "user" | "admin" | "distributor" | "sub_distributor" | "vendor";
export const USER_ROLES: UserRole[] = ["user", "admin", "distributor", "sub_distributor", "vendor"];

export interface IUser extends Document {
  _id: Types.ObjectId;
  email: string | null;
  username: string;
  passwordHash: string;
  /** AES-256-GCM ciphertext of the current plaintext password — lets admins view it on demand. */
  passwordEncrypted: string | null;
  balance: number;
  /** The last game rounds already paid into the balance (services/gameRounds.ts), moved together with
   * it in one update: a repeated payment of one of them changes nothing. */
  recentRounds?: string[];
  role: UserRole;
  /** Players: the Vendor they belong to (null = none). */
  vendorId: Types.ObjectId | null;
  /**
   * Staff tree: the account directly above (a sub-distributor's distributor, a vendor's
   * sub-distributor). Null for a distributor (directly under the admin) and for a vendor not placed
   * in the tree yet ("unassigned" — vendors from before the tree existed).
   */
  parentId: Types.ObjectId | null;
  /** Staff tree: every account above, top first (a vendor: [distributor, sub-distributor]). */
  ancestors: Types.ObjectId[];
  /** Vendors: the dashboard features the admin allowed (config/vendorPermissions.ts). */
  permissions: string[];
  /** Vendors: the balance the admin assigned this Vendor to hand out to its players
   * (services/vendorBalance.ts). Unset on Vendors created before it existed — reads as 0. */
  vendorBalance: number;
  /** Vendors: games the admin has switched off for this Vendor's players (game ids, e.g.
   * "crazy-7"). Empty = every game allowed — so a new game is on for everyone by default. */
  blockedGames: string[];
  /** Players: the games they marked as favourite (♥ on the home page cards), as game ids. */
  favoriteGames: string[];
  fullName: string | null;
  phone: string | null;
  /** Players: when they changed their own password (allowed once — after that their vendor resets
   * it). Null = they haven't yet. */
  playerPasswordChangedAt: Date | null;
  /** Profile picture (dashboard → Profile): a small image as a data URL (256×256, resized in the
   * browser before upload), or null. */
  avatar: string | null;
  disabled: boolean;
  deletedAt: Date | null;
  /** Players: when they last did something (services/playerIdle.ts — logged out after 5 idle minutes). */
  lastActiveAt?: Date | null;
  /** Vendors: logged out for inactivity — the next login must also enter the code shown
   * (services/captcha.ts). Cleared by that login. */
  idleLocked?: boolean;
  /** The account's one current login (a new login replaces it — the old device is logged out).
   * Null until the first login after this was added. */
  sessionId?: string | null;
  createdAt: Date;
  /** Daily bonus (see services/dailyBonus.ts): the hidden board of today's round while it's being
   * played (null when no round is open), the box indexes opened so far, and when the last round
   * finished (the next one opens 24h later). */
  dailyBonusBoard: DailyBonusBox[] | null;
  dailyBonusOpened: number[];
  dailyBonusLastClaimAt: Date | null;
  /** When the player last opened a daily bonus round (picked its first box). */
  dailyBonusLastOpenedAt: Date | null;
  /** How many daily bonus rounds the player has finished, and the total they've won from them
   * (each round is also saved in DailyBonusClaim). */
  dailyBonusClaimCount: number;
  dailyBonusTotalWon: number;
  /** A finished round waiting for the player to press COLLECT: nothing is paid (and the 24h wait
   * doesn't start) until then. Null when there's nothing to collect. */
  dailyBonusPending: DailyBonusPending | null;
}

export interface DailyBonusPending {
  pickedIndex: number;
  kind: DailyBonusKind;
  amount: number;
  retries: number;
  openedAt: Date;
  revealedAt: Date;
  board: DailyBonusBox[];
}

export type DailyBonusKind = "prize" | "empty" | "retry";
export interface DailyBonusBox {
  kind: DailyBonusKind;
  amount: number;
}

const userSchema = new Schema<IUser>({
  email: { type: String, default: null, lowercase: true, trim: true },
  username: { type: String, required: true, unique: true, trim: true },
  passwordHash: { type: String, required: true },
  passwordEncrypted: { type: String, default: null, select: false },
  balance: { type: Number, required: true, default: 0 },
  recentRounds: { type: [String], default: undefined, select: false },
  role: { type: String, enum: USER_ROLES, required: true, default: "user" },
  /** Players: the Vendor they belong to (null = none). */
  vendorId: { type: Schema.Types.ObjectId, ref: "User", default: null },
  parentId: { type: Schema.Types.ObjectId, ref: "User", default: null },
  ancestors: { type: [Schema.Types.ObjectId], default: [] },
  /** Vendors: the dashboard features the admin allowed (config/vendorPermissions.ts). */
  permissions: { type: [String], default: [] },
  blockedGames: { type: [String], default: [] },
  vendorBalance: { type: Number, default: 0 },
  favoriteGames: { type: [String], default: [] },
  fullName: { type: String, default: null, trim: true },
  phone: { type: String, default: null, trim: true },
  avatar: { type: String, default: null },
  disabled: { type: Boolean, required: true, default: false },
  deletedAt: { type: Date, default: null },
  lastActiveAt: { type: Date, default: null },
  idleLocked: { type: Boolean, default: false },
  sessionId: { type: String, default: null },
  playerPasswordChangedAt: { type: Date, default: null },
  createdAt: { type: Date, default: () => new Date() },
  dailyBonusBoard: {
    type: [{ _id: false, kind: { type: String, enum: ["prize", "empty", "retry"], required: true }, amount: { type: Number, required: true } }],
    default: null,
    select: false,
  },
  dailyBonusOpened: { type: [Number], default: [], select: false },
  dailyBonusLastClaimAt: { type: Date, default: null },
  dailyBonusLastOpenedAt: { type: Date, default: null },
  dailyBonusClaimCount: { type: Number, default: 0 },
  dailyBonusTotalWon: { type: Number, default: 0 },
  dailyBonusPending: {
    type: new Schema(
      {
        pickedIndex: { type: Number, required: true },
        kind: { type: String, enum: ["prize", "empty", "retry"], required: true },
        amount: { type: Number, required: true },
        retries: { type: Number, required: true },
        openedAt: { type: Date, required: true },
        revealedAt: { type: Date, required: true },
        board: [{ _id: false, kind: { type: String, required: true }, amount: { type: Number, required: true } }],
      },
      { _id: false }
    ),
    default: null,
    select: false,
  },
});

// Plain `unique: true, sparse: true` on the field would still collide once more than one
// document stores an explicit `null` (our schema defaults email/phone to null rather than
// leaving them unset) — sparse indexes only skip documents missing the field entirely, not
// ones where it's present-but-null. A partial index that only indexes real strings avoids that.
userSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: "string" } } });
userSchema.index({ phone: 1 }, { unique: true, partialFilterExpression: { phone: { $type: "string" } } });
// a Vendor's players
userSchema.index({ vendorId: 1 });
// the staff tree: everything under an account (ancestors) and its direct children (parentId)
userSchema.index({ ancestors: 1 });
userSchema.index({ parentId: 1 });

// fast spins keep players' balances in memory: other balance writes drop those copies (services/fastSpinWatch.ts)
watchSchema(userSchema, {
  area: "balance",
  keyOfFilter: keyOfUserFilter,
  keyOfDoc: (doc) => (doc._id ? String(doc._id) : null),
  changes: userBalanceChanges,
  docChanges: (doc) => !doc.isNew && doc.isModified("balance"),
  users: true,
});

export const User = model<IUser>("User", userSchema);

import { AsyncLocalStorage } from "async_hooks";
import type { Schema } from "mongoose";

/**
 * Keeps the memory copies of services/fastSpins.ts true: every write to a player's balance, a Vendor's
 * hold, or a player's rewards that does NOT come from a fast spin's own saving (an admin edit, a
 * withdrawal, the daily bonus, another game, a spin played the normal way…) is seen here, through the
 * models' middleware, so no route has to remember it:
 *
 *   before the write: the copy is dropped (so no fast spin uses it) and the write waits for the fast
 *                     spins already answered to be saved — it then works on the real, saved numbers;
 *   after the write:  the copy is dropped again; it's only read back from the database once nothing
 *                     else is writing (a "stamp" taken before the read must still be good after it).
 *
 * Writes of a fast spin's own saving run inside asFastSpinWrite: they change what the copy already shows.
 */

export type WatchArea = "balance" | "hold" | "extras";

const own = new AsyncLocalStorage<true>();

/** Runs a fast spin's own database writes (they don't drop the copies: the copies already show them). */
export const asFastSpinWrite = <T>(fn: () => Promise<T>): Promise<T> => own.run(true, fn);
/** Runs `fn` as an ordinary write again (from inside asFastSpinWrite). */
export const asOrdinaryWrite = <T>(fn: () => Promise<T>): Promise<T> => own.exit(fn);

class Area {
  /** Moves on with every write: a copy read before it is out of date. */
  gen = new Map<string, number>();
  allGen = 0;
  /** Writes in progress (key; "" = writes that may touch any key). */
  busy = new Map<string, number>();
  allBusy = 0;
  /** Fast spins answered but not saved yet. */
  pending = new Map<string, Set<Promise<unknown>>>();
  drops: Array<(key: string | null) => void> = [];

  stamp(key: string): string | null {
    if (this.allBusy > 0 || (this.busy.get(key) ?? 0) > 0) return null;
    return `${this.allGen}/${this.gen.get(key) ?? 0}`;
  }

  drop(key: string | null): void {
    if (key === null) this.allGen++;
    else this.gen.set(key, (this.gen.get(key) ?? 0) + 1);
    for (const fn of this.drops) fn(key);
  }

  saved(key: string | null): Promise<unknown> {
    const sets = key === null ? [...this.pending.values()] : [this.pending.get(key) ?? new Set()];
    return Promise.allSettled(sets.flatMap((s) => [...s]));
  }

  async begin(key: string | null): Promise<void> {
    if (key === null) this.allBusy++;
    else this.busy.set(key, (this.busy.get(key) ?? 0) + 1);
    this.drop(key);
    await this.saved(key);
  }

  end(key: string | null): void {
    if (key === null) this.allBusy = Math.max(0, this.allBusy - 1);
    else {
      const n = (this.busy.get(key) ?? 1) - 1;
      if (n > 0) this.busy.set(key, n);
      else this.busy.delete(key);
    }
    this.drop(key);
  }
}

const areas: Record<WatchArea, Area> = { balance: new Area(), hold: new Area(), extras: new Area() };

/** A copy of `key` read after this (null: something's writing it now — don't keep a copy). */
export function watchStamp(area: WatchArea, key: string): string | null {
  return areas[area].stamp(key);
}

/** Nothing was written to `key` since `stamp` was taken, and nothing's writing it now. */
export function stampStillGood(area: WatchArea, key: string, stamp: string | null): boolean {
  return stamp !== null && areas[area].stamp(key) === stamp;
}

/** `fn` is called with the key (null: every key) whenever a copy of it has to go. */
export function onDrop(area: WatchArea, fn: (key: string | null) => void): void {
  areas[area].drops.push(fn);
}

/** A fast spin's saving: writes to `key` from elsewhere wait for it. */
export function trackSaving(area: WatchArea, key: string, saving: Promise<unknown>): void {
  const a = areas[area];
  let set = a.pending.get(key);
  if (!set) a.pending.set(key, (set = new Set()));
  const s = set;
  s.add(saving);
  const done = () => {
    s.delete(saving);
    if (s.size === 0 && a.pending.get(key) === s) a.pending.delete(key);
  };
  saving.then(done, done);
}

/** Everything a user's record was written with: the login cache (middleware/requireAuth.ts) drops it. */
const userWriteListeners: Array<(userId: string | null) => void> = [];
export function onUserWrite(fn: (userId: string | null) => void): void {
  userWriteListeners.push(fn);
}

// --- The models' middleware ------------------------------------------------------------------------

const QUERY_WRITES = [
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "replaceOne",
  "findOneAndReplace",
  "deleteOne",
  "deleteMany",
  "findOneAndDelete",
] as const;

/** One id from a query filter's field, or null when it isn't one plain id. */
function idIn(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof (value as { toHexString?: unknown }).toHexString === "function") return String(value);
  return null;
}

interface WatchSpec {
  area: WatchArea;
  /** The key a write's filter is for (null: can't tell — all keys). */
  keyOfFilter(filter: Record<string, unknown>): string | null;
  keyOfDoc(doc: Record<string, unknown>): string | null;
  /** Whether a query write changes what the copy holds. */
  changes?(op: string, update: unknown): boolean;
  /** Whether a saved document changes what the copy holds. */
  docChanges?(doc: { isNew: boolean; isModified(path: string): boolean }): boolean;
  /** Users' records: the login cache hears of every write. */
  users?: boolean;
}

const MARK = Symbol("fastSpinWatch");
/** A fast spin's own write (asFastSpinWrite): nothing to drop, before or after it. */
const OWN = Symbol("fastSpinOwn");

export function watchSchema(typed: Schema<any>, spec: WatchSpec): void {
  const area = areas[spec.area];
  // the middleware's overloads don't take a list of query ops with these signatures
  const schema = typed as any;
  const ops = [...QUERY_WRITES];

  schema.pre(ops, async function (this: any) {
    if (own.getStore()) {
      this[OWN] = true;
      return;
    }
    const filter = (this.getFilter?.() ?? {}) as Record<string, unknown>;
    const key = spec.keyOfFilter(filter);
    if (spec.users) for (const fn of userWriteListeners) fn(key);
    if (spec.changes && !spec.changes(this.op, this.getUpdate?.())) return;
    this[MARK] = { key };
    await area.begin(key);
  });
  const after = function (this: any) {
    if (this[OWN]) return;
    const mark = this[MARK];
    if (spec.users) for (const fn of userWriteListeners) fn(mark?.key ?? spec.keyOfFilter((this.getFilter?.() ?? {}) as Record<string, unknown>));
    if (!mark) return;
    this[MARK] = undefined;
    area.end(mark.key);
  };
  schema.post(ops, function (this: any) {
    after.call(this);
  });
  schema.post(ops, function (this: any, err: unknown, _res: unknown, next: (err?: unknown) => void) {
    after.call(this);
    next(err);
  });

  schema.pre("save", async function (this: any) {
    if (own.getStore()) {
      this[OWN] = true;
      return;
    }
    const key = spec.keyOfDoc(this);
    if (spec.users) for (const fn of userWriteListeners) fn(key);
    if (spec.docChanges && !spec.docChanges(this)) return;
    this[MARK] = { key };
    await area.begin(key);
  });
  const afterSave = function (this: any) {
    if (this[OWN]) {
      this[OWN] = undefined;
      return;
    }
    const mark = this[MARK];
    if (spec.users) for (const fn of userWriteListeners) fn(spec.keyOfDoc(this));
    if (!mark) return;
    this[MARK] = undefined;
    area.end(mark.key);
  };
  schema.post("save", function (this: any) {
    afterSave.call(this);
  });
  schema.post("save", function (this: any, err: unknown, _doc: unknown, next: (err?: unknown) => void) {
    afterSave.call(this);
    next(err);
  });

  schema.pre("insertMany", async function () {
    if (own.getStore()) return;
    area.drop(null);
  });
}

/** A User write that changes money: the balance, or the user removed. */
export function userBalanceChanges(op: string, update: unknown): boolean {
  if (op.startsWith("delete") || op.endsWith("Delete") || op.includes("eplace")) return true;
  try {
    return JSON.stringify(update ?? {}).includes('"balance"');
  } catch {
    return true;
  }
}

export const keyOfUserFilter = (f: Record<string, unknown>): string | null => idIn(f._id);
export const keyOfUserIdFilter = (f: Record<string, unknown>): string | null => idIn(f.userId);
export const keyOfVendorFilter = (f: Record<string, unknown>): string | null => (typeof f.vendorKey === "string" ? f.vendorKey : null);

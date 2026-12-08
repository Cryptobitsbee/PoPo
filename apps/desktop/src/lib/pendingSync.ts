/**
 * pendingSync — changes that have not reached Firestore yet.
 *
 * Modes, snippets and dictionary entries are edited locally first and
 * written to Firestore in the background. A write can fail, never finish
 * (PoPo closed, offline), or not be attempted at all (signed out). Before
 * this record existed, the next cloud snapshot replaced the local list,
 * so those changes were silently lost and deleted items came back.
 *
 * Every local change is recorded here until Firestore confirms it. A
 * cloud snapshot is then merged as "cloud, with these changes on top",
 * and the changes are written again (`replayPending`).
 *
 * Each change belongs to an account (`owner`): the account whose data
 * PoPo is showing (`dataOwner`). Changes made before any sign-in have no
 * owner and are adopted by the first account that signs in. Changes of
 * another account stay here until that account signs in again, so one
 * account's data is never written into another's.
 *
 * Changes are keyed by account and item (`<owner>/<id>`), so two
 * accounts' changes to the same id (the factory `mode-auto`, say) are
 * both kept. Records from before that were keyed by id alone and are
 * re-keyed when read.
 *
 * Stored in localStorage as `popo:pending:<collection>`.
 */

export type SyncCollection = "modes" | "snippets" | "dictionary";

export interface PendingChange<T> {
  kind: "upsert" | "delete";
  /** The item's id. Missing in records from older builds (see `readPending`). */
  id?: string;
  /** The item, for upserts. */
  item?: T;
  /** The account the change belongs to; null before any sign-in. */
  owner: string | null;
  /** Increases on every change, so an older write's success cannot clear a newer change. */
  seq: number;
  /**
   * Recorded from data that existed before this record did. Only adds
   * the item when the cloud does not have it; never overwrites.
   */
  addOnly?: boolean;
}

/** Changes by `entryKey(owner, id)`. */
type Journal<T> = Record<string, PendingChange<T>>;

/** Firestore ids and Firebase uids never contain "/". */
function entryKey(owner: string | null, id: string): string {
  return `${owner ?? ""}/${id}`;
}

/** The item id of journal entry `k`. */
function itemId<T>(k: string, change: PendingChange<T>): string {
  return change.id ?? k.slice(k.indexOf("/") + 1);
}

const OWNER_KEY = "popo:data-owner";
const MIGRATED_KEY = "popo:pending-migrated";

function key(collection: SyncCollection): string {
  return `popo:pending:${collection}`;
}

function readJson<T>(name: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(name);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** False when the value could not be stored. */
function writeJson(name: string, value: unknown): boolean {
  try {
    localStorage.setItem(name, JSON.stringify(value));
    return true;
  } catch {
    // Quota / private mode: the change still applies locally.
    return false;
  }
}

export function readPending<T>(collection: SyncCollection): Journal<T> {
  const stored = readJson<Journal<T>>(key(collection), {});
  // Older builds keyed changes by item id alone.
  const journal: Journal<T> = {};
  for (const [k, change] of Object.entries(stored)) {
    const id = k.includes("/") ? itemId(k, change) : k;
    const next = entryKey(change.owner, id);
    const existing = journal[next];
    if (!existing || existing.seq < change.seq) journal[next] = { ...change, id };
  }
  return journal;
}

function writePending<T>(collection: SyncCollection, journal: Journal<T>): boolean {
  return writeJson(key(collection), journal);
}

let lastSeq = Date.now();
function nextSeq(): number {
  lastSeq = Math.max(lastSeq + 1, Date.now());
  return lastSeq;
}

// ─── Whose data this PC is showing ────────────────────────────────

/** The account whose modes, snippets and dictionary are on this PC, or null. */
export function dataOwner(): string | null {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}

export function setDataOwner(uid: string): void {
  try {
    localStorage.setItem(OWNER_KEY, uid);
  } catch {
    // ignore
  }
}

// ─── Recording changes ─────────────────────────────────────────────

/** Record a local change. Returns its sequence number. */
export function recordChange<T>(
  collection: SyncCollection,
  id: string,
  change: { kind: "upsert"; item: T } | { kind: "delete" },
): number {
  const journal = readPending<T>(collection);
  const seq = nextSeq();
  const owner = dataOwner();
  journal[entryKey(owner, id)] = { ...change, id, owner, seq };
  writePending(collection, journal);
  return seq;
}

/**
 * Firestore confirmed change `seq` for `id`: forget it, unless a newer
 * change replaced it. Sequence numbers are unique, so this finds the
 * change whichever account it belongs to.
 */
export function confirmChange(collection: SyncCollection, id: string, seq: number): void {
  const journal = readPending(collection);
  for (const [k, change] of Object.entries(journal)) {
    if (change.seq === seq && itemId(k, change) === id) {
      delete journal[k];
      writePending(collection, journal);
      return;
    }
  }
}

/** Give changes made before any sign-in to the account that just signed in. */
export function adoptUnowned(uid: string): void {
  for (const collection of ["modes", "snippets", "dictionary"] as const) {
    const journal = readPending(collection);
    let changed = false;
    for (const [k, change] of Object.entries(journal)) {
      if (change.owner !== null) continue;
      const id = itemId(k, change);
      delete journal[k];
      const target = entryKey(uid, id);
      // The account's own change wins when it is newer.
      if (!journal[target] || journal[target].seq < change.seq) {
        journal[target] = { ...change, id, owner: uid };
      }
      changed = true;
    }
    if (changed) writePending(collection, journal);
  }
}

/**
 * Once, on the first start of a build with this record: items that are on
 * this PC while signed out may never have reached the cloud (older builds
 * lost them on sign-in). Record them as add-only changes, so the next
 * sign-in keeps them without overwriting newer cloud copies.
 */
export function migrateSignedOutItems<T extends { id: string }>(
  collection: SyncCollection,
  items: T[],
): void {
  const done = readJson<Record<string, boolean>>(MIGRATED_KEY, {});
  if (done[collection]) return;
  const journal = readPending<T>(collection);
  const owner = dataOwner();
  for (const item of items) {
    const k = entryKey(owner, item.id);
    if (!journal[k]) {
      journal[k] = { kind: "upsert", id: item.id, item, owner, seq: nextSeq(), addOnly: true };
    }
  }
  // Marked done only once the record is stored; otherwise the next
  // sign-in could replace items that never reached the cloud.
  if (!writePending(collection, journal)) return;
  done[collection] = true;
  writeJson(MIGRATED_KEY, done);
}

/** Mark the migration done without recording anything (signed in: the cloud already has the items). */
export function skipMigration(collection: SyncCollection): void {
  const done = readJson<Record<string, boolean>>(MIGRATED_KEY, {});
  if (!done[collection]) {
    done[collection] = true;
    writeJson(MIGRATED_KEY, done);
  }
}

// ─── Applying a cloud snapshot ─────────────────────────────────────

/** The cloud list with `uid`'s unconfirmed changes applied on top. */
export function mergeWithPending<T extends { id: string }>(
  collection: SyncCollection,
  remote: T[],
  uid: string,
): T[] {
  const journal = readPending<T>(collection);
  const byId = new Map(remote.map((item) => [item.id, item]));
  for (const [k, change] of Object.entries(journal)) {
    if (change.owner !== uid) continue;
    const id = itemId(k, change);
    if (change.kind === "delete") {
      byId.delete(id);
    } else if (change.item && !(change.addOnly && byId.has(id))) {
      byId.set(id, change.item);
    }
  }
  // Keep the cloud order, then the items only this PC has.
  const ordered: T[] = [];
  for (const item of remote) {
    const merged = byId.get(item.id);
    if (merged) {
      ordered.push(merged);
      byId.delete(item.id);
    }
  }
  return [...ordered, ...byId.values()];
}

// ─── Sending changes ───────────────────────────────────────────────

/**
 * Changes being written right now, with when each write started, so a
 * snapshot cannot send one twice.
 */
const inFlight = new Map<string, number>();

/**
 * A write still unanswered after this long is treated as lost (offline,
 * or a request that never settles), so the next snapshot or sign-in can
 * send the change again. Writes are idempotent, so a late answer to the
 * first one does no harm.
 */
const STALLED_WRITE_MS = 60_000;

/**
 * Write one recorded change with `send`, then forget it once Firestore
 * confirms. Does nothing while the same change is already being written.
 */
export function sendChange(
  collection: SyncCollection,
  id: string,
  seq: number,
  send: () => Promise<void>,
): Promise<void> {
  const flightKey = `${collection}:${id}:${seq}`;
  const started = inFlight.get(flightKey);
  if (started !== undefined && Date.now() - started < STALLED_WRITE_MS) return Promise.resolve();
  const startedAt = Date.now();
  inFlight.set(flightKey, startedAt);
  return send()
    .then(() => confirmChange(collection, id, seq))
    .catch(() => {
      // Stays recorded; sent again on the next snapshot or sign-in.
    })
    .finally(() => {
      // A resend after a stall owns the entry now.
      if (inFlight.get(flightKey) === startedAt) inFlight.delete(flightKey);
    });
}

/**
 * Write `uid`'s unconfirmed changes to Firestore again. An add-only change
 * whose item the cloud already has is dropped without writing.
 */
export async function replayPending<T extends { id: string }>(
  collection: SyncCollection,
  uid: string,
  remoteIds: Set<string>,
  write: (item: T) => Promise<void>,
  remove: (id: string) => Promise<void>,
): Promise<void> {
  const journal = readPending<T>(collection);
  await Promise.all(
    Object.entries(journal).map(([k, change]) => {
      if (change.owner !== uid) return Promise.resolve();
      const id = itemId(k, change);
      if (change.kind === "delete") {
        return sendChange(collection, id, change.seq, () => remove(id));
      }
      if (change.addOnly && remoteIds.has(id)) {
        confirmChange(collection, id, change.seq);
        return Promise.resolve();
      }
      const item = change.item;
      if (!item) return Promise.resolve();
      return sendChange(collection, id, change.seq, () => write(item));
    }),
  );
}

/** Forget every recorded change and the data owner (account deletion). */
export function clearAllPending(): void {
  try {
    for (const collection of ["modes", "snippets", "dictionary"] as const) {
      localStorage.removeItem(key(collection));
    }
    localStorage.removeItem(OWNER_KEY);
  } catch {
    // ignore
  }
}

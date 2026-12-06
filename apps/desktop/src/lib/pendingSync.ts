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
 * Stored in localStorage as `popo:pending:<collection>`.
 */

export type SyncCollection = "modes" | "snippets" | "dictionary";

export interface PendingChange<T> {
  kind: "upsert" | "delete";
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

type Journal<T> = Record<string, PendingChange<T>>;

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

function writeJson(name: string, value: unknown): void {
  try {
    localStorage.setItem(name, JSON.stringify(value));
  } catch {
    // Quota / private mode: the change still applies locally.
  }
}

export function readPending<T>(collection: SyncCollection): Journal<T> {
  return readJson<Journal<T>>(key(collection), {});
}

function writePending<T>(collection: SyncCollection, journal: Journal<T>): void {
  writeJson(key(collection), journal);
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
  journal[id] = { ...change, owner: dataOwner(), seq };
  writePending(collection, journal);
  return seq;
}

/** Firestore confirmed change `seq` for `id`: forget it, unless a newer change replaced it. */
export function confirmChange(collection: SyncCollection, id: string, seq: number): void {
  const journal = readPending(collection);
  if (journal[id]?.seq === seq) {
    delete journal[id];
    writePending(collection, journal);
  }
}

/** Give changes made before any sign-in to the account that just signed in. */
export function adoptUnowned(uid: string): void {
  for (const collection of ["modes", "snippets", "dictionary"] as const) {
    const journal = readPending(collection);
    let changed = false;
    for (const change of Object.values(journal)) {
      if (change.owner === null) {
        change.owner = uid;
        changed = true;
      }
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
  for (const item of items) {
    if (!journal[item.id]) {
      journal[item.id] = { kind: "upsert", item, owner: dataOwner(), seq: nextSeq(), addOnly: true };
    }
  }
  writePending(collection, journal);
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
  for (const [id, change] of Object.entries(journal)) {
    if (change.owner !== uid) continue;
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

/** Changes being written right now, so a snapshot cannot send one twice. */
const inFlight = new Set<string>();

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
  if (inFlight.has(flightKey)) return Promise.resolve();
  inFlight.add(flightKey);
  return send()
    .then(() => confirmChange(collection, id, seq))
    .catch(() => {
      // Stays recorded; sent again on the next snapshot or sign-in.
    })
    .finally(() => inFlight.delete(flightKey));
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
    Object.entries(journal).map(([id, change]) => {
      if (change.owner !== uid) return Promise.resolve();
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

import { isFirebaseConfigured } from "./firebase";
import { dataOwner, recordChange, sendChange, type SyncCollection } from "./pendingSync";
import { useAuthStore } from "../store/authStore";
import { trackSync } from "../store/syncLogStore";

/**
 * Write a local change to Firestore, recording it first (lib/pendingSync)
 * so it is not lost if the write fails, never finishes, or the user is
 * signed out. Recorded changes are sent again on the next sign-in or
 * cloud snapshot.
 */

/** The signed-in account, if it is the one whose data is on this PC. */
function writableUid(): string | null {
  const { user, status, deleting } = useAuthStore.getState();
  if (deleting || status !== "signed-in" || !user?.uid) return null;
  return dataOwner() === user.uid ? user.uid : null;
}

export function syncUpsert<T extends { id: string }>(
  collection: SyncCollection,
  item: T,
  write: (uid: string, item: T) => Promise<void>,
): void {
  if (!isFirebaseConfigured) return;
  const seq = recordChange<T>(collection, item.id, { kind: "upsert", item });
  const uid = writableUid();
  if (!uid) return;
  void sendChange(collection, item.id, seq, () =>
    trackSync("write", `users/${uid}/${collection}/${item.id}`, () => write(uid, item)),
  );
}

export function syncRemove(
  collection: SyncCollection,
  id: string,
  remove: (uid: string, id: string) => Promise<void>,
): void {
  if (!isFirebaseConfigured) return;
  const seq = recordChange(collection, id, { kind: "delete" });
  const uid = writableUid();
  if (!uid) return;
  void sendChange(collection, id, seq, () =>
    trackSync("delete", `users/${uid}/${collection}/${id}`, () => remove(uid, id)),
  );
}

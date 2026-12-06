import { useEffect } from "react";
import type { Unsubscribe } from "firebase/firestore";
import { isFirebaseConfigured } from "../lib/firebase";
import {
  dataOwner,
  mergeWithPending,
  recordChange,
  replayPending,
  type SyncCollection,
} from "../lib/pendingSync";
import { useAuthStore } from "../store/authStore";
import { trackSync } from "../store/syncLogStore";

interface CollectionSyncOptions<T extends { id: string }> {
  collection: SyncCollection;
  subscribe: (uid: string, onItems: (items: T[]) => void) => Unsubscribe;
  write: (uid: string, item: T) => Promise<void>;
  remove: (uid: string, id: string) => Promise<void>;
  /** Replace the local list. Must not write to Firestore. */
  apply: (items: T[]) => void;
  /**
   * The items to give an account whose cloud list is empty on its first
   * snapshot (modes: this PC's modes). Undefined: keep the empty list.
   */
  seedEmptyAccount?: () => T[];
}

/**
 * Keep one local list in step with `users/{uid}/<collection>`.
 *
 * Each cloud snapshot becomes "the cloud, with this PC's unconfirmed
 * changes on top" (lib/pendingSync), and those changes are sent again.
 * Snapshots served from the local cache are skipped by the subscribe
 * functions, so starting offline cannot empty the list.
 */
export function useCollectionSync<T extends { id: string }>(
  options: CollectionSyncOptions<T>,
): void {
  const { collection, subscribe, write, remove, apply, seedEmptyAccount } = options;
  const uid = useAuthStore((s) => (s.status === "signed-in" ? (s.user?.uid ?? null) : null));

  useEffect(() => {
    if (!isFirebaseConfigured || !uid) return;
    let first = true;

    const unsubscribe = subscribe(uid, (remote) => {
      // Account deletion in progress, or this PC shows another account's
      // data (lib/accountData switches it before this runs).
      if (useAuthStore.getState().deleting || dataOwner() !== uid) return;

      if (first && remote.length === 0 && seedEmptyAccount) {
        for (const item of seedEmptyAccount()) {
          recordChange<T>(collection, item.id, { kind: "upsert", item });
        }
      }
      first = false;

      apply(mergeWithPending(collection, remote, uid));
      void replayPending<T>(
        collection,
        uid,
        new Set(remote.map((item) => item.id)),
        (item) => trackSync("write", `users/${uid}/${collection}/${item.id}`, () => write(uid, item)),
        (id) => trackSync("delete", `users/${uid}/${collection}/${id}`, () => remove(uid, id)),
      );
    });

    return () => unsubscribe();
    // The callbacks are module-level functions; uid drives the subscription.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid]);
}

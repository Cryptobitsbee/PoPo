import type { Mode } from "@popo/shared-types";
import { deleteMode, saveMode, subscribeToModes } from "../lib/firestore";
import { useModesStore } from "../store/modesStore";
import { useCollectionSync } from "./useCollectionSync";

/**
 * useModesSync — keep modes in step with `users/{uid}/modes` while
 * signed in.
 *
 *   - Live: a mode changed on another PC arrives here, instead of being
 *     overwritten later by this PC's older copy.
 *   - Each snapshot is merged with this PC's changes the cloud has not
 *     confirmed yet (hooks/useCollectionSync), so an edit made offline or
 *     signed out is kept and uploaded.
 *   - An account with no modes yet gets this PC's modes. After an account
 *     switch those are the factory modes (lib/accountData), so one
 *     account's modes are never copied into another.
 */
export function useModesSync() {
  useCollectionSync<Mode>({
    collection: "modes",
    subscribe: subscribeToModes,
    write: saveMode,
    remove: deleteMode,
    apply: (items) => useModesStore.getState().setAll(items),
    seedEmptyAccount: () => useModesStore.getState().modes,
  });
}

import type { DictionaryEntry } from "@popo/shared-types";
import {
  deleteDictionaryEntry,
  saveDictionaryEntry,
  subscribeToDictionary,
} from "../lib/firestore";
import { useDictionaryStore } from "../store/dictionaryStore";
import { useCollectionSync } from "./useCollectionSync";

/**
 * useDictionarySync — keep the dictionary in step with
 * `users/{uid}/dictionary` while signed in, merging this PC's changes
 * the cloud has not confirmed yet (hooks/useCollectionSync).
 */
export function useDictionarySync() {
  useCollectionSync<DictionaryEntry>({
    collection: "dictionary",
    subscribe: subscribeToDictionary,
    write: saveDictionaryEntry,
    remove: deleteDictionaryEntry,
    apply: (items) => useDictionaryStore.getState().setAll(items),
  });
}

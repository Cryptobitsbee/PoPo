import type { Snippet } from "@popo/shared-types";
import { deleteSnippet, saveSnippet, subscribeToSnippets } from "../lib/firestore";
import { useSnippetsStore } from "../store/snippetsStore";
import { useCollectionSync } from "./useCollectionSync";

/**
 * useSnippetsSync — keep snippets in step with `users/{uid}/snippets`
 * while signed in. Each cloud snapshot is merged with this PC's changes
 * that the cloud has not confirmed yet (hooks/useCollectionSync), so a
 * snippet added while signed out or offline is kept and uploaded.
 */
export function useSnippetsSync() {
  useCollectionSync<Snippet>({
    collection: "snippets",
    subscribe: subscribeToSnippets,
    write: saveSnippet,
    remove: deleteSnippet,
    apply: (items) => useSnippetsStore.getState().setAll(items),
  });
}

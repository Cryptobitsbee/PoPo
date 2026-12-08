import { isFirebaseConfigured } from "./firebase";
import {
  adoptUnowned,
  dataOwner,
  migrateSignedOutItems,
  setDataOwner,
  skipMigration,
} from "./pendingSync";
import { useSnippetsStore } from "../store/snippetsStore";
import { useDictionaryStore } from "../store/dictionaryStore";
import { isFactoryMode, useModesStore } from "../store/modesStore";
import { useVocabularyCandidatesStore } from "../store/vocabularyCandidatesStore";
import { useHistoryStore } from "../store/historyStore";
import { adoptUnsyncedSettings } from "../store/settingsStore";

/**
 * Run on every auth change, before the sync hooks see it (hooks/useAuth).
 *
 *   - Signed out: the cloud history leaves the screen (sessions kept on
 *     this PC stay). Modes, snippets and the dictionary stay, so PoPo
 *     keeps working offline; changes made now are recorded for the
 *     account they belong to.
 *   - Signed in, first account on this PC: it adopts the changes and
 *     the sessions made before any sign-in.
 *   - Signed in with a different account than the one whose data is on
 *     this PC: start from a clean slate, so that account's snippets,
 *     modes and dictionary are never shown under, or written into, this
 *     one. Its unconfirmed changes (settings included) stay recorded for
 *     its next sign-in.
 *
 * The data owner changes last. If a step before it fails, this PC still
 * names the previous account, so nothing of it is written into the new
 * one; the next sign-in tries again.
 */
export function prepareAccountData(uid: string | null): void {
  if (!isFirebaseConfigured) return;

  if (uid === null) {
    // Once per install: items on this PC while signed out may never have
    // reached the cloud (older builds lost them at the next sign-in).
    migrateSignedOutItems("snippets", useSnippetsStore.getState().snippets);
    migrateSignedOutItems("dictionary", useDictionaryStore.getState().entries);
    migrateSignedOutItems(
      "modes",
      useModesStore.getState().modes.filter((mode) => !isFactoryMode(mode.id)),
    );
    useHistoryStore.getState().setRemote([]);
    return;
  }

  // Signed in: the cloud already holds what this PC shows.
  skipMigration("snippets");
  skipMigration("dictionary");
  skipMigration("modes");

  const previous = dataOwner();
  if (previous === uid) return;
  if (previous === null) {
    adoptUnowned(uid);
    adoptUnsyncedSettings(uid);
    setDataOwner(uid);
    useHistoryStore.getState().adoptUnowned(uid);
    return;
  }

  useSnippetsStore.getState().reset();
  useDictionaryStore.getState().reset();
  useModesStore.getState().resetLocal();
  useVocabularyCandidatesStore.getState().reset();
  setDataOwner(uid);
  // After the owner changes: History shows only the owner's local sessions.
  useHistoryStore.getState().setRemote([]);
}

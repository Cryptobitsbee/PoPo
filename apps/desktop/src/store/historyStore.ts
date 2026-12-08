import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import type { Session } from "@popo/shared-types";
import { dataOwner } from "../lib/pendingSync";
import { useAuthStore } from "./authStore";

/**
 * historyStore — the sessions History, Stats and Export show.
 *
 * Two sources, merged into `sessions` (newest first, one row per id):
 *
 *   - `remote`: the signed-in account's sessions from Firestore
 *     (hooks/useHistorySync). Cleared on sign-out.
 *   - `local`: sessions kept on this PC (commands/sessions.rs): dictated
 *     with "Keep sessions local" on (`upload: false`), or waiting for
 *     their upload (`upload: true`, hooks/useSessionSave), which for a
 *     session dictated signed out is the next sign-in of its account.
 *     These survive restarts; before, they lived only in memory and
 *     vanished.
 *
 * A session in both shows the cloud copy. Local recording paths are kept
 * in `audioPaths`, because a cloud snapshot replaces `remote` and would
 * drop a path patched onto it, and the cloud copy never has one. They
 * are read from the audio folder at startup (`setAudioPaths`), so an
 * uploaded session keeps its local playback after a restart.
 */

/** A session kept on this PC. */
export interface LocalSessionEntry {
  session: Session;
  /** The account it belongs to; null when dictated before any sign-in. */
  owner: string | null;
  /** True while it waits to be uploaded to `owner`'s history. */
  upload: boolean;
}

interface HistoryStore {
  sessions: Session[];
  remote: Session[];
  local: Record<string, LocalSessionEntry>;
  audioPaths: Record<string, string>;
  /** True once the cloud list (or, signed out, the local list) has loaded. */
  hydrated: boolean;
  /** How many of the newest cloud sessions History loads. */
  remoteLimit: number;
  /** Load the next page of older cloud sessions. */
  loadOlder: () => void;

  /** Replace the cloud list (a Firestore snapshot, or [] on sign-out). */
  setRemote: (sessions: Session[]) => void;
  /**
   * The local list read from disk (startup). Entries added or changed
   * since the read started are newer and stay.
   */
  setLocal: (entries: LocalSessionEntry[]) => void;
  /** Recording paths found on disk (startup). Paths known in memory win. */
  setAudioPaths: (paths: Record<string, string>) => void;
  /**
   * Give sessions dictated before any sign-in to the account that just
   * signed in first (lib/accountData), so they upload to it. Waits for
   * the local list when it has not loaded yet.
   */
  adoptUnowned: (uid: string) => void;
  /** Keep a new session on this PC (saved to disk). */
  addLocal: (entry: LocalSessionEntry) => void;
  /** Stop keeping a session locally, for example once it is uploaded. */
  forgetLocal: (id: string) => void;
  /** Delete a session from this PC's list and disk (not from the cloud). */
  deleteSession: (id: string) => void;
  updateSession: (id: string, patch: Partial<Session>) => void;
  /** Empty everything in memory (account deletion). */
  clearAll: () => void;
}

/** Cloud sessions History loads at a time. */
export const HISTORY_PAGE = 200;

function merge(
  remote: Session[],
  local: Record<string, LocalSessionEntry>,
  audioPaths: Record<string, string>,
): Session[] {
  const byId = new Map<string, Session>();
  for (const session of remote) if (!byId.has(session.id)) byId.set(session.id, session);
  // Sessions from before any sign-in, or of the account whose data this
  // PC shows. Another account's stay on disk for its next sign-in.
  const owner = dataOwner();
  for (const entry of Object.values(local)) {
    if (entry.owner !== null && entry.owner !== owner) continue;
    if (!byId.has(entry.session.id)) byId.set(entry.session.id, entry.session);
  }
  return [...byId.values()]
    .map((session) => {
      const path = session.audioStoragePath ?? audioPaths[session.id];
      return path && !session.audioStoragePath ? { ...session, audioStoragePath: path } : session;
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** How many times "Delete all my data" emptied the store. */
let clears = 0;

/** Compare before and after an async read: a changed count means the
 *  data was deleted meanwhile, and the read must not be committed. */
export function historyClears(): number {
  return clears;
}

/** Resolves false when the entry could not be written. */
function saveToDisk(entry: LocalSessionEntry): Promise<boolean> {
  // "Delete all my data" removes the folder; a write landing after that
  // (a recording's path arriving late, say) would bring the session back.
  if (useAuthStore.getState().deleting) return Promise.resolve(true);
  return invoke("cmd_local_sessions_save", { entry }).then(
    () => true,
    (error) => {
      // eslint-disable-next-line no-console
      console.warn("[popo] could not keep the session on this PC:", error);
      return false;
    },
  );
}

/**
 * The account still adopting this PC's unowned sessions. Set when the
 * first account signs in and cleared once every adopted entry is on
 * disk, so an entry whose save failed is adopted again at the next
 * start instead of staying unowned (and never uploaded) for good.
 */
const ADOPT_KEY = "popo:history-adopting";

function readAdopting(): string | null {
  try {
    return localStorage.getItem(ADOPT_KEY);
  } catch {
    return null;
  }
}

function writeAdopting(uid: string | null): void {
  try {
    if (uid) localStorage.setItem(ADOPT_KEY, uid);
    else localStorage.removeItem(ADOPT_KEY);
  } catch {
    /* private mode: adoption is retried only while this window lives */
  }
}

function deleteFromDisk(id: string): void {
  invoke("cmd_local_sessions_delete", { id }).catch((error) => {
    // eslint-disable-next-line no-console
    console.warn("[popo] could not delete the local session:", error);
  });
}

export const useHistoryStore = create<HistoryStore>((set, get) => {
  // Set by `setLocal`. Before it, the disk list is not in memory yet.
  let localLoaded = false;
  let adoptWhenLoaded: string | null = null;
  // Removed before the disk list arrived; a read started earlier can
  // still hold them.
  const goneBeforeLoad = new Set<string>();

  /** `local` with every unowned entry given to `uid`, saved to disk. */
  const adopted = (local: Record<string, LocalSessionEntry>, uid: string) => {
    const next = { ...local };
    const saves: Promise<boolean>[] = [];
    for (const [id, entry] of Object.entries(next)) {
      if (entry.owner !== null) continue;
      next[id] = { ...entry, owner: uid };
      saves.push(saveToDisk(next[id]));
    }
    // Done only once the disk list was read and every save landed.
    if (localLoaded) {
      void Promise.all(saves).then((results) => {
        if (results.every(Boolean) && readAdopting() === uid) writeAdopting(null);
      });
    }
    return next;
  };

  const commit = (patch: Partial<Pick<HistoryStore, "remote" | "local" | "audioPaths" | "hydrated">>) => {
    const next = { ...get(), ...patch };
    set({ ...patch, sessions: merge(next.remote, next.local, next.audioPaths) });
  };

  return {
    sessions: [],
    remote: [],
    local: {},
    audioPaths: {},
    hydrated: false,
    remoteLimit: HISTORY_PAGE,

    loadOlder: () => set({ remoteLimit: get().remoteLimit + HISTORY_PAGE }),

    setRemote: (sessions) => commit({ remote: sessions, hydrated: true }),

    setLocal: (entries) => {
      let local: Record<string, LocalSessionEntry> = {};
      for (const entry of entries) {
        const id = entry?.session?.id;
        if (id && !goneBeforeLoad.has(id)) local[id] = entry;
      }
      goneBeforeLoad.clear();
      // A dictation saved while the list loaded is not in `entries`.
      local = { ...local, ...get().local };
      localLoaded = true;
      const adopting = adoptWhenLoaded ?? readAdopting();
      if (adopting) {
        local = adopted(local, adopting);
        adoptWhenLoaded = null;
      }
      commit({ local });
    },

    setAudioPaths: (paths) => commit({ audioPaths: { ...paths, ...get().audioPaths } }),

    adoptUnowned: (uid) => {
      writeAdopting(uid);
      if (!localLoaded) adoptWhenLoaded = uid;
      // Entries already in memory now; the rest when the list loads.
      commit({ local: adopted(get().local, uid) });
    },

    addLocal: (entry) => {
      saveToDisk(entry);
      commit({ local: { ...get().local, [entry.session.id]: entry } });
    },

    forgetLocal: (id) => {
      if (!get().local[id]) return;
      if (!localLoaded) goneBeforeLoad.add(id);
      deleteFromDisk(id);
      const local = { ...get().local };
      delete local[id];
      commit({ local });
    },

    deleteSession: (id) => {
      if (!localLoaded) goneBeforeLoad.add(id);
      deleteFromDisk(id);
      const local = { ...get().local };
      delete local[id];
      const audioPaths = { ...get().audioPaths };
      delete audioPaths[id];
      commit({ remote: get().remote.filter((s) => s.id !== id), local, audioPaths });
    },

    updateSession: (id, patch) => {
      const state = get();
      const remote = state.remote.map((s) => (s.id === id ? { ...s, ...patch } : s));
      const local = { ...state.local };
      const entry = local[id];
      if (entry) {
        local[id] = { ...entry, session: { ...entry.session, ...patch } };
        saveToDisk(local[id]);
      }
      const audioPaths = patch.audioStoragePath
        ? { ...state.audioPaths, [id]: patch.audioStoragePath }
        : state.audioPaths;
      commit({ remote, local, audioPaths });
    },

    clearAll: () => {
      clears += 1;
      set({
        sessions: [],
        remote: [],
        local: {},
        audioPaths: {},
        hydrated: true,
        remoteLimit: HISTORY_PAGE,
      });
    },
  };
});

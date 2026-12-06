import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import type { Session } from "@popo/shared-types";
import { dataOwner } from "../lib/pendingSync";

/**
 * historyStore — the sessions History, Stats and Export show.
 *
 * Two sources, merged into `sessions` (newest first, one row per id):
 *
 *   - `remote`: the signed-in account's sessions from Firestore
 *     (hooks/useHistorySync). Cleared on sign-out.
 *   - `local`: sessions kept on this PC (commands/sessions.rs), because
 *     they were dictated signed out or with "Keep sessions local" on
 *     (`upload: false`), or are waiting for their first upload
 *     (`upload: true`, hooks/useSessionSave). These survive restarts;
 *     before, they lived only in memory and vanished.
 *
 * A session in both shows the cloud copy. Local recording paths are kept
 * in `audioPaths`, because a cloud snapshot replaces `remote` and would
 * drop a path patched onto it.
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
  /** Replace the local list (startup). */
  setLocal: (entries: LocalSessionEntry[]) => void;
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

function saveToDisk(entry: LocalSessionEntry): void {
  invoke("cmd_local_sessions_save", { entry }).catch((error) => {
    // eslint-disable-next-line no-console
    console.warn("[popo] could not keep the session on this PC:", error);
  });
}

function deleteFromDisk(id: string): void {
  invoke("cmd_local_sessions_delete", { id }).catch((error) => {
    // eslint-disable-next-line no-console
    console.warn("[popo] could not delete the local session:", error);
  });
}

export const useHistoryStore = create<HistoryStore>((set, get) => {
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
      const local: Record<string, LocalSessionEntry> = {};
      for (const entry of entries) {
        if (entry?.session?.id) local[entry.session.id] = entry;
      }
      commit({ local });
    },

    addLocal: (entry) => {
      saveToDisk(entry);
      commit({ local: { ...get().local, [entry.session.id]: entry } });
    },

    forgetLocal: (id) => {
      if (!get().local[id]) return;
      deleteFromDisk(id);
      const local = { ...get().local };
      delete local[id];
      commit({ local });
    },

    deleteSession: (id) => {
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

    clearAll: () =>
      set({
        sessions: [],
        remote: [],
        local: {},
        audioPaths: {},
        hydrated: true,
        remoteLimit: HISTORY_PAGE,
      }),
  };
});

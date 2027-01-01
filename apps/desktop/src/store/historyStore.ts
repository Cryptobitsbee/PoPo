import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import type { Session } from "@popo/shared-types";

/**
 * historyStore — the sessions History, Stats and Export show.
 *
 * Every session is kept on this PC (commands/sessions.rs), one JSON file
 * per session, and read back at startup (hooks/useHistorySync). New
 * dictations arrive from hooks/useSessionSave.
 *
 * Recording paths are kept in `audioPaths`, read from the audio folder at
 * startup (`setAudioPaths`), because a session saved before its recording
 * was encoded does not hold the path in its file.
 */

/**
 * A session as stored on disk. Files written by older builds also hold
 * `owner` and `upload` fields; they are ignored.
 */
export interface LocalSessionEntry {
  session: Session;
}

interface HistoryStore {
  sessions: Session[];
  local: Record<string, Session>;
  audioPaths: Record<string, string>;
  /** True once the list on disk has loaded. */
  hydrated: boolean;

  /**
   * The list read from disk (startup). Sessions added or changed since
   * the read started are newer and stay.
   */
  setLocal: (entries: LocalSessionEntry[]) => void;
  /** Recording paths found on disk (startup). Paths known in memory win. */
  setAudioPaths: (paths: Record<string, string>) => void;
  /** Keep a new session (saved to disk). */
  addSession: (session: Session) => void;
  /** Delete a session from the list and from disk. */
  deleteSession: (id: string) => void;
  updateSession: (id: string, patch: Partial<Session>) => void;
  /** Empty the list in memory ("Delete all my data on this PC"). */
  clearAll: () => void;
}

function merge(local: Record<string, Session>, audioPaths: Record<string, string>): Session[] {
  return Object.values(local)
    .map((session) => {
      const path = audioPaths[session.id];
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

function saveToDisk(session: Session): void {
  const entry: LocalSessionEntry = { session };
  invoke("cmd_local_sessions_save", { entry }).catch((error) => {
    // eslint-disable-next-line no-console
    console.warn("[popo] could not keep the session on this PC:", error);
  });
}

function deleteFromDisk(id: string): void {
  invoke("cmd_local_sessions_delete", { id }).catch((error) => {
    // eslint-disable-next-line no-console
    console.warn("[popo] could not delete the session:", error);
  });
}

export const useHistoryStore = create<HistoryStore>((set, get) => {
  // Set by `setLocal`. Before it, the disk list is not in memory yet.
  let localLoaded = false;
  // Removed before the disk list arrived; a read started earlier can
  // still hold them.
  const goneBeforeLoad = new Set<string>();

  const commit = (patch: Partial<Pick<HistoryStore, "local" | "audioPaths" | "hydrated">>) => {
    const next = { ...get(), ...patch };
    set({ ...patch, sessions: merge(next.local, next.audioPaths) });
  };

  return {
    sessions: [],
    local: {},
    audioPaths: {},
    hydrated: false,

    setLocal: (entries) => {
      const local: Record<string, Session> = {};
      for (const entry of entries) {
        const session = entry?.session;
        if (session?.id && !goneBeforeLoad.has(session.id)) local[session.id] = session;
      }
      goneBeforeLoad.clear();
      localLoaded = true;
      // A dictation saved while the list loaded is not in `entries`.
      commit({ local: { ...local, ...get().local }, hydrated: true });
    },

    setAudioPaths: (paths) => commit({ audioPaths: { ...paths, ...get().audioPaths } }),

    addSession: (session) => {
      saveToDisk(session);
      commit({ local: { ...get().local, [session.id]: session } });
    },

    deleteSession: (id) => {
      if (!localLoaded) goneBeforeLoad.add(id);
      deleteFromDisk(id);
      const local = { ...get().local };
      delete local[id];
      const audioPaths = { ...get().audioPaths };
      delete audioPaths[id];
      commit({ local, audioPaths });
    },

    updateSession: (id, patch) => {
      const state = get();
      const local = { ...state.local };
      const session = local[id];
      if (session) {
        local[id] = { ...session, ...patch };
        saveToDisk(local[id]);
      }
      const audioPaths = patch.audioStoragePath
        ? { ...state.audioPaths, [id]: patch.audioStoragePath }
        : state.audioPaths;
      commit({ local, audioPaths });
    },

    clearAll: () => {
      clears += 1;
      set({ sessions: [], local: {}, audioPaths: {}, hydrated: true });
    },
  };
});

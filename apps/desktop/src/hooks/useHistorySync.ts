import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { historyClears, useHistoryStore, type LocalSessionEntry } from "../store/historyStore";

/**
 * useHistorySync — fill History at startup with the sessions kept on
 * this PC (commands/sessions.rs) and where their recordings are.
 */
export function useHistorySync() {
  useEffect(() => {
    let cancelled = false;
    void loadHistoryFromDisk(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, []);
}

/**
 * Read the sessions and recording paths on disk into historyStore.
 * Also used after "Delete all my data" fails, to show what is left.
 */
export async function loadHistoryFromDisk(cancelled: () => boolean = () => false): Promise<void> {
  const clearsBefore = historyClears();
  const [paths, entries] = await Promise.all([loadLocalAudioPaths(), loadLocalSessions()]);
  // "Delete all my data" ran while this read was out: its result is the
  // deleted list and must not come back.
  if (cancelled() || historyClears() !== clearsBefore) return;
  useHistoryStore.getState().setAudioPaths(paths);
  useHistoryStore.getState().setLocal(entries);
}

async function loadLocalSessions(): Promise<LocalSessionEntry[]> {
  try {
    return await invoke<LocalSessionEntry[]>("cmd_local_sessions_list");
  } catch {
    return []; // outside Tauri, or the folder cannot be read
  }
}

/** Where each session's recording is on this PC, by session id. */
async function loadLocalAudioPaths(): Promise<Record<string, string>> {
  try {
    return await invoke<Record<string, string>>("cmd_local_audio_paths");
  } catch {
    return {}; // outside Tauri, or no recordings saved
  }
}

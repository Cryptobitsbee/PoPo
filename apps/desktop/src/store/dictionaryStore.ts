import { create } from "zustand";
import type { DictionaryEntry } from "@popo/shared-types";
import {
  saveDictionaryEntry as firestoreSaveEntry,
  deleteDictionaryEntry as firestoreDeleteEntry,
} from "../lib/firestore";
import { syncRemove, syncUpsert } from "../lib/syncWrites";

/**
 * dictionaryStore - custom vocabulary for the transcription engine.
 *
 * Use cases:
 *   - Proper nouns (your name, colleagues' names, Indian place names)
 *   - Technical jargon (framework names, API names, acronyms)
 *   - Brand names the model mis-transcribes
 *
 * The frontend pushes the current list to Rust via `cmd_set_dictionary`
 * whenever it changes. Rust sends it as `customVocabulary` in the setup
 * message of each Gemini 3.5 Transcribe Live socket, capped at 1000
 * terms. Setup is immutable, so a change applies from the next
 * dictation, never mid-recording.
 *
 * Entries can also be added from History by vocabulary learning
 * (ROADMAP #10) after the user corrects the same word repeatedly.
 */

const STORAGE_KEY = "popo:dictionary";

interface DictionaryState {
  entries: DictionaryEntry[];
  hydrated: boolean;

  upsert: (entry: DictionaryEntry) => void;
  remove: (id: string) => void;
  setAll: (entries: DictionaryEntry[]) => void;
  reset: () => void;
}

function loadFromStorage(): DictionaryEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as DictionaryEntry[];
  } catch {
    return [];
  }
}

function persistToStorage(entries: DictionaryEntry[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    /* quota / private mode — ignore */
  }
}

// Every change is recorded until Firestore confirms it (lib/pendingSync).
function syncSave(entry: DictionaryEntry) {
  syncUpsert("dictionary", entry, firestoreSaveEntry);
}

function syncDelete(id: string) {
  syncRemove("dictionary", id, firestoreDeleteEntry);
}

export const useDictionaryStore = create<DictionaryState>((set, get) => ({
  entries: loadFromStorage(),
  hydrated: true,

  upsert: (entry) => {
    const existing = get().entries.findIndex((e) => e.id === entry.id);
    const next =
      existing >= 0
        ? get().entries.map((e) => (e.id === entry.id ? entry : e))
        : [...get().entries, entry];
    set({ entries: next });
    persistToStorage(next);
    syncSave(entry);
  },

  remove: (id) => {
    const next = get().entries.filter((e) => e.id !== id);
    set({ entries: next });
    persistToStorage(next);
    syncDelete(id);
  },

  setAll: (entries) => {
    const seen = new Set<string>();
    const deduped = entries.filter((e) => {
      if (seen.has(e.id)) return false;
      seen.add(e.id);
      return true;
    });
    set({ entries: deduped });
    persistToStorage(deduped);
  },

  reset: () => {
    set({ entries: [] });
    persistToStorage([]);
  },
}));

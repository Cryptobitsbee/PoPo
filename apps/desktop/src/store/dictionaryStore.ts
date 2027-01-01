import { create } from "zustand";
import type { DictionaryEntry } from "@popo/shared-types";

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
  },

  remove: (id) => {
    const next = get().entries.filter((e) => e.id !== id);
    set({ entries: next });
    persistToStorage(next);
  },

  reset: () => {
    set({ entries: [] });
    persistToStorage([]);
  },
}));

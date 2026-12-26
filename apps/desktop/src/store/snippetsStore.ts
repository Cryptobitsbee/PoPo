import { create } from "zustand";
import type { Snippet } from "@popo/shared-types";

/**
 * snippetsStore — user-defined text-expansion shortcuts.
 *
 * Kept in memory and in localStorage on this PC, like modesStore.
 *
 * Expansion engine lives in Rust (`hotkey::expand_snippets`). Frontend
 * pushes the current snippet list to Rust via `cmd_set_snippets`
 * whenever it changes (see `useApplySettingsToRust`).
 */

const STORAGE_KEY = "popo:snippets";

interface SnippetsState {
  snippets: Snippet[];
  /** True once localStorage has been read once (on first get/mutation). */
  hydrated: boolean;

  upsert: (snippet: Snippet) => void;
  remove: (id: string) => void;
  /**
   * Increment a snippet's usageCount. Called from Rust (via a Tauri
   * event we'll wire in a later polish) OR manually from the UI on
   * successful expansion.
   */
  incrementUsage: (id: string) => void;
  reset: () => void;
}

// ── localStorage helpers ────────────────────────────────────────────

function loadFromStorage(): Snippet[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as Snippet[];
  } catch {
    return [];
  }
}

function persistToStorage(snippets: Snippet[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snippets));
  } catch {
    /* quota / private mode — ignore */
  }
}

// ── Store ──────────────────────────────────────────────────────────

export const useSnippetsStore = create<SnippetsState>((set, get) => ({
  snippets: loadFromStorage(),
  hydrated: true,

  upsert: (snippet) => {
    const existing = get().snippets.findIndex((s) => s.id === snippet.id);
    const next =
      existing >= 0
        ? get().snippets.map((s) => (s.id === snippet.id ? snippet : s))
        : [...get().snippets, snippet];
    set({ snippets: next });
    persistToStorage(next);
  },

  remove: (id) => {
    const next = get().snippets.filter((s) => s.id !== id);
    set({ snippets: next });
    persistToStorage(next);
  },

  incrementUsage: (id) => {
    const existing = get().snippets.find((s) => s.id === id);
    if (!existing) return;
    const updated: Snippet = {
      ...existing,
      usageCount: (existing.usageCount ?? 0) + 1,
      updatedAt: Date.now(),
    };
    const next = get().snippets.map((s) => (s.id === id ? updated : s));
    set({ snippets: next });
    persistToStorage(next);
  },

  reset: () => {
    set({ snippets: [] });
    persistToStorage([]);
  },
}));

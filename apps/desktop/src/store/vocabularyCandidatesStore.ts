import { create } from "zustand";
import type { Correction } from "../lib/vocab-learning";

/**
 * vocabularyCandidatesStore — words the user keeps correcting (ROADMAP #10).
 *
 * Each candidate is a corrected spelling and the distinct sessions it was
 * corrected in. Once the same correction has been made in
 * `SUGGEST_AFTER_SESSIONS` different recordings, the UI offers to add it
 * to the Dictionary.
 *
 * Counting SESSIONS, not occurrences: one transcript that says a name
 * five times, corrected once, is one piece of evidence, not five. And
 * re-editing the same session never inflates the count.
 *
 * Local only, persisted in localStorage. The roadmap spec proposed a
 * Firestore collection; that would need a `firestore.rules` change, an
 * owner redeploy, and a new cloud-deletion path, for a counter whose
 * useful outcome (the Dictionary entry) already syncs. Not worth it.
 * Cleared by Delete all my data along with the rest of localStorage.
 */

const STORAGE_KEY = "popo:vocab-candidates";

/** Distinct recordings with the same correction before suggesting it. */
export const SUGGEST_AFTER_SESSIONS = 3;

/** Bounds so the store cannot grow without limit. */
const MAX_CANDIDATES = 300;
const MAX_SESSIONS_PER_CANDIDATE = 20;
const MAX_MISSPELLINGS = 5;

export type CandidateResolution = "added" | "dismissed";

export interface VocabularyCandidate {
  /** Corrected spelling, in the casing the user last typed. */
  term: string;
  /** Distinct "before" spellings seen, most recent last. */
  misspellings: string[];
  /** Distinct session ids the correction was made in. */
  sessionIds: string[];
  firstSeenAt: number;
  lastSeenAt: number;
  /** `null` until the user adds or dismisses it. */
  resolved: CandidateResolution | null;
}

interface State {
  /** Keyed by lowercase term. */
  candidates: Record<string, VocabularyCandidate>;
  /**
   * Record one saved edit. Returns the candidates that just reached the
   * suggestion threshold or are past it and still unresolved, so the
   * caller can prompt. Terms in `known` (already in the Dictionary,
   * lowercase) are ignored.
   */
  record: (
    corrections: Correction[],
    sessionId: string,
    known: Set<string>,
    now?: number,
  ) => VocabularyCandidate[];
  resolve: (term: string, resolution: CandidateResolution) => void;
  reset: () => void;
}

function load(): Record<string, VocabularyCandidate> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, VocabularyCandidate>)
      : {};
  } catch {
    return {};
  }
}

function persist(candidates: Record<string, VocabularyCandidate>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(candidates));
  } catch {
    /* quota / private mode: learning is best-effort */
  }
}

/** Drop the oldest single-sighting, unresolved candidates past the cap. */
function prune(
  candidates: Record<string, VocabularyCandidate>,
): Record<string, VocabularyCandidate> {
  const keys = Object.keys(candidates);
  if (keys.length <= MAX_CANDIDATES) return candidates;
  const evictable = keys
    .filter((k) => candidates[k].resolved === null)
    .sort((a, b) => candidates[a].lastSeenAt - candidates[b].lastSeenAt);
  const next = { ...candidates };
  for (const key of evictable) {
    if (Object.keys(next).length <= MAX_CANDIDATES) break;
    delete next[key];
  }
  return next;
}

/** Pending suggestions: past the threshold and not yet acted on. */
export function isSuggestion(candidate: VocabularyCandidate): boolean {
  return (
    candidate.resolved === null &&
    candidate.sessionIds.length >= SUGGEST_AFTER_SESSIONS
  );
}

export const useVocabularyCandidatesStore = create<State>((set, get) => ({
  candidates: load(),

  record: (corrections, sessionId, known, now = Date.now()) => {
    if (corrections.length === 0) return [];
    const next = { ...get().candidates };
    const ready: VocabularyCandidate[] = [];

    for (const { from, to } of corrections) {
      const key = to.toLowerCase();
      if (known.has(key)) continue;

      const prev = next[key];
      if (prev?.resolved) continue;

      const sessionIds = prev?.sessionIds ?? [];
      const misspellings = prev?.misspellings ?? [];
      const candidate: VocabularyCandidate = {
        term: to,
        misspellings: misspellings.includes(from)
          ? misspellings
          : [...misspellings, from].slice(-MAX_MISSPELLINGS),
        sessionIds: sessionIds.includes(sessionId)
          ? sessionIds
          : [...sessionIds, sessionId].slice(-MAX_SESSIONS_PER_CANDIDATE),
        firstSeenAt: prev?.firstSeenAt ?? now,
        lastSeenAt: now,
        resolved: null,
      };
      next[key] = candidate;
      if (isSuggestion(candidate)) ready.push(candidate);
    }

    const pruned = prune(next);
    set({ candidates: pruned });
    persist(pruned);
    return ready;
  },

  resolve: (term, resolution) => {
    const key = term.toLowerCase();
    const prev = get().candidates[key];
    if (!prev) return;
    const next = { ...get().candidates, [key]: { ...prev, resolved: resolution } };
    set({ candidates: next });
    persist(next);
  },

  reset: () => {
    set({ candidates: {} });
    persist({});
  },
}));

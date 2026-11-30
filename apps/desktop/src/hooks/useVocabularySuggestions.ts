import { useMemo } from "react";
import { useDictionaryStore } from "../store/dictionaryStore";
import {
  isSuggestion,
  useVocabularyCandidatesStore,
  type VocabularyCandidate,
} from "../store/vocabularyCandidatesStore";

/** Matches DictionaryPage: Google accepts up to 1000 terms. */
const MAX_DICTIONARY_ENTRIES = 1000;

/**
 * useVocabularySuggestions — pending Dictionary suggestions and the two
 * actions on them (ROADMAP #10).
 *
 * `pending` excludes anything already in the Dictionary, so a term the
 * user added by hand since stops being suggested without being marked
 * resolved.
 */
export function useVocabularySuggestions() {
  const candidates = useVocabularyCandidatesStore((s) => s.candidates);
  const resolve = useVocabularyCandidatesStore((s) => s.resolve);
  const entries = useDictionaryStore((s) => s.entries);
  const upsert = useDictionaryStore((s) => s.upsert);

  const known = useMemo(
    () => new Set(entries.map((e) => e.phrase.trim().toLowerCase())),
    [entries],
  );

  const pending = useMemo(
    () =>
      Object.values(candidates)
        .filter((c) => isSuggestion(c) && !known.has(c.term.toLowerCase()))
        .sort((a, b) => b.lastSeenAt - a.lastSeenAt),
    [candidates, known],
  );

  const atCap = entries.length >= MAX_DICTIONARY_ENTRIES;

  const add = (candidate: VocabularyCandidate) => {
    if (!known.has(candidate.term.toLowerCase()) && !atCap) {
      const now = Date.now();
      upsert({ id: `dict-${now}`, phrase: candidate.term, createdAt: now });
    }
    resolve(candidate.term, "added");
  };

  const dismiss = (candidate: VocabularyCandidate) => {
    resolve(candidate.term, "dismissed");
  };

  return { pending, known, atCap, add, dismiss };
}

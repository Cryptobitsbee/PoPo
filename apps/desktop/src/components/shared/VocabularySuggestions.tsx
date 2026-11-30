import { BookOpenText } from "@phosphor-icons/react";
import type { VocabularyCandidate } from "../../store/vocabularyCandidatesStore";
import Button from "./Button";

/**
 * VocabularySuggestions — "add this word to the Dictionary?" (ROADMAP #10).
 *
 * Shown in two places: right after saving a transcript edit in History,
 * where the user's attention already is, and in a "Suggested" section on
 * the Dictionary page, so a suggestion ignored in the moment is not lost.
 *
 * Not a timed toast. The roadmap spec asked for a 10-second toast; a
 * prompt that disappears on its own is hard to act on with a keyboard or
 * a screen reader, and dismissing it by accident would lose it. This
 * stays until the user acts or moves on.
 */

export interface VocabularySuggestionsProps {
  candidates: VocabularyCandidate[];
  onAdd: (candidate: VocabularyCandidate) => void;
  onDismiss: (candidate: VocabularyCandidate) => void;
  /** Disables Add when the Dictionary is full. */
  addDisabled?: boolean;
}

function describe(candidate: VocabularyCandidate): string {
  const before = candidate.misspellings[candidate.misspellings.length - 1];
  const count = candidate.sessionIds.length;
  return before
    ? `You've corrected "${before}" to "${candidate.term}" in ${count} recordings.`
    : `You've corrected this to "${candidate.term}" in ${count} recordings.`;
}

export default function VocabularySuggestions({
  candidates,
  onAdd,
  onDismiss,
  addDisabled,
}: VocabularySuggestionsProps) {
  if (candidates.length === 0) return null;

  return (
    <ul
      aria-label="Dictionary suggestions"
      style={{
        listStyle: "none",
        margin: 0,
        padding: 0,
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
        borderRadius: "var(--radius-card)",
      }}
    >
      {candidates.map((candidate, index) => (
        <li
          key={candidate.term.toLowerCase()}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--sp-4)",
            padding: "var(--sp-3) var(--sp-4)",
            borderTop: index === 0 ? "none" : "1px solid var(--border-faint)",
          }}
        >
          <BookOpenText
            size={14}
            weight="regular"
            style={{ flexShrink: 0, color: "var(--text-secondary)" }}
          />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontFamily: "var(--font-pixel-line)",
                fontSize: "var(--text-sm)",
                color: "var(--text-primary)",
              }}
            >
              Add "{candidate.term}" to your Dictionary?
            </div>
            <div
              style={{
                marginTop: 2,
                fontFamily: "var(--font-pixel-line)",
                fontSize: "var(--text-xs)",
                lineHeight: 1.5,
                color: "var(--text-secondary)",
              }}
            >
              {describe(candidate)} Dictionary words are recognised more
              reliably.
            </div>
          </div>
          <Button
            variant="subtle"
            onClick={() => onAdd(candidate)}
            disabled={addDisabled}
          >
            Add
          </Button>
          <Button variant="ghost" onClick={() => onDismiss(candidate)}>
            Don't suggest
          </Button>
        </li>
      ))}
    </ul>
  );
}

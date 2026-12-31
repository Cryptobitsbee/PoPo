import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Plus, Trash, Star } from "@phosphor-icons/react";
import type { DictionaryEntry } from "@popo/shared-types";
import { useDictionaryStore } from "../store/dictionaryStore";
import PageShell from "../components/layout/PageShell";
import Button from "../components/shared/Button";
import Input from "../components/shared/Input";
import FieldError from "../components/shared/FieldError";
import VocabularySuggestions from "../components/shared/VocabularySuggestions";
import { useVocabularySuggestions } from "../hooks/useVocabularySuggestions";
import { useFocusWithin } from "../hooks/useFocusWithin";

/**
 * DictionaryPage - custom vocabulary hints for Gemini 3.5 Transcribe Live.
 *
 * Flow: the user adds phrases the model often mis-transcribes (names,
 * place names, technical terms). The Rust side attaches them as
 * `customVocabulary` on every transcription session, biasing the
 * acoustic model toward those words.
 *
 * UX: dead-simple add/list/delete. No modal, no fancy fields.
 * Unlike the old PhraseSet adaptation, this applies even when the
 * language is set to Auto-detect, so there is no longer any reason to
 * disable it.
 */

const MAX_ENTRIES = 1000; // Google accepts up to 1000 terms

export default function DictionaryPage() {
  const entries = useDictionaryStore((s) => s.entries);
  const upsert = useDictionaryStore((s) => s.upsert);
  const remove = useDictionaryStore((s) => s.remove);
  const suggestions = useVocabularySuggestions();

  const [input, setInput] = useState("");
  // The entry just removed, for Undo. Kept until the next add, remove
  // or undo, never on a timer.
  const [removed, setRemoved] = useState<DictionaryEntry | null>(null);

  // Pinned first → newest createdAt first within each pinned/unpinned
  // group. (Session 49 — feature #17.) Pinning lets the user keep
  // their most-critical phrases at the top of long dictionaries
  // regardless of when they were added.
  const sorted = useMemo(
    () =>
      [...entries].sort((a, b) => {
        const aPinned = a.pinned ? 1 : 0;
        const bPinned = b.pinned ? 1 : 0;
        if (aPinned !== bPinned) return bPinned - aPinned;
        return b.createdAt - a.createdAt;
      }),
    [entries],
  );

  const atCap = entries.length >= MAX_ENTRIES;
  const duplicate = entries.some(
    (e) => e.phrase.toLowerCase() === input.trim().toLowerCase(),
  );

  // Validated on Add, not by disabling the button. A duplicate is named
  // while typing; an empty Add says what is missing. Either way the field
  // carries the message (aria-describedby) and takes focus, after the
  // message renders so it is read with the field. Enter in the field
  // moves no focus, so the message is also in a polite status region.
  const inputRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [emptyTried, setEmptyTried] = useState(false);
  const fieldError =
    duplicate && input.trim()
      ? "This phrase is already in your dictionary."
      : emptyTried
        ? "Type a word or phrase to add."
        : null;

  const add = () => {
    if (atCap) return;
    if (!input.trim() || duplicate) {
      setEmptyTried(!input.trim());
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
    const now = Date.now();
    upsert({
      id: `dict-${now}`,
      phrase: input.trim(),
      createdAt: now,
    });
    setInput("");
    setRemoved(null);
  };

  // Removing a chip removes the focused button with it. Focus goes to the
  // Undo that replaces it, and Undo hands it back to the restored chip,
  // so a keyboard user is never dropped at the top of the page.
  const undoRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<"undo" | string | null>(null);
  useEffect(() => {
    const target = focusAfter.current;
    if (!target) return;
    focusAfter.current = null;
    if (target === "undo") {
      undoRef.current?.querySelector<HTMLElement>("button")?.focus();
    } else {
      listRef.current
        ?.querySelector<HTMLElement>(
          `[data-entry-id="${CSS.escape(target)}"] button:last-of-type`,
        )
        ?.focus();
    }
  }, [removed, entries]);

  const handleKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      add();
    }
  };

  return (
    <PageShell
      maxWidth={1040}
      header={
        <>
      <h1
        style={{
          margin: 0,
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-xl)",
          fontWeight: 500,
          lineHeight: 1.1,
          color: "var(--text-primary)",
        }}
      >
        Dictionary
      </h1>

      <p
        style={{
          marginTop: "var(--sp-3)",
          marginBottom: "var(--sp-8)",
          fontFamily: "var(--font-pixel-line)",
          fontSize: "var(--text-xs)",
          lineHeight: 1.55,
          color: "var(--text-secondary)",
          maxWidth: 620,
        }}
      >
        Words or short phrases the model should recognise exactly. Good for names
        (Aarav, Bengaluru), technical terms (Kubernetes, ReactJS), or any word
        you've seen mis-transcribed. Up to {MAX_ENTRIES.toLocaleString()} entries.
      </p>
        </>
      }
    >

      {/* Learned suggestions (ROADMAP #10). Renders nothing when empty. */}
      {suggestions.pending.length > 0 && (
        <section style={{ marginBottom: "var(--sp-6)" }}>
          <div
            style={{
              marginBottom: "var(--sp-3)",
              fontFamily: "var(--font-pixel-grid)",
              fontSize: "var(--text-xs)",
              color: "var(--text-ghost)",
              textTransform: "uppercase",
              letterSpacing: "0.04em",
            }}
          >
            Suggested from your corrections
          </div>
          <VocabularySuggestions
            candidates={suggestions.pending}
            onAdd={suggestions.add}
            onDismiss={suggestions.dismiss}
            addDisabled={suggestions.atCap}
          />
        </section>
      )}

      {/* Input row. Top-aligned, so an error under the field leaves the
          button where it is. */}
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          gap: "var(--sp-3)",
          marginBottom: "var(--sp-6)",
        }}
      >
        <div style={{ flex: 1 }}>
          <Input
            ref={inputRef}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setEmptyTried(false);
            }}
            onKeyDown={handleKey}
            aria-label="Word or phrase to add"
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? errorId : undefined}
            placeholder="e.g. Bengaluru"
            disabled={atCap}
          />
          <div role="status">
            {fieldError && <FieldError id={errorId}>{fieldError}</FieldError>}
          </div>
        </div>
        {/* Disabled only at the cap, which the text below explains. */}
        <Button
          variant="primary"
          iconLeft={<Plus size={14} weight="regular" />}
          onClick={add}
          disabled={atCap}
        >
          Add
        </Button>
      </div>

      {/* Rendered empty from the start so reaching the cap is announced. */}
      <div role="status">
        {atCap && (
          <p
            style={{
              margin: "0 0 var(--sp-4)",
              fontFamily: "var(--font-pixel-line)",
              fontSize: "var(--text-xs)",
              color: "var(--accent-error-text)",
            }}
          >
            You've reached the limit of {MAX_ENTRIES.toLocaleString()} entries.
            Remove one to add another.
          </p>
        )}
      </div>

      {/* Undo for the last removal. The status region itself is always
          rendered (never display:none, which would take it out of the
          accessibility tree), so the message is announced each time.
          Once another add fills the freed slot, restoring would pass the
          limit, so Undo gives way to why it is gone. */}
      <div ref={undoRef} role="status">
        {removed && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "var(--sp-3)",
              marginBottom: "var(--sp-4)",
              fontFamily: "var(--font-pixel-line)",
              fontSize: "var(--text-xs)",
              color: "var(--text-secondary)",
            }}
          >
            <span>
              Removed "{removed.phrase}".
              {atCap && " It can't be restored while the dictionary is full."}
            </span>
            {!atCap && (
              <Button
                variant="ghost"
                onClick={() => {
                  upsert(removed);
                  focusAfter.current = removed.id;
                  setRemoved(null);
                }}
                style={{ height: 24, padding: "0 8px" }}
              >
                Undo
              </Button>
            )}
          </div>
        )}
      </div>

      {/* List */}
      {sorted.length === 0 ? (
        <EmptyState />
      ) : (
        <div
          ref={listRef}
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "var(--sp-2)",
          }}
        >
          {sorted.map((entry) => (
            <PhraseChip
              key={entry.id}
              entry={entry}
              onDelete={() => {
                remove(entry.id);
                focusAfter.current = "undo";
                setRemoved(entry);
              }}
              onTogglePin={() => upsert({ ...entry, pinned: !entry.pinned })}
            />
          ))}
        </div>
      )}

      {/* Footer count */}
      {sorted.length > 0 && (
        <p
          style={{
            marginTop: "var(--sp-8)",
            fontFamily: "var(--font-pixel-grid)",
            fontSize: "var(--text-xs)",
            // Session 54: ghost → secondary so "N phrases" is
            // readable. ghost was disappearing on dark backgrounds.
            color: "var(--text-secondary)",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {sorted.length} {sorted.length === 1 ? "phrase" : "phrases"}
        </p>
      )}
    </PageShell>
  );
}

// ── Phrase chip ─────────────────────────────────────────────────────

function PhraseChip({
  entry,
  onDelete,
  onTogglePin,
}: {
  entry: DictionaryEntry;
  onDelete: () => void;
  onTogglePin: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focusWithin, focusHandlers] = useFocusWithin();
  const isPinned = !!entry.pinned;
  // Always in the tab order; drawn when pinned, hovered or focused, so a
  // keyboard user can pin a new entry too.
  const showPin = isPinned || hovered || focusWithin;
  return (
    <span
      data-entry-id={entry.id}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      {...focusHandlers}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 2,
        // Slightly tighter left padding when pinned to leave room
        // for the filled star icon being slightly heavier visually.
        padding: isPinned ? "6px 4px 6px 8px" : "6px 4px 6px 12px",
        background: hovered ? "var(--bg-high)" : "var(--bg-elevated)",
        border: `1px solid ${
          isPinned ? "var(--border-default)" : "var(--border-subtle)"
        }`,
        borderRadius: "var(--radius-button)",
        fontFamily: "var(--font-pixel-line)",
        fontSize: "var(--text-sm)",
        color: "var(--text-primary)",
        transition: "background-color 120ms ease, border-color 120ms ease",
      }}
    >
      {/* Pin button: always in the tab order, drawn when pinned, hovered
          or focused (Session 49 feature #17). A toggle, so its name stays
          the same and aria-pressed carries the state. */}
        <button
          type="button"
          aria-label={`Pin ${entry.phrase}`}
          aria-pressed={isPinned}
          title={isPinned ? "Unpin" : "Pin to top"}
          onClick={onTogglePin}
          style={{
            width: showPin ? 22 : 0,
            height: 22,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
            opacity: showPin ? 1 : 0,
            background: "transparent",
            border: "none",
            borderRadius: "var(--radius-micro)",
            color: isPinned ? "var(--text-primary)" : "var(--text-ghost)",
            cursor: "pointer",
            transition: "color 120ms ease",
            padding: 0,
            marginRight: showPin ? 2 : 0,
          }}
        >
          <Star size={12} weight={isPinned ? "fill" : "regular"} />
        </button>
      <span style={{ paddingLeft: showPin ? 4 : 0 }}>
        {entry.phrase}
      </span>
      <button
        type="button"
        aria-label={`Remove ${entry.phrase}`}
        title="Remove"
        onClick={onDelete}
        style={{
          width: 22,
          height: 22,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          background: "transparent",
          border: "none",
          borderRadius: "var(--radius-micro)",
          color: hovered ? "var(--text-secondary)" : "var(--text-ghost)",
          cursor: "pointer",
          transition: "color 120ms ease",
          padding: 0,
          marginLeft: 4,
        }}
      >
        <Trash size={12} weight="regular" />
      </button>
    </span>
  );
}

// ── Empty state ─────────────────────────────────────────────────────

function EmptyState() {
  return (
    <div
      style={{
        padding: "var(--sp-8) 0",
        textAlign: "center",
      }}
    >
      <p
        style={{
          margin: 0,
          fontFamily: "var(--font-pixel-line)",
          fontSize: "var(--text-sm)",
          color: "var(--text-ghost)",
        }}
      >
        Nothing here yet. Add a phrase above.
      </p>
    </div>
  );
}

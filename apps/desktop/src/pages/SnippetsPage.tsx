import { useMemo, useState, useId, useRef } from "react";
import { Plus, Pencil, Trash, Warning } from "@phosphor-icons/react";
import type { Snippet } from "@popo/shared-types";
import { useSnippetsStore } from "../store/snippetsStore";
import PageShell from "../components/layout/PageShell";
import Button from "../components/shared/Button";
import Modal from "../components/shared/Modal";
import Input from "../components/shared/Input";
import Textarea from "../components/shared/Textarea";
import { COMMON_WORDS_LOWERCASE } from "../lib/common-words";
import { useFocusWithin } from "../hooks/useFocusWithin";
import ConfirmDialog from "../components/shared/ConfirmDialog";
import FieldError from "../components/shared/FieldError";

/**
 * SnippetsPage — text expansion shortcuts.
 *
 * Flow: the user dictates a trigger word (say "addr"), the Rust
 * post-processing step substitutes its value ("221B Baker Street, …")
 * before pasting. Matching is whole-word, case-insensitive, case-
 * preserving (see hotkey::expand_snippets).
 *
 * UX:
 *   - Primary table: trigger + preview of value + usageCount badge + actions
 *   - Inline add/edit via a Modal with two fields (trigger, value) + label
 *   - On save, warn (but don't block) if the trigger is a common English word
 *     that would expand mid-sentence constantly (e.g. "the", "address")
 */

export default function SnippetsPage() {
  const snippets = useSnippetsStore((s) => s.snippets);
  const upsert = useSnippetsStore((s) => s.upsert);
  const remove = useSnippetsStore((s) => s.remove);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<Snippet | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Snippet | null>(null);

  const openNew = () => {
    setEditing(null);
    setEditorOpen(true);
  };
  const openEdit = (s: Snippet) => {
    setEditing(s);
    setEditorOpen(true);
  };

  // Sort: most-used first, then alphabetical by trigger.
  const sorted = useMemo(
    () =>
      [...snippets].sort((a, b) => {
        const cu = (b.usageCount ?? 0) - (a.usageCount ?? 0);
        if (cu !== 0) return cu;
        return a.trigger.localeCompare(b.trigger);
      }),
    [snippets],
  );

  return (
    <PageShell
      maxWidth={1040}
      header={
        <>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--sp-4)",
        }}
      >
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
          Snippets
        </h1>

        <Button
          variant="subtle"
          iconLeft={<Plus size={14} weight="regular" />}
          onClick={openNew}
        >
          New snippet
        </Button>
      </div>

      <p
        style={{
          marginTop: "var(--sp-3)",
          marginBottom: "var(--sp-8)",
          fontFamily: "var(--font-pixel-line)",
          fontSize: "var(--text-xs)",
          lineHeight: 1.55,
          color: "var(--text-secondary)",
          maxWidth: 560,
        }}
      >
        Say a short trigger and PoPo pastes the full text. Triggers match
        whole words, ignoring case: “addr” expands, “address” doesn't.
      </p>
        </>
      }
    >

      {sorted.length === 0 ? (
        <EmptyState onNew={openNew} />
      ) : (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
          }}
        >
          {sorted.map((s) => (
            <SnippetRow
              key={s.id}
              snippet={s}
              onEdit={() => openEdit(s)}
              onDelete={() => setPendingDelete(s)}
            />
          ))}
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title={`Delete "${pendingDelete?.trigger ?? "snippet"}"?`}
        description="Its text is deleted and the trigger stops expanding. This can't be undone."
        confirmLabel="Delete snippet"
        onConfirm={() => {
          if (pendingDelete) remove(pendingDelete.id);
          setPendingDelete(null);
        }}
        onCancel={() => setPendingDelete(null)}
      />

      <SnippetEditor
        open={editorOpen}
        initial={editing}
        onClose={() => setEditorOpen(false)}
        onSave={(snippet) => {
          upsert(snippet);
          setEditorOpen(false);
        }}
      />
    </PageShell>
  );
}

// ── Row ─────────────────────────────────────────────────────────────

function SnippetRow({
  snippet,
  onEdit,
  onDelete,
}: {
  snippet: Snippet;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focusWithin, focusHandlers] = useFocusWithin();
  // Shown while focus is in the row too, or Tab lands on hidden buttons.
  const showActions = hovered || focusWithin;
  // Compact preview: strip newlines, first 100 chars.
  const preview = snippet.value.replace(/\s+/g, " ").slice(0, 100);
  const truncated = snippet.value.length > 100;

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      {...focusHandlers}
      onClick={onEdit}
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--sp-4)",
        minHeight: 64,
        padding: "var(--sp-3) var(--sp-2)",
        borderBottom: "1px solid var(--border-faint)",
        background: hovered ? "var(--bg-surface)" : "transparent",
        cursor: "pointer",
        transition: "background-color 120ms ease",
      }}
    >
      {/* Trigger chip */}
      <div
        style={{
          flexShrink: 0,
          minWidth: 96,
          padding: "4px 10px",
          background: "var(--bg-elevated)",
          border: "1px solid var(--border-subtle)",
          borderRadius: "var(--radius-badge)",
          fontFamily: "var(--font-pixel-grid)",
          fontSize: "var(--text-xs)",
          color: "var(--text-primary)",
          textAlign: "center",
        }}
      >
        {snippet.trigger}
      </div>

      {/* Value preview */}
      <div
        style={{
          flex: 1,
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
          gap: 2,
        }}
      >
        {snippet.label && (
          <div
            style={{
              // Session 53: unified section-heading style. SnippetRow
              // captions are inline-row labels rather than full
              // section headers, so we keep them slightly tighter
              // (text-xs vs text-sm) but use the readable square
              // font and secondary color so they're visible.
              fontFamily: "var(--font-pixel-square)",
              fontSize: "var(--text-xs)",
              color: "var(--text-secondary)",
              letterSpacing: "0.1em",
              textTransform: "uppercase",
              fontWeight: 500,
            }}
          >
            {snippet.label}
          </div>
        )}
        <div
          style={{
            fontFamily: "var(--font-pixel-line)",
            fontSize: "var(--text-sm)",
            lineHeight: 1.45,
            color: "var(--text-primary)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {preview}
          {truncated ? "…" : ""}
        </div>
      </div>

      {/* Usage count + hover actions */}
      <div
        style={{
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          gap: "var(--sp-2)",
        }}
      >
        {snippet.usageCount > 0 && (
          <span
            style={{
              fontFamily: "var(--font-pixel-grid)",
              fontSize: "var(--text-xs)",
              // Session 54: ghost → secondary so the usage count
              // (e.g. "5×") is readable next to each snippet row.
              color: "var(--text-secondary)",
              fontVariantNumeric: "tabular-nums",
              minWidth: 24,
              textAlign: "right",
            }}
          >
            {snippet.usageCount}×
          </span>
        )}
        <div
          style={{
            display: "flex",
            gap: 4,
            opacity: showActions ? 1 : 0,
            pointerEvents: showActions ? "auto" : "none",
            transition: "opacity 120ms ease",
          }}
        >
          <IconButton
            label={`Edit ${snippet.trigger}`}
            onClick={(e) => {
              e.stopPropagation();
              onEdit();
            }}
          >
            <Pencil size={14} weight="regular" />
          </IconButton>
          <IconButton
            label={`Delete ${snippet.trigger}`}
            tone="destructive"
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
          >
            <Trash size={14} weight="regular" />
          </IconButton>
        </div>
      </div>
    </div>
  );
}

function IconButton({
  children,
  label,
  onClick,
  tone = "default",
}: {
  children: React.ReactNode;
  label: string;
  onClick: (e: React.MouseEvent) => void;
  tone?: "default" | "destructive";
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        width: 28,
        height: 28,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        background: "transparent",
        border: "none",
        borderRadius: "var(--radius-micro)",
        color: hovered
          ? tone === "destructive"
            ? "var(--accent-error)"
            : "var(--text-primary)"
          : "var(--text-secondary)",
        cursor: "pointer",
        transition: "color 120ms ease",
      }}
    >
      {children}
    </button>
  );
}

// ── Empty state ─────────────────────────────────────────────────────

function EmptyState({ onNew }: { onNew: () => void }) {
  return (
    <div
      style={{
        marginTop: "var(--sp-10)",
        textAlign: "center",
        padding: "var(--sp-8)",
      }}
    >
      <h2
        style={{
          margin: 0,
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-lg)",
          fontWeight: 500,
          color: "var(--text-primary)",
        }}
      >
        No snippets yet.
      </h2>
      <p
        style={{
          margin: "var(--sp-3) auto 0",
          maxWidth: 420,
          fontFamily: "var(--font-pixel-line)",
          fontSize: "var(--text-sm)",
          lineHeight: 1.55,
          color: "var(--text-secondary)",
        }}
      >
        Try “my address” for your address, “sign off” for an email signature
        or “on my way” for a quick reply. Short triggers, long text.
      </p>
      <div style={{ marginTop: "var(--sp-6)" }}>
        <Button
          variant="primary"
          iconLeft={<Plus size={14} weight="regular" />}
          onClick={onNew}
        >
          Add your first snippet
        </Button>
      </div>
    </div>
  );
}

// ── Editor modal ────────────────────────────────────────────────────

function SnippetEditor({
  open,
  initial,
  onClose,
  onSave,
}: {
  open: boolean;
  initial: Snippet | null;
  onClose: () => void;
  onSave: (snippet: Snippet) => void;
}) {
  const [trigger, setTrigger] = useState(initial?.trigger ?? "");
  const [value, setValue] = useState(initial?.value ?? "");
  const [label, setLabel] = useState(initial?.label ?? "");
  // Save was pressed with a field missing (see commit).
  const [tried, setTried] = useState(false);
  const triggerId = useId();
  const valueId = useId();
  const labelId = useId();

  // Reset local state every time the modal opens with a different target.
  useMemo(() => {
    setTrigger(initial?.trigger ?? "");
    setValue(initial?.value ?? "");
    setLabel(initial?.label ?? "");
    setTried(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial?.id, open]);

  // Warn when the trigger is a common English word. Non-blocking.
  const commonWordWarning = useMemo(() => {
    const t = trigger.trim().toLowerCase();
    if (!t) return null;
    if (COMMON_WORDS_LOWERCASE.has(t)) {
      return `“${trigger.trim()}” is a common word, so it expands every time you say it. Pick a phrase you wouldn't say by accident, such as “my address”.`;
    }
    return null;
  }, [trigger]);

  const canSave = trigger.trim().length > 0 && value.length > 0;

  // Checked on Save, not by disabling it: each empty field says what it
  // needs, and the first one takes focus. Cleared as the user types.
  const triggerRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef<HTMLTextAreaElement>(null);
  const warningId = useId();
  const triggerErrorId = useId();
  const valueErrorId = useId();
  const triggerMissing = tried && !trigger.trim();
  const valueMissing = tried && value.length === 0;

  const commit = () => {
    if (!canSave) {
      setTried(true);
      (trigger.trim() ? valueRef : triggerRef).current?.focus();
      return;
    }
    const now = Date.now();
    const id = initial?.id ?? `snippet-${now}`;
    const saved: Snippet = {
      id,
      trigger: trigger.trim(),
      value,
      label: label.trim() || undefined,
      createdAt: initial?.createdAt ?? now,
      updatedAt: now,
      usageCount: initial?.usageCount ?? 0,
    };
    onSave(saved);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={560}
      label={initial ? "Edit snippet" : "New snippet"}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "var(--sp-5)",
        }}
      >
        {/* Title */}
        <h2
          style={{
            margin: 0,
            fontFamily: "var(--font-pixel-square)",
            fontSize: "var(--text-lg)",
            fontWeight: 500,
            color: "var(--text-primary)",
          }}
        >
          {initial ? "Edit snippet" : "New snippet"}
        </h2>
        {/* Trigger */}
        <Field
          label="Trigger"
          htmlFor={triggerId}
          description="The word or phrase you say to paste this snippet."
        >
          <Input
            ref={triggerRef}
            id={triggerId}
            value={trigger}
            onChange={(e) => setTrigger(e.target.value)}
            aria-invalid={triggerMissing || undefined}
            aria-describedby={
              [
                triggerMissing ? triggerErrorId : null,
                commonWordWarning ? warningId : null,
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
            placeholder="e.g. addr"
            monospace
            autoFocus
          />
          {triggerMissing && (
            <FieldError id={triggerErrorId}>
              Type the word or phrase you'll say.
            </FieldError>
          )}
          {/* Advice about this field, so the field carries it
              (aria-describedby) rather than an alert interrupting each
              keystroke. */}
          {commonWordWarning && (
            <div
              id={warningId}
              style={{
                marginTop: 8,
                padding: "8px 10px",
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                background: "var(--bg-surface)",
                border: "1px solid var(--border-default)",
                borderRadius: "var(--radius-micro)",
                fontFamily: "var(--font-pixel-line)",
                fontSize: "var(--text-xs)",
                color: "var(--text-secondary)",
                lineHeight: 1.5,
              }}
            >
              <Warning
                size={14}
                weight="regular"
                color="var(--text-secondary)"
                style={{ flexShrink: 0, marginTop: 1 }}
              />
              <span>{commonWordWarning}</span>
            </div>
          )}
        </Field>

        {/* Value */}
        <Field
          label="Expansion"
          htmlFor={valueId}
          description="What PoPo pastes in place of the trigger. It can be several lines."
        >
          <Textarea
            ref={valueRef}
            id={valueId}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-invalid={valueMissing || undefined}
            aria-describedby={valueMissing ? valueErrorId : undefined}
            placeholder="e.g. 221B Baker Street, London NW1 6XE, United Kingdom"
            rows={5}
          />
          {valueMissing && (
            <FieldError id={valueErrorId}>
              Type the text PoPo should paste.
            </FieldError>
          )}
        </Field>

        {/* Optional label */}
        <Field
          label="Label (optional)"
          htmlFor={labelId}
          description="Shown above the snippet in the list, to tell snippets apart."
        >
          <Input
            id={labelId}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="e.g. Home address"
          />
        </Field>

        {/* Actions */}
        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: "var(--sp-2)",
            marginTop: "var(--sp-2)",
          }}
        >
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={commit}>
            {initial ? "Save" : "Create"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ── Form field wrapper ──────────────────────────────────────────────

function Field({
  label,
  htmlFor,
  description,
  children,
}: {
  label: string;
  /** The id of the input this label names. */
  htmlFor: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <label
        htmlFor={htmlFor}
        style={{
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-sm)",
          color: "var(--text-primary)",
        }}
      >
        {label}
      </label>
      {description && (
        <div
          style={{
            fontFamily: "var(--font-pixel-line)",
            fontSize: "var(--text-xs)",
            lineHeight: 1.4,
            color: "var(--text-secondary)",
          }}
        >
          {description}
        </div>
      )}
      <div style={{ marginTop: 2 }}>{children}</div>
    </div>
  );
}

import { useRef, useState } from "react";
import { Info, Plus } from "@phosphor-icons/react";
import type { Mode } from "@popo/shared-types";
import { useModesStore } from "../store/modesStore";
import { useSettingsStore } from "../store/settingsStore";
import Button from "../components/shared/Button";
import PageShell from "../components/layout/PageShell";
import ModeGrid from "../components/modes/ModeGrid";
import ModeEditor from "../components/modes/ModeEditor";
import ConfirmDialog from "../components/shared/ConfirmDialog";

/**
 * ModesPage — brief §3 Modes.
 *
 *   Padding: --sp-8 --sp-10
 *   Title "Modes" + right-aligned "+ New Mode" button
 *   2-column grid of ModeCard + NewModeCard at the end
 *   ModeEditor modal opens on card click or "New Mode"
 */

export default function ModesPage() {
  const modes = useModesStore((s) => s.modes);
  const upsert = useModesStore((s) => s.upsert);
  const remove = useModesStore((s) => s.remove);
  const autoFormat = useSettingsStore((s) => s.settings.autoFormat);
  const updateSettings = useSettingsStore((s) => s.update);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingMode, setEditingMode] = useState<Mode | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const pendingDeleteMode =
    pendingDeleteId != null
      ? (modes.find((m) => m.id === pendingDeleteId) ?? null)
      : null;

  const openNew = () => {
    setEditingMode(null);
    setEditorOpen(true);
  };
  const openEdit = (m: Mode) => {
    setEditingMode(m);
    setEditorOpen(true);
  };
  const handleDuplicate = (m: Mode) => {
    const now = Date.now();
    upsert({
      ...m,
      id: `mode-${now}`,
      name: `${m.name} copy`,
      isDefault: false,
      usageCount: 0,
      createdAt: now,
    });
  };
  const handleDelete = (id: string) => {
    setPendingDeleteId(id);
  };
  const confirmDelete = () => {
    if (pendingDeleteId) {
      // Deleting the default mode: Auto (or the first mode left) becomes
      // the default, so Settings and dictation never point at a mode
      // that no longer exists.
      const defaultId = useSettingsStore.getState().settings.defaultModeId;
      const deleted = modes.find((m) => m.id === pendingDeleteId);
      if (defaultId === pendingDeleteId || (!defaultId && deleted?.isDefault)) {
        const left = modes.filter((m) => m.id !== pendingDeleteId);
        const next = left.find((m) => m.id === "mode-auto") ?? left[0];
        updateSettings({ defaultModeId: next?.id ?? null });
      }
      remove(pendingDeleteId);
      setPendingDeleteId(null);
    }
  };
  const cancelDelete = () => setPendingDeleteId(null);
  const handleSave = (m: Mode) => {
    upsert(m);
  };

  return (
    <PageShell
      header={
        <>
      {/* Title + New Mode button row */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--sp-4)",
        }}
      >
        <h1
          ref={headingRef}
          tabIndex={-1}
          style={{
            margin: 0,
            fontFamily: "var(--font-pixel-square)",
            fontSize: "var(--text-xl)",
            fontWeight: 500,
            lineHeight: 1.1,
            color: "var(--text-primary)",
          }}
        >
          Modes
        </h1>

        <Button
          variant="subtle"
          iconLeft={<Plus size={14} weight="regular" />}
          onClick={openNew}
        >
          New mode
        </Button>
      </div>

      {/* Subtle hint under the title */}
      <p
        style={{
          marginTop: "var(--sp-3)",
          marginBottom: 0,
          fontFamily: "var(--font-pixel-line)",
          fontSize: "var(--text-xs)",
          lineHeight: 1.5,
          color: "var(--text-secondary)",
          maxWidth: 520,
        }}
      >
        Presets that decide how a transcript is formatted. Auto is the fastest,
        with no extra AI step. Auto-format must be on in Settings for any mode
        to apply.
      </p>
      {/* Page content, not a live message: it is there when the page
          opens. Turning Auto-format on removes it, so focus goes to the
          page heading instead of being dropped. */}
      {!autoFormat && (
        <div
          style={{
            marginTop: "var(--sp-4)",
            display: "flex",
            alignItems: "center",
            gap: "var(--sp-3)",
            padding: "var(--sp-3) var(--sp-4)",
            background: "var(--bg-surface)",
            border: "1px solid var(--border-default)",
            borderRadius: "var(--radius-button)",
            maxWidth: 640,
          }}
        >
          <Info size={14} weight="regular" color="var(--text-secondary)" />
          <span
            style={{
              flex: 1,
              fontFamily: "var(--font-pixel-line)",
              fontSize: "var(--text-xs)",
              lineHeight: 1.5,
              color: "var(--text-secondary)",
            }}
          >
            Auto-format is off, so these modes, their apps and their shortcuts
            don't apply. Transcripts paste as spoken, without AI formatting.
          </span>
          <Button
            variant="subtle"
            onClick={() => {
              updateSettings({ autoFormat: true });
              headingRef.current?.focus();
            }}
          >
            Turn on
          </Button>
        </div>
      )}
        </>
      }
    >
      {/* Grid */}
      <ModeGrid
        modes={modes}
        onEdit={openEdit}
        onDuplicate={handleDuplicate}
        onDelete={handleDelete}
        onNew={openNew}
      />

      {/* Editor modal */}
      <ModeEditor
        open={editorOpen}
        mode={editingMode}
        onClose={() => setEditorOpen(false)}
        onSave={handleSave}
      />

      {/* Delete-confirmation dialog */}
      <ConfirmDialog
        open={pendingDeleteId !== null}
        onConfirm={confirmDelete}
        onCancel={cancelDelete}
        title={`Delete "${pendingDeleteMode?.name ?? "mode"}"?`}
        description={
          <>
            This permanently deletes the mode with its app rules, shortcut
            and sounds, on every PC signed in to your account.
          </>
        }
        confirmLabel="Delete mode"
      />

    </PageShell>
  );
}

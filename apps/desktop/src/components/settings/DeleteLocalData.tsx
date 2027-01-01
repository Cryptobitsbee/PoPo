import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Warning, Trash } from "@phosphor-icons/react";
import { useHistoryStore } from "../../store/historyStore";
import { useModesStore } from "../../store/modesStore";
import { useSnippetsStore } from "../../store/snippetsStore";
import { useDictionaryStore } from "../../store/dictionaryStore";
import { useVocabularyCandidatesStore } from "../../store/vocabularyCandidatesStore";
import { useAppIconsStore } from "../../store/appIconsStore";
import { useSettingsStore } from "../../store/settingsStore";
import { loadHistoryFromDisk } from "../../hooks/useHistorySync";
import Button from "../shared/Button";
import ConfirmDialog from "../shared/ConfirmDialog";

/**
 * DeleteLocalData — "Delete all my data on this PC".
 *
 * Rendered unwrapped (not inside a SettingRow) at the end of Settings →
 * Privacy, with the same layout grammar as GCPSetup and
 * PasteOverridesEditor. The button opens a destructive ConfirmDialog; on
 * confirm:
 *
 *   1. History is emptied in memory first, so a late write (a recording's
 *      path arriving, an edit) cannot save a session back to disk.
 *   2. Rust deletes everything PoPo keeps on disk
 *      (`cmd_clear_local_user_data`): saved sessions, recordings,
 *      unfinished recordings, the Google Cloud settings, the protected
 *      Gemini key, saved dictation settings and the logs. The user's own
 *      service-account key file is never touched.
 *   3. Every store goes back to its defaults and localStorage is cleared.
 *
 * If Rust fails, History is read back from disk to show what is left, the
 * other stores are kept, and the error says what to retry.
 */
const PLURAL = new Intl.PluralRules("en");
const NUMBER = new Intl.NumberFormat();

/** "1 mode", "3 modes". */
function count(n: number, one: string, other: string): string {
  return `${NUMBER.format(n)} ${PLURAL.select(n) === "one" ? one : other}`;
}

export default function DeleteLocalData() {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const handleConfirm = async () => {
    setBusy(true);
    setError(null);
    setDone(false);
    useHistoryStore.getState().clearAll();
    try {
      await invoke("cmd_clear_local_user_data");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(`${msg} Try again to finish.`);
      await loadHistoryFromDisk();
      setBusy(false);
      setConfirmOpen(false);
      return;
    }

    useModesStore.getState().reset();
    useSnippetsStore.getState().reset();
    useDictionaryStore.getState().reset();
    useVocabularyCandidatesStore.getState().reset();
    useAppIconsStore.getState().clear();
    useSettingsStore.getState().reset();
    // The app has its own origin. Clearing it also removes one-off
    // onboarding flags and keys left by older versions.
    try {
      window.localStorage.clear();
    } catch {
      /* private mode: the stores above are already reset */
    }

    setDone(true);
    setBusy(false);
    setConfirmOpen(false);
  };

  return (
    <>
      <div
        style={{
          marginTop: "var(--sp-4)",
          padding: "var(--sp-4) var(--sp-5)",
          background: "var(--bg-elevated)",
          border: "1px solid var(--border-subtle)",
          borderLeft: "2px solid var(--accent-error)",
          borderRadius: "var(--radius-card)",
          display: "flex",
          flexDirection: "column",
          gap: "var(--sp-3)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--sp-2)",
          }}
        >
          <Warning size={14} weight="regular" color="var(--accent-error-text)" />
          <span
            style={{
              fontFamily: "var(--font-pixel-square)",
              fontSize: "var(--text-sm)",
              color: "var(--text-primary)",
            }}
          >
            Delete all my data on this PC
          </span>
        </div>
        <p
          style={{
            margin: 0,
            fontFamily: "var(--font-pixel-line)",
            fontSize: "var(--text-xs)",
            lineHeight: 1.5,
            color: "var(--text-secondary)",
          }}
        >
          Permanently deletes everything PoPo keeps on this PC: every
          transcript and recording, your modes, snippets, dictionary and
          settings, and your Google Cloud setup. Your key file stays where it
          is. This can't be undone.
        </p>
        {/* An alert, so the result is read out when it appears. */}
        {error && (
          <p
            role="alert"
            style={{
              margin: 0,
              fontFamily: "var(--font-pixel-line)",
              fontSize: "var(--text-xs)",
              lineHeight: 1.5,
              color: "var(--accent-error-text)",
            }}
          >
            {error}
          </p>
        )}
        {done && (
          <p
            role="status"
            style={{
              margin: 0,
              fontFamily: "var(--font-pixel-line)",
              fontSize: "var(--text-xs)",
              lineHeight: 1.5,
              color: "var(--text-secondary)",
            }}
          >
            Your data on this PC is deleted.
          </p>
        )}
        <div>
          <Button
            variant="subtle"
            iconLeft={<Trash size={14} weight="regular" />}
            onClick={() => setConfirmOpen(true)}
            disabled={busy}
            style={{
              color: "var(--accent-error-text)",
              borderColor: "var(--accent-error)",
            }}
          >
            Delete all my data
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={confirmOpen}
        onConfirm={handleConfirm}
        onCancel={() => setConfirmOpen(false)}
        title="Delete all your data on this PC?"
        description={
          <>
            This permanently removes:
            <ul style={{ margin: "8px 0", paddingLeft: 20 }}>
              <li>
                {count(
                  useHistoryStore.getState().sessions.length,
                  "session",
                  "sessions",
                )}{" "}
                in your history, with their recordings
              </li>
              <li>{count(useModesStore.getState().modes.length, "mode", "modes")}</li>
              <li>
                {count(useSnippetsStore.getState().snippets.length, "snippet", "snippets")}
              </li>
              <li>
                {count(
                  useDictionaryStore.getState().entries.length,
                  "dictionary entry",
                  "dictionary entries",
                )}
              </li>
              <li>Your settings and Google Cloud setup</li>
            </ul>
            This can't be undone.
          </>
        }
        confirmLabel="Delete everything"
        busy={busy}
      />
    </>
  );
}

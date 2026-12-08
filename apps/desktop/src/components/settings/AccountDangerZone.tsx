import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Warning, Trash } from "@phosphor-icons/react";
import { deleteUser } from "firebase/auth";
import { reauthenticateWithGoogle, signOut } from "../../lib/firebase";
import { clearAllPending } from "../../lib/pendingSync";
import { useAuthStore } from "../../store/authStore";
import { useHistoryStore } from "../../store/historyStore";
import { useModesStore } from "../../store/modesStore";
import { useSnippetsStore } from "../../store/snippetsStore";
import { useDictionaryStore } from "../../store/dictionaryStore";
import { useVocabularyCandidatesStore } from "../../store/vocabularyCandidatesStore";
import { useAppIconsStore } from "../../store/appIconsStore";
import { useSettingsStore } from "../../store/settingsStore";
import { deleteAllCloudUserData } from "../../lib/cloudDeletion";
import { keepHeldSessionsLocal } from "../../hooks/useSessionSave";
import {
  drainCloudWrites,
  trackSync,
  useSyncLogStore,
} from "../../store/syncLogStore";
import Button from "../shared/Button";
import ConfirmDialog from "../shared/ConfirmDialog";

/**
 * AccountDangerZone — full account + data deletion.
 *
 * Rendered unwrapped (not inside a SettingRow) below the AccountRow
 * in the Settings → Account group. Same layout grammar as GCPSetup
 * and PasteOverridesEditor.
 *
 * Only visible when the user is signed in. The button fires a
 * destructive ConfirmDialog; on confirm, we:
 *   0. Ask for a fresh Google sign-in. Firebase refuses to delete an
 *      account whose sign-in is old, and before this check that refusal
 *      came after the data was already deleted.
 *   1. Pause syncing, so nothing deleted is written back, and wait for
 *      the cloud writes already on their way (store/syncLogStore).
 *   2. Delete every Firestore doc across all user sub-collections.
 *   3. Clear local Rust state (recordings, local sessions, runtime caches).
 *   4. Reset all Zustand stores, the pending-change record and
 *      localStorage, without any Firestore write.
 *   5. Delete the Firebase Auth user. If Google still refuses, sign out,
 *      so the empty account cannot be refilled from this PC.
 *
 * Errors surface inline. A failure before step 3 leaves this PC's data
 * untouched so the user can retry; Firestore delete is idempotent.
 */
const PLURAL = new Intl.PluralRules("en");
const NUMBER = new Intl.NumberFormat();

/** "1 mode", "3 modes". */
function count(n: number, one: string, other: string): string {
  return `${NUMBER.format(n)} ${PLURAL.select(n) === "one" ? one : other}`;
}

export default function AccountDangerZone() {
  const user = useAuthStore((s) => s.user);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!user) return null; // only signed-in users can delete

  const handleConfirm = async () => {
    setBusy(true);
    setError(null);
    const { setDeleting } = useAuthStore.getState();
    // How far it got, for an error message that says what happened.
    let stage: "confirm" | "cloud" | "local" | "done" = "confirm";
    try {
      const uid = user.uid;

      // 0. Fresh sign-in (opens the browser).
      await reauthenticateWithGoogle();
      setDeleting(true);

      // No new cloud write starts from here (trackSync refuses them).
      // One already on its way could land after the deletion and bring
      // data back, so wait for those first.
      if (!(await drainCloudWrites(20_000))) {
        throw new Error(
          "Some changes are still being sent to the cloud. Check your connection and try again.",
        );
      }
      stage = "cloud";

      // 1. Delete every currently-known remote document and recursively
      //    remove audio/{uid}/**. This queries Firestore directly rather
      //    than trusting the UI's 200-session cache.
      await trackSync(
        "delete",
        `users/${uid}/**`,
        () => deleteAllCloudUserData(uid),
        { duringDeletion: true },
      );
      // The cloud copy is gone. A dictation from the deleted account,
      // finished during the deletion or still recording now, stays on
      // this PC from here on, even if a step below fails: uploading it
      // would put data back into the account, or into the next one.
      keepHeldSessionsLocal();

      // 2. Wipe local Rust-owned data while authentication still exists.
      //    This removes WAVs, gcp.json, the DPAPI-protected Gemini key,
      //    first-run state, and runtime caches. It does not delete the
      //    user's external service-account JSON source file.
      stage = "local";
      await invoke("cmd_clear_local_user_data");
      stage = "done";

      // 3. Clear browser-owned state with reset methods that NEVER write to
      //    Firestore, before the account goes, so nothing can be re-uploaded.
      useHistoryStore.getState().clearAll();
      useModesStore.getState().resetLocal();
      useSnippetsStore.getState().reset();
      useDictionaryStore.getState().reset();
      useVocabularyCandidatesStore.getState().reset();
      useAppIconsStore.getState().clear();
      useSettingsStore.getState().resetLocal();
      useSyncLogStore.getState().clear();

      // The Tauri app has a dedicated origin. Clearing it removes one-off
      // onboarding counters and any legacy PoPo keys not represented by a
      // current store, while the in-memory stores above remain reset.
      clearAllPending();
      window.localStorage.clear();

      // 4. Delete Auth, after the cloud deletion: the rules need the UID.
      try {
        await deleteUser(user);
      } catch {
        const message =
          "Your data is deleted, but Google kept the sign-in. You're signed out; sign in again and choose Delete everything to remove the account itself.";
        await signOut();
        // Signed out, this panel is gone; the signed-out views show the
        // shared auth error instead.
        useAuthStore.getState().setError(message);
        throw new Error(message);
      }

      setConfirmOpen(false);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const prefix = {
        confirm: "Nothing was deleted. ",
        cloud: "Some of your cloud data may already be deleted; nothing on this PC is. Try again to finish. ",
        local: "Your cloud data is deleted, but this PC's data couldn't be cleared. Try again to finish. ",
        done: "",
      }[stage];
      setError(prefix + msg);
    } finally {
      setDeleting(false);
      setBusy(false);
    }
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
          <Warning size={14} weight="regular" color="var(--accent-error)" />
          <span
            style={{
              fontFamily: "var(--font-pixel-square)",
              fontSize: "var(--text-sm)",
              color: "var(--text-primary)",
            }}
          >
            Danger zone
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
          Permanently delete everything PoPo keeps for your account: every
          transcript and recording, your modes, snippets, dictionary entries
          and app icons, and the account itself. This can't be undone.
        </p>
        {/* An alert, so a failed deletion is read out when it appears. */}
        {error && (
          <p
            role="alert"
            style={{
              margin: 0,
              fontFamily: "var(--font-pixel-line)",
              fontSize: "var(--text-xs)",
              lineHeight: 1.5,
              color: "var(--accent-error)",
            }}
          >
            {error}
          </p>
        )}
        <div>
          <Button
            variant="subtle"
            iconLeft={<Trash size={14} weight="regular" />}
            onClick={() => setConfirmOpen(true)}
            disabled={busy}
            style={{
              color: "var(--accent-error)",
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
        title="Delete your PoPo account and all data?"
        description={
          <>
            This permanently removes:
            <ul style={{ margin: "8px 0", paddingLeft: 20 }}>
              <li>Every session in your history, with its recording</li>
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
              <li>All locally-stored audio files</li>
              <li>Your PoPo Google account link (you'll be signed out)</li>
            </ul>
            Google asks you to sign in once more to confirm.
            <br />
            You can always sign in again later and start fresh. This cannot
            be undone.
          </>
        }
        confirmLabel="Delete everything"
        busy={busy}
      />
    </>
  );
}

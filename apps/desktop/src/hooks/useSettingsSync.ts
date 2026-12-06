import { useEffect } from "react";
import { loadSettings, replaceSettings, saveSettings } from "../lib/firestore";
import {
  clearUnsyncedSettings,
  cloudSettings,
  confirmSettings,
  hasStaleSettingsFields,
  unsyncedSettings,
  useSettingsStore,
} from "../store/settingsStore";
import { useAuthStore } from "../store/authStore";
import { isFirebaseConfigured } from "../lib/firebase";
import type { Settings } from "@popo/shared-types";
import { trackSync } from "../store/syncLogStore";

/**
 * useSettingsSync — on sign-in, reconcile local settings with the
 * user's Firestore settings document.
 *
 * Rules (Phase C, Session 18):
 *   1. If Firestore has no settings doc yet, push the current local
 *      settings as the seed. This preserves anything the user
 *      configured before signing in.
 *   2. If Firestore has a settings doc, merge remote over local
 *      defaults (remote wins for any field it defines, defaults fill
 *      in the rest). This protects against schema additions where the
 *      remote doc predates a new field.
 *   2a. Exception: fields changed on this PC that never reached
 *      Firestore (store/settingsStore.ts records them) keep this PC's
 *      value and are written. Only those fields: the rest may have been
 *      changed on another PC since.
 *   2b. A remote doc holding fields from older builds is rewritten
 *      with only the current fields. Firestore's rules reject every
 *      later change to such a doc.
 *   3. GCP credentials are NOT synced — the service-account JSON path
 *      is machine-specific, and `lastConnectionTest`/`lastConnectionOk`
 *      reflect the local machine's state. Each machine configures its
 *      own GCP setup; only the `Settings` (non-GCP) half crosses
 *      devices. Revisit if users ask for project-id cross-device
 *      continuity.
 *
 * Mount once in AppShell. Fires on every user/status change.
 */
export function useSettingsSync() {
  const hydrateFromRemote = useSettingsStore((s) => s.hydrateFromRemote);
  const user = useAuthStore((s) => s.user);
  const status = useAuthStore((s) => s.status);

  useEffect(() => {
    if (!isFirebaseConfigured || status !== "signed-in" || !user?.uid) return;

    const uid = user.uid;
    let cancelled = false;

    (async () => {
      try {
        const remote = await trackSync(
          "load",
          `users/${uid}/settings/doc`,
          () => loadSettings(uid),
        );
        if (cancelled) return;

        const local = () => useSettingsStore.getState().settings;
        const pending = unsyncedSettings(uid);

        if (!remote) {
          // First sign-in for this account: this PC's settings start it.
          await trackSync("write", `users/${uid}/settings/doc`, () =>
            replaceSettings(uid, cloudSettings(local())),
          );
          clearUnsyncedSettings();
          return;
        }

        // The cloud wins, except for fields changed here and not yet
        // confirmed, which keep this PC's value.
        const fromCloud: Record<string, unknown> = { ...remote };
        for (const key of pending.keys) delete fromCloud[key];
        hydrateFromRemote(fromCloud as Partial<Settings>);

        const stale =
          hasStaleSettingsFields(remote) ||
          Object.keys(remote).some((key) => !(key in cloudSettings(remote)));
        if (stale) {
          // The rules reject any later merge onto a doc with fields they
          // do not allow, so rewrite it with the current fields only.
          await trackSync("write", `users/${uid}/settings/doc`, () =>
            replaceSettings(uid, cloudSettings(local())),
          );
          clearUnsyncedSettings();
        } else if (pending.keys.length > 0) {
          const fields = cloudSettings(local()) as Record<string, unknown>;
          const patch: Record<string, unknown> = {};
          for (const key of pending.keys) {
            if (key in fields) patch[key] = fields[key];
          }
          await trackSync("write", `users/${uid}/settings/doc`, () =>
            saveSettings(uid, patch as Partial<Settings>),
          );
          confirmSettings(pending.keys, pending.seq);
        }
      } catch (e) {
        // trackSync already logged to console.error + syncLogStore.
        void e;
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user, status, hydrateFromRemote]);
}

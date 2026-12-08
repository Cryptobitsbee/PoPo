import { useEffect } from "react";
import { loadSettings, replaceSettings, saveSettings } from "../lib/firestore";
import {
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
 *      Firestore (store/settingsStore.ts records them, with their
 *      values, per account) keep the recorded value and are written.
 *      Only those fields: the rest may have been changed on another PC
 *      since. Only the changes this sync read are confirmed afterwards;
 *      one made while its write ran stays recorded.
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
            replaceSettings(uid, cloudSettings({ ...local(), ...pending.values })),
          );
          confirmSettings(uid, pending.keys, pending.seq);
          return;
        }

        // The cloud wins, except for fields changed here and not yet
        // confirmed, which keep the recorded value.
        const fromCloud: Record<string, unknown> = { ...remote };
        for (const key of pending.keys) delete fromCloud[key];
        hydrateFromRemote({ ...fromCloud, ...pending.values } as Partial<Settings>);

        const stale =
          hasStaleSettingsFields(remote) ||
          Object.keys(remote).some((key) => !(key in cloudSettings(remote)));
        if (stale) {
          // The rules reject any later merge onto a doc with fields they
          // do not allow, so rewrite it with the current fields only.
          await trackSync("write", `users/${uid}/settings/doc`, () =>
            replaceSettings(uid, cloudSettings(local())),
          );
          confirmSettings(uid, pending.keys, pending.seq);
        } else if (pending.keys.length > 0) {
          // Current fields only: a recorded field a later build removed
          // would make the rules reject the write.
          const patch = cloudSettings(pending.values);
          await trackSync("write", `users/${uid}/settings/doc`, () =>
            saveSettings(uid, patch),
          );
          confirmSettings(uid, pending.keys, pending.seq);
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

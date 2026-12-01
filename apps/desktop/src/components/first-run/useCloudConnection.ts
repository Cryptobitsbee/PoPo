import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useSettingsStore } from "../../store/settingsStore";

/**
 * Whether PoPo can reach the user's Google Cloud project, shared by the
 * setup assistant's Google Cloud and Try it steps.
 *
 * On mount it asks Rust for the saved config and, if there is one, mints a
 * token to prove the key still works. That is the same check as Settings →
 * GCP setup → Test connection. Outside Tauri (the browser preview) it falls
 * back to the result stored by the last test.
 */

export type CloudState = "checking" | "connected" | "not-connected";

export interface CloudConnection {
  state: CloudState;
  /** Record a successful Connect from the Google Cloud step. */
  markConnected: (keyPath: string, projectId: string) => void;
}

interface GcpConfigResult {
  configured: boolean;
  serviceAccountPath: string;
  projectId: string;
}

export function useCloudConnection(): CloudConnection {
  const updateGcp = useSettingsStore((s) => s.updateGcp);
  const [state, setState] = useState<CloudState>("checking");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const config = await invoke<GcpConfigResult>("cmd_get_gcp_config");
        if (cancelled) return;
        if (!config.configured) {
          setState("not-connected");
          return;
        }
        // Rust restored a config from disk that the store may not know
        // about yet (for example after a reinstall). Show it in the form.
        const stored = useSettingsStore.getState().gcp;
        if (!stored.serviceAccountJsonPath || !stored.projectId) {
          updateGcp({
            serviceAccountJsonPath: config.serviceAccountPath,
            projectId: config.projectId,
          });
        }
        const test = await invoke<{ ok: boolean }>("cmd_gcp_test_connection");
        if (cancelled) return;
        updateGcp({
          lastConnectionTest: Date.now(),
          lastConnectionOk: test.ok,
        });
        setState(test.ok ? "connected" : "not-connected");
      } catch {
        if (cancelled) return;
        const gcp = useSettingsStore.getState().gcp;
        setState(
          gcp.serviceAccountJsonPath && gcp.projectId && gcp.lastConnectionOk
            ? "connected"
            : "not-connected",
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [updateGcp]);

  const markConnected = useCallback(
    (keyPath: string, projectId: string) => {
      updateGcp({
        serviceAccountJsonPath: keyPath,
        projectId,
        lastConnectionTest: Date.now(),
        lastConnectionOk: true,
      });
      setState("connected");
    },
    [updateGcp],
  );

  return { state, markConnected };
}

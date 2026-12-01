import { useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FolderOpen } from "@phosphor-icons/react";
import Button from "../shared/Button";
import Input from "../shared/Input";
import { useSettingsStore } from "../../store/settingsStore";
import type { CloudConnection } from "./useCloudConnection";
import { ExternalLink, Field, StatusLine, StepHeader } from "./setupParts";

/**
 * Step 2: connect the user's Google Cloud project. The same two inputs
 * and checks as Settings → GCP setup (cmd_set_gcp_config, then
 * cmd_gcp_test_connection), with the console steps for getting a key
 * listed underneath instead of in a separate wizard.
 */

type Attempt =
  { kind: "idle" } | { kind: "testing" } | { kind: "failed"; message: string };

const GUIDE: { text: string; link: string; url: string }[] = [
  {
    text: "Create or choose a project, with billing turned on.",
    link: "Projects",
    url: "https://console.cloud.google.com/projectcreate",
  },
  {
    text: "Turn on the Vertex AI API for that project.",
    link: "Vertex AI API",
    url: "https://console.cloud.google.com/apis/library/aiplatform.googleapis.com",
  },
  {
    text: "Create a service account with the Vertex AI User role, then add a key of type JSON. Your browser downloads the key file.",
    link: "Service accounts",
    url: "https://console.cloud.google.com/iam-admin/serviceaccounts",
  },
];

export default function CloudStep({
  connection,
}: {
  connection: CloudConnection;
}) {
  const gcp = useSettingsStore((s) => s.gcp);
  const language = useSettingsStore((s) => s.settings.language);

  const [editing, setEditing] = useState(false);
  const [keyPath, setKeyPath] = useState(gcp.serviceAccountJsonPath ?? "");
  const [projectId, setProjectId] = useState(gcp.projectId);
  const [projectNote, setProjectNote] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<Attempt>({ kind: "idle" });

  const connected = connection.state === "connected";
  const showForm = !connected || editing;
  const canConnect =
    keyPath.trim().length > 0 &&
    projectId.trim().length > 0 &&
    attempt.kind !== "testing";

  const fillProjectFromKey = async (path: string) => {
    try {
      const id = await invoke<string>("cmd_gcp_key_project_id", { path });
      setProjectId(id);
      setProjectNote("Filled in from the key file.");
    } catch (error) {
      setProjectNote(String(error));
    }
  };

  const browse = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({
        multiple: false,
        filters: [{ name: "Service-account key", extensions: ["json"] }],
        title: "Choose your service-account key",
      });
      if (typeof picked === "string") {
        setKeyPath(picked);
        setAttempt({ kind: "idle" });
        await fillProjectFromKey(picked);
      }
    } catch {
      // Cancelled, or outside Tauri.
    }
  };

  const connect = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!canConnect) return;
    const path = keyPath.trim();
    const project = projectId.trim();
    setAttempt({ kind: "testing" });
    try {
      await invoke("cmd_set_gcp_config", {
        args: {
          serviceAccountPath: path,
          projectId: project,
          languageCode: language === "auto" ? "" : language,
        },
      });
      const test = await invoke<{ ok: boolean; message: string }>(
        "cmd_gcp_test_connection",
      );
      if (!test.ok) {
        setAttempt({ kind: "failed", message: test.message });
        return;
      }
      connection.markConnected(path, project);
      setAttempt({ kind: "idle" });
      setEditing(false);
    } catch (error) {
      const message = String(error);
      setAttempt({
        kind: "failed",
        message: message.includes("__TAURI")
          ? "Connecting works only in the PoPo app."
          : message,
      });
    }
  };

  return (
    <>
      <StepHeader title="Connect Google Cloud">
        PoPo sends your speech to Gemini on Vertex AI, in a Google Cloud project
        you own. It needs that project's ID and a service-account key file.
      </StepHeader>

      {connection.state === "checking" && (
        <StatusLine tone="busy">Checking your saved connection…</StatusLine>
      )}

      {connected && !editing && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--sp-4)",
            padding: "var(--sp-4)",
            background: "var(--bg-surface)",
            border: "1px solid var(--border-faint)",
            borderRadius: "var(--radius-card)",
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <StatusLine tone="ok">
              Connected to{" "}
              <span style={{ fontFamily: "var(--font-pixel-square)" }}>
                {gcp.projectId}
              </span>
            </StatusLine>
            {gcp.serviceAccountJsonPath && (
              <div
                title={gcp.serviceAccountJsonPath}
                style={{
                  marginTop: 2,
                  paddingLeft: 24,
                  fontFamily: "var(--font-pixel-line)",
                  fontSize: "var(--text-xs)",
                  color: "var(--text-secondary)",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {gcp.serviceAccountJsonPath}
              </div>
            )}
          </div>
          <Button variant="subtle" onClick={() => setEditing(true)}>
            Change
          </Button>
        </div>
      )}

      {showForm && connection.state !== "checking" && (
        <form
          onSubmit={connect}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "var(--sp-5)",
          }}
        >
          <Field
            label="Service-account key"
            htmlFor="setup-key-path"
            hint="PoPo keeps only the file's location. The key never leaves this PC."
          >
            <div style={{ display: "flex", gap: "var(--sp-2)" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <Input
                  id="setup-key-path"
                  monospace
                  value={keyPath}
                  onChange={(e) => {
                    setKeyPath(e.target.value);
                    setAttempt({ kind: "idle" });
                  }}
                  onBlur={() => {
                    if (keyPath.trim() && !projectId.trim()) {
                      void fillProjectFromKey(keyPath.trim());
                    }
                  }}
                  placeholder="C:\Users\you\Downloads\key.json"
                  spellCheck={false}
                  autoComplete="off"
                />
              </div>
              <Button
                type="button"
                variant="subtle"
                iconLeft={<FolderOpen size={14} weight="regular" />}
                onClick={browse}
              >
                Browse…
              </Button>
            </div>
          </Field>

          <Field
            label="Project ID"
            htmlFor="setup-project-id"
            hint={
              projectNote ??
              "Found on the project's dashboard, for example popo-dictation-1234."
            }
          >
            <Input
              id="setup-project-id"
              monospace
              value={projectId}
              onChange={(e) => {
                setProjectId(e.target.value);
                setProjectNote(null);
                setAttempt({ kind: "idle" });
              }}
              placeholder="my-project-id"
              spellCheck={false}
              autoComplete="off"
            />
          </Field>

          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: "var(--sp-4)",
              minHeight: 32,
            }}
          >
            <Button type="submit" variant="primary" disabled={!canConnect}>
              {attempt.kind === "testing" ? "Connecting…" : "Connect"}
            </Button>
            {editing && attempt.kind !== "testing" && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => setEditing(false)}
              >
                Cancel
              </Button>
            )}
            <div style={{ flex: 1, minWidth: 0, paddingTop: 6 }}>
              {attempt.kind === "testing" && (
                <StatusLine tone="busy">
                  Checking the key with Google…
                </StatusLine>
              )}
              {attempt.kind === "failed" && (
                <StatusLine tone="error">{attempt.message}</StatusLine>
              )}
            </div>
          </div>
        </form>
      )}

      {showForm && connection.state !== "checking" && (
        <section
          aria-labelledby="setup-guide-title"
          style={{
            marginTop: "var(--sp-8)",
            paddingTop: "var(--sp-5)",
            borderTop: "1px solid var(--border-faint)",
          }}
        >
          <h2
            id="setup-guide-title"
            style={{
              margin: "0 0 var(--sp-3)",
              fontFamily: "var(--font-pixel-square)",
              fontSize: "var(--text-sm)",
              fontWeight: 500,
              color: "var(--text-primary)",
            }}
          >
            No key yet? Get one in the Google Cloud console
          </h2>
          <ol
            style={{
              margin: 0,
              padding: 0,
              listStyle: "none",
              display: "flex",
              flexDirection: "column",
              gap: "var(--sp-3)",
            }}
          >
            {GUIDE.map((item, index) => (
              <li
                key={item.url}
                style={{
                  display: "flex",
                  alignItems: "baseline",
                  gap: "var(--sp-3)",
                }}
              >
                <span
                  aria-hidden
                  style={{
                    width: 14,
                    flexShrink: 0,
                    fontFamily: "var(--font-pixel-square)",
                    fontSize: "var(--text-xs)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {index + 1}
                </span>
                <span
                  style={{
                    flex: 1,
                    fontFamily: "var(--font-pixel-line)",
                    fontSize: "var(--text-xs)",
                    lineHeight: 1.6,
                    color: "var(--text-secondary)",
                  }}
                >
                  {item.text}
                </span>
                <ExternalLink url={item.url}>{item.link}</ExternalLink>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

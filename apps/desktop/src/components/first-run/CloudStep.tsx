import { useId, useRef, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CaretDown, Check, FolderOpen } from "@phosphor-icons/react";
import Button from "../shared/Button";
import Input from "../shared/Input";
import { useSettingsStore } from "../../store/settingsStore";
import type { CloudConnection } from "./useCloudConnection";
import {
  ExternalLink,
  Field,
  StatusLine,
  StepHeader,
  fieldIds,
} from "./setupParts";

/**
 * Step 2: connect the user's Google Cloud project, with one action.
 *
 * "Choose key file…" opens the file dialog; PoPo reads the project ID
 * from the key (cmd_gcp_key_project_id), saves both (cmd_set_gcp_config)
 * and checks them with Google (cmd_gcp_test_connection). The Project ID
 * field appears only when the key does not name a project. How to get a
 * key sits behind "Don't have a key yet?", for the people who need it.
 * Settings → Google Cloud has the full form.
 */

type Attempt =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "failed"; message: string };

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

const PROJECT_ID = "setup-project-id";

/** "C:\Users\me\Downloads\key.json" → "key.json". */
function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export default function CloudStep({
  connection,
}: {
  connection: CloudConnection;
}) {
  const gcp = useSettingsStore((s) => s.gcp);
  const language = useSettingsStore((s) => s.settings.language);

  const [editing, setEditing] = useState(false);
  const [keyPath, setKeyPath] = useState("");
  const [needProject, setNeedProject] = useState(false);
  const [projectId, setProjectId] = useState("");
  const [projectError, setProjectError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<Attempt>({ kind: "idle" });
  const projectRef = useRef<HTMLInputElement | null>(null);

  const connected = connection.state === "connected";
  const checking = connection.state === "checking";
  const testing = attempt.kind === "testing";

  const connectWith = async (path: string, project: string) => {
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
      setNeedProject(false);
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

  const chooseKey = async () => {
    if (testing) return;
    let picked: string | null = null;
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const result = await open({
        multiple: false,
        filters: [{ name: "Service-account key", extensions: ["json"] }],
        title: "Choose your service-account key",
      });
      picked = typeof result === "string" ? result : null;
    } catch {
      setAttempt({
        kind: "failed",
        message: "Choosing a file works only in the PoPo app.",
      });
      return;
    }
    if (!picked) return; // Cancelled.

    setKeyPath(picked);
    setProjectError(null);
    try {
      const id = await invoke<string>("cmd_gcp_key_project_id", {
        path: picked,
      });
      setProjectId(id);
      setNeedProject(false);
      await connectWith(picked, id);
    } catch (error) {
      const message = String(error);
      if (message.includes("no project ID")) {
        // A real key that names no project: ask for the ID.
        setNeedProject(true);
        setAttempt({ kind: "idle" });
        window.setTimeout(() => projectRef.current?.focus(), 0);
      } else {
        // Not a key (wrong file, unreadable): say so, and let the user
        // choose again.
        setKeyPath("");
        setNeedProject(false);
        setAttempt({ kind: "failed", message });
      }
    }
  };

  const submitProject = (event: FormEvent) => {
    event.preventDefault();
    if (testing) return;
    const project = projectId.trim();
    if (!project) {
      setProjectError("Enter the project ID, for example popo-dictation-1234.");
      projectRef.current?.focus();
      return;
    }
    void connectWith(keyPath, project);
  };

  const ids = fieldIds(PROJECT_ID);

  return (
    <>
      <StepHeader title="Connect Google Cloud">
        PoPo uses Gemini in your own Google Cloud project. Google bills it
        about $0.009 a minute.
      </StepHeader>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          textAlign: "center",
          gap: "var(--sp-4)",
        }}
      >
        {checking && (
          <div role="status">
            <StatusLine tone="busy">Checking your saved connection…</StatusLine>
          </div>
        )}

        {connected && !editing && (
          <>
            <span
              aria-hidden
              style={{
                width: 48,
                height: 48,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 9999,
                background: "var(--accent-success)",
              }}
            >
              <Check size={22} weight="bold" color="var(--text-primary)" />
            </span>
            <div role="status">
              <p
                style={{
                  margin: 0,
                  fontFamily: "var(--font-pixel-square)",
                  fontSize: "var(--text-base)",
                  color: "var(--text-primary)",
                }}
              >
                Connected to{" "}
                <span style={{ fontFamily: "var(--font-pixel-grid)" }}>
                  {gcp.projectId}
                </span>
              </p>
            </div>
            <Button variant="ghost" onClick={() => setEditing(true)}>
              Use another key
            </Button>
          </>
        )}

        {(!connected || editing) && !checking && (
          <>
            <Button
              variant="primary"
              busy={testing}
              onClick={chooseKey}
              iconLeft={<FolderOpen size={15} weight="regular" />}
              style={{ height: 40, paddingInline: "18px 20px" }}
            >
              {testing ? "Connecting…" : "Choose key file…"}
            </Button>

            <p
              style={{
                margin: 0,
                fontFamily: "var(--font-pixel-line)",
                fontSize: "var(--text-xs)",
                lineHeight: 1.5,
                color: "var(--text-secondary)",
              }}
            >
              {keyPath
                ? fileName(keyPath)
                : "The key file never leaves this PC."}
            </p>

            {needProject && (
              <form
                onSubmit={submitProject}
                noValidate
                style={{
                  width: "min(360px, 100%)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "var(--sp-3)",
                  textAlign: "start",
                }}
              >
                <Field
                  label="Project ID"
                  htmlFor={PROJECT_ID}
                  hint="The key file doesn't name its project. Copy the ID from the project's dashboard."
                  error={projectError}
                >
                  <Input
                    id={PROJECT_ID}
                    ref={projectRef}
                    monospace
                    value={projectId}
                    onChange={(e) => {
                      setProjectId(e.target.value);
                      setProjectError(null);
                    }}
                    aria-invalid={projectError ? true : undefined}
                    aria-describedby={projectError ? ids.error : ids.hint}
                    placeholder="popo-dictation-1234"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </Field>
                <div>
                  <Button type="submit" variant="subtle" busy={testing}>
                    Connect
                  </Button>
                </div>
              </form>
            )}

            {/* Always rendered, so each change is read out. One wrapper,
                so the empty regions take no room in the column. */}
            <div style={{ maxWidth: 440 }}>
              <div role="status">
                {testing && (
                  <StatusLine tone="info">
                    Checking the key with Google…
                  </StatusLine>
                )}
              </div>
              <div role="alert">
                {attempt.kind === "failed" && (
                  <StatusLine tone="error">{attempt.message}</StatusLine>
                )}
              </div>
            </div>

            {editing && !testing && (
              <Button
                variant="ghost"
                onClick={() => {
                  setEditing(false);
                  setNeedProject(false);
                  setAttempt({ kind: "idle" });
                }}
              >
                Keep the current key
              </Button>
            )}

            {!editing && <KeyGuide />}
          </>
        )}
      </div>
    </>
  );
}

/** How to get a key, folded away until asked for. */
function KeyGuide() {
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const panelId = useId();

  return (
    <div style={{ width: "min(460px, 100%)" }}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          height: 28,
          padding: 0,
          background: "transparent",
          border: "none",
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-sm)",
          color: hovered || open ? "var(--text-primary)" : "var(--text-secondary)",
          cursor: "pointer",
          transition: "color 120ms ease",
        }}
      >
        Don't have a key yet?
        <CaretDown
          size={12}
          weight="bold"
          aria-hidden
          style={{
            transform: open ? "rotate(180deg)" : "none",
            transition: "transform 150ms ease-out",
          }}
        />
      </button>

      <ol
        id={panelId}
        hidden={!open}
        style={{
          margin: "var(--sp-4) 0 0",
          padding: "var(--sp-5)",
          listStyle: "none",
          display: open ? "flex" : "none",
          flexDirection: "column",
          gap: "var(--sp-4)",
          textAlign: "start",
          background: "var(--bg-surface)",
          border: "1px solid var(--border-faint)",
          borderRadius: "var(--radius-card)",
        }}
      >
        {GUIDE.map((item, index) => (
          <li
            key={item.url}
            style={{ display: "flex", alignItems: "flex-start", gap: 12 }}
          >
            <span
              aria-hidden
              style={{
                width: 20,
                height: 20,
                flexShrink: 0,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 9999,
                border: "1px solid var(--border-strong)",
                fontFamily: "var(--font-pixel-square)",
                fontSize: "var(--text-xs)",
                lineHeight: 1,
                color: "var(--text-secondary)",
              }}
            >
              {index + 1}
            </span>
            <span
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                gap: 4,
                minWidth: 0,
              }}
            >
              <span
                style={{
                  fontFamily: "var(--font-pixel-line)",
                  fontSize: "var(--text-xs)",
                  lineHeight: 1.6,
                  color: "var(--text-secondary)",
                }}
              >
                {item.text}
              </span>
              <ExternalLink url={item.url}>{item.link}</ExternalLink>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

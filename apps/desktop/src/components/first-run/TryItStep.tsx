import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { MicDevice, Session } from "@popo/shared-types";
import Button from "../shared/Button";
import Select from "../shared/Select";
import Textarea from "../shared/Textarea";
import { useSettingsStore } from "../../store/settingsStore";
import type { CloudState } from "./useCloudConnection";
import { Field, KeyCombo, StatusLine, StepHeader } from "./setupParts";

/**
 * Step 3: one real dictation. The user focuses the box and uses the
 * global shortcut exactly as in any other app: Rust records, transcribes
 * and pastes into the focused window, which here is this box. The
 * `session:created` event confirms it worked, and fills the box if the
 * paste itself did not land.
 */

const MIC_FALLBACK: MicDevice[] = [
  { id: "", name: "System default microphone", isDefault: true },
];

/** The placeholder transcript Rust returns when GCP is not configured. */
const SETUP_PLACEHOLDER_PREFIX = "[popo]";

export default function TryItStep({
  cloudState,
  keys,
  onConnectCloud,
  onSuccess,
}: {
  cloudState: CloudState;
  keys: string[];
  onConnectCloud: () => void;
  onSuccess: () => void;
}) {
  const recordingMode = useSettingsStore((s) => s.settings.recordingMode);
  const micDeviceId = useSettingsStore((s) => s.settings.micDeviceId);
  const update = useSettingsStore((s) => s.update);

  const [mics, setMics] = useState<MicDevice[]>(MIC_FALLBACK);
  const [text, setText] = useState("");
  const [result, setResult] = useState<"waiting" | "done">("waiting");
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  const textRef = useRef(text);
  textRef.current = text;

  const ready = cloudState === "connected";

  useEffect(() => {
    invoke<MicDevice[]>("cmd_list_mics")
      .then((list) => {
        if (Array.isArray(list) && list.length > 0) setMics(list);
      })
      .catch(() => {
        /* Browser preview: keep the default entry. */
      });
  }, []);

  // Put the cursor in the box so the first press of the shortcut works.
  useEffect(() => {
    if (ready) boxRef.current?.focus();
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<Session>("session:created", (event) => {
      if (cancelled) return;
      const transcript = (event.payload.rawTranscript ?? "").trim();
      if (!transcript || transcript.startsWith(SETUP_PLACEHOLDER_PREFIX))
        return;
      // Rust pastes before it emits this event. If the paste did not
      // reach the box (focus moved, or a paste override), add the text.
      const probe = transcript.slice(0, 24);
      if (!textRef.current.includes(probe)) {
        setText((current) =>
          current ? `${current} ${transcript}` : transcript,
        );
      }
      setResult("done");
      onSuccess();
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* Browser preview. */
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [ready, onSuccess]);

  const defaultName = mics.find((d) => d.id !== "" && d.isDefault)?.name;
  const micOptions = mics.map((d) => ({
    value: d.id,
    label: d.name,
    description:
      d.id === ""
        ? defaultName
          ? `Now: ${defaultName}`
          : undefined
        : d.isDefault
          ? "Current Windows default"
          : undefined,
  }));

  const combo = <KeyCombo keys={keys} />;

  return (
    <>
      <StepHeader title="Try your first dictation" focusOnMount={!ready}>
        {recordingMode === "toggle" ? (
          <>
            Click in the box, press {combo} and say a sentence, then press it
            again. PoPo types what you said where the cursor is.
          </>
        ) : (
          <>
            Click in the box, hold {combo} and say a sentence, then let go. PoPo
            types what you said where the cursor is.
          </>
        )}
      </StepHeader>

      {!ready && cloudState !== "checking" && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--sp-4)",
            padding: "var(--sp-4)",
            marginBottom: "var(--sp-6)",
            background: "var(--bg-surface)",
            border: "1px solid var(--border-faint)",
            borderRadius: "var(--radius-card)",
          }}
        >
          <div style={{ flex: 1 }}>
            <StatusLine tone="info">
              Dictation needs Google Cloud. Connect it first, or skip this and
              try it later from the Test page.
            </StatusLine>
          </div>
          <Button variant="subtle" onClick={onConnectCloud}>
            Connect Google Cloud
          </Button>
        </div>
      )}

      <div
        style={{ display: "flex", flexDirection: "column", gap: "var(--sp-5)" }}
      >
        <Field label="Microphone">
          <Select
            value={micDeviceId ?? ""}
            options={micOptions}
            onChange={(value) =>
              update({ micDeviceId: value === "" ? null : value })
            }
            aria-label="Microphone"
            minWidth={280}
            disabled={!ready}
          />
        </Field>

        <Field label="Try it here" htmlFor="setup-try-box">
          <Textarea
            id="setup-try-box"
            ref={boxRef}
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={!ready}
            placeholder={
              ready
                ? "Your words appear here"
                : "Connect Google Cloud to try dictation"
            }
            style={{ resize: "none", opacity: ready ? 1 : 0.6 }}
          />
        </Field>

        <div style={{ minHeight: 24 }}>
          {ready && result === "waiting" && (
            <StatusLine tone="info">
              While you speak, the pill at the bottom of your screen shows that
              PoPo is listening.
            </StatusLine>
          )}
          {ready && result === "done" && (
            <StatusLine tone="ok">
              That is all there is to it. PoPo works the same way in every app.
            </StatusLine>
          )}
        </div>
      </div>
    </>
  );
}

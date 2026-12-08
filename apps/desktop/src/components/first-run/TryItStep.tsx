import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { MicDevice, Session } from "@popo/shared-types";
import Button from "../shared/Button";
import Select from "../shared/Select";
import Textarea from "../shared/Textarea";
import { useSettingsStore } from "../../store/settingsStore";
import type { CloudState } from "./useCloudConnection";
import {
  KeyCombo,
  StatusLine,
  StepHeader,
  visuallyHidden,
} from "./setupParts";

/**
 * Step 3: one real dictation. The user focuses the box and uses the
 * global shortcut exactly as in any other app: Rust records, transcribes
 * and pastes into the focused window, which here is this box. The
 * `session:created` event confirms it worked, fills the box if the paste
 * itself did not land, and gives the numbers for the result line.
 */

const MIC_FALLBACK: MicDevice[] = [
  { id: "", name: "System default microphone", isDefault: true },
];

/** The placeholder transcript Rust returns when Google Cloud is not set up. */
const SETUP_PLACEHOLDER_PREFIX = "[popo]";

const BOX_ID = "setup-try-box";

const PLURAL = new Intl.PluralRules("en");
const NUMBER = new Intl.NumberFormat();

/** "1 word", "12 words". */
function count(n: number, one: string, other: string): string {
  return `${NUMBER.format(n)} ${PLURAL.select(n) === "one" ? one : other}`;
}

type Result =
  | { kind: "waiting" }
  | { kind: "done"; words: number; seconds: number };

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
  const [result, setResult] = useState<Result>({ kind: "waiting" });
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
      const words =
        event.payload.wordCount || transcript.split(/\s+/).filter(Boolean).length;
      const seconds = Math.max(1, Math.round((event.payload.durationMs ?? 0) / 1000));
      setResult({ kind: "done", words, seconds });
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
  const toggle = recordingMode === "toggle";

  return (
    <>
      <StepHeader title="Try your first dictation" focusOnMount={!ready}>
        {toggle ? (
          <>
            Click in the box, press {combo} and say a sentence, then press it
            again.
          </>
        ) : (
          <>
            Click in the box, hold {combo} and say a sentence, then let go.
          </>
        )}
      </StepHeader>

      <div style={{ maxWidth: 560, margin: "0 auto" }}>
        <label htmlFor={BOX_ID} style={visuallyHidden}>
          Try it here
        </label>
        <Textarea
          id={BOX_ID}
          ref={boxRef}
          rows={4}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={!ready}
          placeholder={
            ready
              ? "Try saying “Remind me to send the invoice on Friday.”"
              : "Connect Google Cloud first"
          }
          style={{
            resize: "none",
            minHeight: 128,
            padding: "var(--sp-4)",
            fontSize: "var(--text-base)",
            lineHeight: 1.5,
            opacity: ready ? 1 : 0.6,
          }}
        />

        {/* Always rendered, so the result is read out when it arrives. */}
        <div
          role="status"
          style={{
            display: "flex",
            justifyContent: "center",
            minHeight: ready ? 24 : 0,
            marginTop: "var(--sp-4)",
            textAlign: "center",
          }}
        >
          {ready && result.kind === "waiting" && (
            <StatusLine tone="info">
              Watch the pill at the bottom of your screen while you speak.
            </StatusLine>
          )}
          {ready && result.kind === "done" && (
            <StatusLine tone="ok">
              {count(result.words, "word", "words")} in{" "}
              {count(result.seconds, "second", "seconds")}. It works the same
              way in every app.
            </StatusLine>
          )}
        </div>

        {!ready && cloudState !== "checking" && (
          <div
            style={{
              display: "flex",
              justifyContent: "center",
              marginTop: "var(--sp-2)",
            }}
          >
            <Button variant="subtle" onClick={onConnectCloud}>
              Connect Google Cloud
            </Button>
          </div>
        )}

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "var(--sp-3)",
            marginTop: "var(--sp-6)",
          }}
        >
          <span
            aria-hidden
            style={{
              fontFamily: "var(--font-pixel-line)",
              fontSize: "var(--text-xs)",
              color: "var(--text-secondary)",
            }}
          >
            Microphone
          </span>
          <Select
            value={micDeviceId ?? ""}
            options={micOptions}
            onChange={(value) =>
              update({ micDeviceId: value === "" ? null : value })
            }
            aria-label="Microphone"
            minWidth={240}
          />
        </div>
      </div>
    </>
  );
}

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check } from "@phosphor-icons/react";
import type { Mode } from "@popo/shared-types";
import Modal from "../shared/Modal";
import Input from "../shared/Input";
import FieldError from "../shared/FieldError";
import Textarea from "../shared/Textarea";
import Select from "../shared/Select";
import Button from "../shared/Button";
import AppPicker from "../shared/AppPicker";
import HotkeyInput from "../shared/HotkeyInput";
import InfoHint from "../shared/InfoHint";
import { useAppIconsStore } from "../../store/appIconsStore";
import { useModeHotkeyStatusStore } from "../../store/modeHotkeyStatusStore";
import { useAuthStore } from "../../store/authStore";
import { saveAppIcon } from "../../lib/firestore";
import { trackSync } from "../../store/syncLogStore";
import { SEED_MODES } from "../../store/modesStore";
import {
  TRANSCRIBE_LANGUAGE_OPTIONS,
  isTranscribeLanguage,
} from "../../lib/languages";
import {
  TRANSLATE_OPTIONS,
  retargetTranslationPrompt,
  translationTarget,
} from "../../lib/translationPrompt";

/**
 * ModeEditor — the modal form for creating or editing a mode.
 *
 * Per brief §3 Modes MODE EDITOR MODAL:
 *   Width 520px · max-height 90vh · padding --sp-8
 *   Entrance: scale 0.96→1 + opacity 0→1, 180ms ease-out (handled by Modal)
 *
 *   Fields, in order: what the mode does (name, prompt, translate),
 *   what it hears (spoken language), when it applies (apps, hotkey),
 *   and its sound. Every field reaches Rust or the prompt. The legacy
 *   `outputFormat` reached neither, so it is no longer shown, and
 *   Translate is read from the prompt instead of a separate field.
 *
 *   Footer: "Cancel" (ghost) + "Save mode" (primary), pinned below the
 *   scrolling fields (Modal `footer`)
 *
 * Modal is a BRIEF EXCEPTION to impeccable's "no modal-first" rule
 * (DESIGN_SYSTEM §12.3). The mode has enough non-trivial fields that
 * inline editing would cramp the 2-col grid — modal is justified.
 *
 * Gemini Flash integration (which actually runs the mode prompt against
 * a transcript) lives in Phase 2 [6] Rust core + Phase 4 polish. This
 * editor only captures the prompt text.
 */

export interface ModeEditorProps {
  open: boolean;
  /** `null` means "create new". */
  mode: Mode | null;
  onClose: () => void;
  onSave: (mode: Mode) => void;
}

// What Translate → None leaves when the translation prompt was not put
// there in this edit (a saved translation mode): the Professional
// mode's cleanup prompt, so the mode keeps formatting instead of turning
// into a no-prompt mode.
const CLEANUP_PROMPT =
  SEED_MODES.find((m) => m.id === "mode-professional")?.systemPrompt ?? "";

// A mode's spoken language: "" defers to Settings, "auto" forces
// auto-detect even when Settings names a language.
const MODE_LANGUAGE_OPTIONS = [
  { value: "", label: "Same as Settings" },
  ...TRANSCRIBE_LANGUAGE_OPTIONS,
];

const SOUND_PRESET_OPTIONS = [
  { value: "default", label: "Default (soft ping)" },
  { value: "soft", label: "Soft (calm, longer)" },
  { value: "chime", label: "Chime (two-tone bright)" },
  { value: "bell", label: "Bell (crisp high tone)" },
  { value: "none", label: "Silent" },
] as const;

type SoundPreset = (typeof SOUND_PRESET_OPTIONS)[number]["value"];

export default function ModeEditor({
  open,
  mode,
  onClose,
  onSave,
}: ModeEditorProps) {
  const isNew = mode == null;
  const nameId = useId();
  const promptId = useId();
  const [name, setName] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [language, setLanguage] = useState("");
  // The prompt the Translate picker replaced, restored when it goes back
  // to None. `null` when it has not replaced one in this edit.
  const [promptBeforeTranslation, setPromptBeforeTranslation] = useState<
    string | null
  >(null);
  const [apps, setApps] = useState<string[]>([]);
  const [hotkey, setHotkey] = useState("");
  // Why this mode's saved shortcut does nothing, if it doesn't.
  const hotkeyProblem = useModeHotkeyStatusStore((s) =>
    mode ? s.problems[mode.id] : undefined,
  );
  const [soundPreset, setSoundPreset] = useState<SoundPreset>("default");
  // Save stays enabled and checks on click: an empty name is named next
  // to the field, which takes focus (instead of a Save that silently
  // does nothing). Cleared as soon as the name is typed.
  const nameRef = useRef<HTMLInputElement>(null);
  const nameErrorId = useId();
  const [nameError, setNameError] = useState(false);

  // Shared icon cache (deduped + Firestore-synced). ModeCard reads
  // from the same store so registering here means apps picked in the
  // editor immediately show with icons in the cards below.
  const iconsByName = useAppIconsStore((s) => s.iconsByName);
  const upsertIcon = useAppIconsStore((s) => s.upsert);

  // Reset form whenever the editor opens or the mode switches.
  useEffect(() => {
    if (!open) return;
    setName(mode?.name ?? "");
    setSystemPrompt(mode?.systemPrompt ?? "");
    // A language the speech model does not know (Tamil, saved by older
    // versions) shows as "Same as Settings", which is what Rust does.
    setLanguage(isTranscribeLanguage(mode?.language) ? mode!.language! : "");
    setPromptBeforeTranslation(null);
    setApps(mode?.apps ?? []);
    setHotkey(mode?.hotkey ?? "");
    setSoundPreset((mode?.soundPreset as SoundPreset) ?? "default");
    setNameError(false);
  }, [open, mode]);

  // An existing mode saved with no prompt is the no-LLM path: Gemini 3.5
  // Transcribe Live's SMART transcription does the cleanup inline, so the
  // prompt and translation controls have nothing to act on and are
  // hidden. The outer controls (spoken language, app bindings, hotkey,
  // sound) still apply: they govern what the mode hears and when it is
  // chosen, not how the AI rewrites text.
  //
  // Deliberately keyed on the SAVED mode, not on live `systemPrompt`
  // state, so typing into a new mode's empty prompt box doesn't make the
  // form flip layout underneath the user.
  const isSmartTranscriptionMode =
    !!mode && !(mode.systemPrompt ?? "").trim();

  const canSave = name.trim().length > 0;

  // Read from the prompt itself, so the picker never claims a
  // translation the prompt does not do.
  const translateTo = translationTarget(systemPrompt)?.value ?? "";

  const handleTranslateChange = (next: string) => {
    if (!next) {
      // None: back to the prompt the picker replaced in this edit.
      setSystemPrompt(promptBeforeTranslation ?? CLEANUP_PROMPT);
      setPromptBeforeTranslation(null);
      return;
    }
    const label = TRANSLATE_OPTIONS.find((o) => o.value === next)?.label;
    if (!label) return;
    if (!translateTo) setPromptBeforeTranslation(systemPrompt);
    setSystemPrompt(retargetTranslationPrompt(systemPrompt, label));
  };

  const handleSave = () => {
    if (!canSave) {
      setNameError(true);
      nameRef.current?.focus();
      return;
    }
    const now = Date.now();
    const id = mode?.id ?? `mode-${now}`;
    const saved: Mode = {
      id,
      name: name.trim(),
      systemPrompt: systemPrompt.trim(),
      language: language || undefined,
      // Unused, but firestore.rules requires it on every mode.
      outputFormat: mode?.outputFormat ?? "paragraph",
      apps: apps.length > 0 ? apps : undefined,
      hotkey: hotkey.trim() || undefined,
      soundPreset: soundPreset === "default" ? undefined : soundPreset,
      isDefault: mode?.isDefault ?? false,
      usageCount: mode?.usageCount ?? 0,
      createdAt: mode?.createdAt ?? now,
    };
    onSave(saved);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={520}
      label={isNew ? "New mode" : `Edit mode: ${mode?.name}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={handleSave}>
            Save mode
          </Button>
        </>
      }
    >
      {/* Header */}
      <h2
        style={{
          margin: 0,
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-lg)",
          fontWeight: 500,
          lineHeight: 1.2,
          color: "var(--text-primary)",
        }}
      >
        {isNew ? "New mode" : "Edit mode"}
      </h2>

      {/* Body */}
      <div
        style={{
          marginTop: "var(--sp-6)",
          display: "flex",
          flexDirection: "column",
          gap: "var(--sp-4)",
        }}
      >
        <Field label="Name" htmlFor={nameId}>
          <Input
            ref={nameRef}
            id={nameId}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (e.target.value.trim()) setNameError(false);
            }}
            aria-invalid={nameError || undefined}
            aria-describedby={nameError ? nameErrorId : undefined}
            placeholder="e.g. Meeting notes"
            autoFocus
            maxLength={60}
          />
          {nameError && (
            <FieldError id={nameErrorId}>Give the mode a name.</FieldError>
          )}
        </Field>

        {isSmartTranscriptionMode ? (
          <Field
            label="How this mode formats"
            description="The speech model does the cleanup as it transcribes, so there is nothing to configure."
          >
            <div
              style={{
                background: "var(--bg-elevated)",
                border: "1px solid var(--border-subtle)",
                borderRadius: "var(--radius-button)",
                padding: "var(--sp-4)",
              }}
            >
              <p
                style={{
                  margin: 0,
                  fontFamily: "var(--font-pixel-square)",
                  fontSize: "var(--text-sm)",
                  color: "var(--text-primary)",
                }}
              >
                Smart transcription
              </p>

              <div
                style={{
                  marginTop: "var(--sp-3)",
                  display: "grid",
                  gap: "var(--sp-2)",
                }}
              >
                {[
                  "Drops filler words, stutters and false starts",
                  'Applies the correction when you say "Tuesday, sorry, Wednesday"',
                  "Adds punctuation, capitalisation and paragraph breaks",
                  "Formats numbers, dates and lists",
                ].map((item) => (
                  <div
                    key={item}
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: "var(--sp-2)",
                    }}
                  >
                    <Check
                      size={12}
                      weight="regular"
                      color="var(--text-secondary)"
                      style={{ flexShrink: 0, marginTop: 3 }}
                    />
                    <span
                      style={{
                        fontFamily: "var(--font-pixel-line)",
                        fontSize: "var(--text-sm)",
                        lineHeight: 1.45,
                        color: "var(--text-primary)",
                      }}
                    >
                      {item}
                    </span>
                  </div>
                ))}
              </div>

              <p
                style={{
                  margin: "var(--sp-4) 0 0",
                  paddingTop: "var(--sp-3)",
                  borderTop: "1px solid var(--border-faint)",
                  fontFamily: "var(--font-pixel-line)",
                  fontSize: "var(--text-xs)",
                  lineHeight: 1.5,
                  color: "var(--text-secondary)",
                }}
              >
                No second AI call runs, which makes this the fastest mode. A
                prompt or translation would need that call, so they are hidden
                here. Use another mode when you need them.
              </p>
            </div>
          </Field>
        ) : (
          <>
            <Field
              label="System prompt"
              htmlFor={promptId}
              description="Instructions the AI applies to every transcript that uses this mode."
            >
              <Textarea
                id={promptId}
                rows={6}
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                placeholder="Rewrite the transcript as…"
              />
            </Field>

            <Field
              label="Translate"
              description="Rewrites the prompt above to translate into this language."
              hint="The AI translates while it cleans up, so Auto-format must be on in Settings. None puts back the prompt you had before, or a standard cleanup prompt."
            >
              <Select
                value={translateTo}
                options={TRANSLATE_OPTIONS}
                onChange={handleTranslateChange}
                aria-label="Translate"
                minWidth={240}
              />
            </Field>
          </>
        )}

        <Field
          label="Spoken language"
          description="A hint for the speech model while this mode is in use. Other languages still come through."
          hint="Same as Settings uses Settings → Main language. Like the rest of a mode, it only applies while Auto-format is on."
        >
          <Select
            value={language}
            options={MODE_LANGUAGE_OPTIONS}
            onChange={setLanguage}
            aria-label="Spoken language"
            minWidth={240}
          />
        </Field>

        <Field
          label="Apply in apps"
          hint="Uses this mode by itself while one of these apps is in front. Leave it empty to use the mode only as your default, from its shortcut or from the Quick Switcher."
        >
          <AppPicker
            values={apps}
            onChange={setApps}
            onSelect={(app) => {
              // Cache the picked app's icon so every consumer —
              // ModeCard footer, the same picker on re-open, the
              // History rows — renders the correct logo even when
              // the app isn't currently running. Manual-entry picks
              // have no iconBase64; skipped (rare + benign).
              if (app.iconBase64) {
                upsertIcon(app.name, app.iconBase64);
                // Also persist to Firestore so the icon follows the
                // user across devices. Fire-and-forget (trackSync
                // already surfaces errors to the sync log viewer).
                // Matches the pattern in useSessionSave.
                const uid = useAuthStore.getState().user?.uid;
                if (uid) {
                  trackSync("write", `users/${uid}/appIcons/${app.name}`, () =>
                    saveAppIcon(uid, app.name, app.iconBase64!),
                  ).catch(() => {
                    /* already logged by trackSync */
                  });
                }
              }
            }}
            iconHints={iconsByName}
            placeholder="No app binding"
            minWidth={300}
            aria-label="Apply in apps"
          />
        </Field>

        <Field
          label="Shortcut"
          description={
            hotkeyProblem && hotkey.trim() === (mode?.hotkey ?? "").trim()
              ? `This shortcut ${hotkeyProblem}, so it does nothing. Pick another.`
              : undefined
          }
          hint="Dictate with this mode from any app, whatever its app rules say. Optional: the main shortcut and app rules work without it."
        >
          <HotkeyInput value={hotkey} onChange={setHotkey} allowClear field />
        </Field>

        <Field
          label="Sounds"
          hint="The start and paste sounds for this mode. Silent mutes them for this mode only. They play only while Sound effects is on in Settings."
        >
          <Select<SoundPreset>
            value={soundPreset}
            options={[...SOUND_PRESET_OPTIONS]}
            onChange={setSoundPreset}
            aria-label="Sounds"
            minWidth={240}
          />
        </Field>
      </div>

    </Modal>
  );
}

function Field({
  label,
  htmlFor,
  description,
  hint,
  children,
}: {
  label: string;
  /** The id of a native input this label names. Custom controls carry their own aria-label. */
  htmlFor?: string;
  description?: string;
  /** Long info shown as an ℹ button next to the label. */
  hint?: ReactNode;
  children: ReactNode;
}) {
  const LabelTag = htmlFor ? "label" : "div";
  return (
    <div>
      <LabelTag
        htmlFor={htmlFor}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          marginBottom: description ? 4 : 6,
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-sm)",
          lineHeight: 1.3,
          color: "var(--text-primary)",
        }}
      >
        <span>{label}</span>
        {hint && <InfoHint text={hint} about={label} />}
      </LabelTag>
      {description && (
        <div
          style={{
            marginBottom: 8,
            fontFamily: "var(--font-pixel-line)",
            fontSize: "var(--text-xs)",
            lineHeight: 1.4,
            color: "var(--text-secondary)",
          }}
        >
          {description}
        </div>
      )}
      {children}
    </div>
  );
}

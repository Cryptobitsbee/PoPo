import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  User,
  SignOut,
  Download,
  DownloadSimple,
  ArrowRight,
  Flag,
} from "@phosphor-icons/react";
import { invoke } from "@tauri-apps/api/core";
import type { MicDevice } from "@popo/shared-types";
import { useSettingsStore } from "../store/settingsStore";
import { useHotkeyStatusStore } from "../store/hotkeyStatusStore";
import { applyStartAtLogin } from "../lib/startAtLogin";
import { useAuthStore } from "../store/authStore";
import { allSessionsNow } from "../lib/allSessions";
import { signInWithGoogle, signOut as fbSignOut } from "../lib/firebase";
import { useModesStore } from "../store/modesStore";
import PageShell from "../components/layout/PageShell";
import SettingsGroup from "../components/settings/SettingsGroup";
import SettingRow from "../components/settings/SettingRow";
import SettingsTabs, {
  panelId,
  tabId,
  type SettingsTab,
} from "../components/settings/SettingsTabs";
import GCPSetup from "../components/settings/GCPSetup";
import GeminiSetup from "../components/settings/GeminiSetup";
import CloudHint from "../components/settings/CloudHint";
import PasteOverridesEditor from "../components/settings/PasteOverridesEditor";
import AccountDangerZone from "../components/settings/AccountDangerZone";
import Toggle from "../components/shared/Toggle";
import Select from "../components/shared/Select";
import SegmentedControl from "../components/shared/SegmentedControl";
import HotkeyInput from "../components/shared/HotkeyInput";
import Button from "../components/shared/Button";

/**
 * SettingsPage — brief §3 Settings.
 *
 *   Max-width 600px (center when window wide).
 *   Title "Settings".
 *   Groups: RECORDING · TRANSCRIPTION · PASTE · PRIVACY · SOUND ·
 *           SYSTEM · GCP SETUP · ACCOUNT.
 *
 * Phase 4 [12] ships the full row grammar + localStorage persistence.
 * Real Rust IPC for settings replaces the persistence hook in
 * Phase 2 [6].
 */

const LANGUAGE_OPTIONS: {
  value: string;
  label: string;
  description?: string;
}[] = [
  {
    value: "auto",
    label: "Auto-detect",
    description: "Detects across 85+ languages, switches mid-sentence",
  },

  // ── Supported ──────────────────────────────────────────────
  // Google's own readiness rating for Gemini 3.5 Transcribe. These
  // are the locales it is fully tuned for.
  { value: "en-US", label: "English (US)", description: "Supported" },
  { value: "en-GB", label: "English (UK)", description: "Supported" },
  { value: "en-IN", label: "English (India)", description: "Supported" },
  { value: "en-AU", label: "English (Australia)", description: "Supported" },
  { value: "hi-IN", label: "Hindi", description: "Supported" },
  { value: "es-ES", label: "Spanish (Spain)", description: "Supported" },
  { value: "es-US", label: "Spanish (US)", description: "Supported" },
  { value: "fr-FR", label: "French", description: "Supported" },
  { value: "fr-CA", label: "French (Canada)", description: "Supported" },
  { value: "de-DE", label: "German", description: "Supported" },
  { value: "it-IT", label: "Italian", description: "Supported" },
  { value: "pt-BR", label: "Portuguese (Brazil)", description: "Supported" },
  { value: "pt-PT", label: "Portuguese (Portugal)", description: "Supported" },
  { value: "nl-NL", label: "Dutch", description: "Supported" },
  { value: "pl-PL", label: "Polish", description: "Supported" },
  { value: "ro-RO", label: "Romanian", description: "Supported" },
  { value: "ru-RU", label: "Russian", description: "Supported" },
  { value: "uk-UA", label: "Ukrainian", description: "Supported" },
  { value: "hr-HR", label: "Croatian", description: "Supported" },
  { value: "ca-ES", label: "Catalan", description: "Supported" },
  { value: "da-DK", label: "Danish", description: "Supported" },
  { value: "fi-FI", label: "Finnish", description: "Supported" },
  { value: "sv-SE", label: "Swedish", description: "Supported" },
  { value: "el-GR", label: "Greek", description: "Supported" },
  { value: "tr-TR", label: "Turkish", description: "Supported" },
  { value: "ja-JP", label: "Japanese", description: "Supported" },
  { value: "ko-KR", label: "Korean", description: "Supported" },
  {
    value: "cmn-Hans-CN",
    label: "Mandarin Chinese (Simplified)",
    description: "Supported",
  },
  { value: "vi-VN", label: "Vietnamese", description: "Supported" },

  // ── Experimental ───────────────────────────────────────────
  // Recognised, but Google rates accuracy as experimental. Note that
  // Tamil is absent from this model entirely, so it is not listed.
  { value: "bn-IN", label: "Bengali (India)", description: "Experimental" },
  {
    value: "bn-BD",
    label: "Bengali (Bangladesh)",
    description: "Experimental",
  },
  { value: "te-IN", label: "Telugu", description: "Experimental" },
  { value: "mr-IN", label: "Marathi", description: "Experimental" },
  { value: "gu-IN", label: "Gujarati", description: "Experimental" },
  { value: "kn-IN", label: "Kannada", description: "Experimental" },
  { value: "ml-IN", label: "Malayalam", description: "Experimental" },
  { value: "pa-IN", label: "Punjabi", description: "Experimental" },
  {
    value: "pa-Guru-IN",
    label: "Punjabi (Gurmukhi)",
    description: "Experimental",
  },
  { value: "or-IN", label: "Oriya", description: "Experimental" },
  { value: "as-IN", label: "Assamese", description: "Experimental" },
  { value: "sd-Arab-IN", label: "Sindhi (Arabic)", description: "Experimental" },
  { value: "ne-NP", label: "Nepali", description: "Experimental" },
  { value: "ar-EG", label: "Arabic (Egypt)", description: "Experimental" },
  { value: "fa-IR", label: "Farsi", description: "Experimental" },
  { value: "he-IL", label: "Hebrew", description: "Experimental" },
  { value: "id-ID", label: "Indonesian", description: "Experimental" },
  { value: "jv-ID", label: "Javanese", description: "Experimental" },
  { value: "ms-MY", label: "Malay", description: "Experimental" },
  { value: "fil-PH", label: "Filipino", description: "Experimental" },
  { value: "ceb", label: "Cebuano", description: "Experimental" },
  { value: "th-TH", label: "Thai", description: "Experimental" },
  { value: "km-KH", label: "Khmer", description: "Experimental" },
  { value: "my-MM", label: "Burmese", description: "Experimental" },
  {
    value: "yue-Hant-HK",
    label: "Cantonese (Traditional)",
    description: "Experimental",
  },
  { value: "cs-CZ", label: "Czech", description: "Experimental" },
  { value: "sk-SK", label: "Slovak", description: "Experimental" },
  { value: "sl-SI", label: "Slovenian", description: "Experimental" },
  { value: "hu-HU", label: "Hungarian", description: "Experimental" },
  { value: "bg-BG", label: "Bulgarian", description: "Experimental" },
  {
    value: "rup-BG",
    label: "Bulgarian (Aromanian)",
    description: "Experimental",
  },
  { value: "sr-RS", label: "Serbian", description: "Experimental" },
  { value: "bs-BA", label: "Bosnian", description: "Experimental" },
  { value: "mk-MK", label: "Macedonian", description: "Experimental" },
  { value: "et-EE", label: "Estonian", description: "Experimental" },
  { value: "lv-LV", label: "Latvian", description: "Experimental" },
  { value: "lt-LT", label: "Lithuanian", description: "Experimental" },
  { value: "be-BY", label: "Belarusian", description: "Experimental" },
  { value: "nb-NO", label: "Norwegian", description: "Experimental" },
  { value: "is-IS", label: "Icelandic", description: "Experimental" },
  { value: "gl-ES", label: "Galician", description: "Experimental" },
  {
    value: "es-419",
    label: "Spanish (Latin America)",
    description: "Experimental",
  },
  { value: "mt-MT", label: "Maltese", description: "Experimental" },
  { value: "hy-AM", label: "Armenian", description: "Experimental" },
  { value: "ka-GE", label: "Georgian", description: "Experimental" },
  { value: "az-AZ", label: "Azerbaijani", description: "Experimental" },
  { value: "kk-KZ", label: "Kazakh", description: "Experimental" },
  { value: "ky-KG", label: "Kyrgyz", description: "Experimental" },
  { value: "uz-UZ", label: "Uzbek", description: "Experimental" },
  { value: "tg-TJ", label: "Tajik", description: "Experimental" },
  { value: "mn-MN", label: "Mongolian", description: "Experimental" },
  { value: "af-ZA", label: "Afrikaans", description: "Experimental" },
  { value: "am-ET", label: "Amharic", description: "Experimental" },
  { value: "sw-KE", label: "Swahili (Kenya)", description: "Experimental" },
  { value: "ha-NG", label: "Hausa", description: "Experimental" },
  { value: "ln-CD", label: "Lingala", description: "Experimental" },
  { value: "kea-CV", label: "Kabuverdianu", description: "Experimental" },
];

const MIC_FALLBACK: MicDevice[] = [
  { id: "", name: "System default microphone", isDefault: true },
];

const SILENCE_OPTIONS = [
  { value: "0", label: "Off" },
  { value: "1", label: "1 second" },
  { value: "2", label: "2 seconds" },
  { value: "3", label: "3 seconds" },
  { value: "5", label: "5 seconds" },
  { value: "8", label: "8 seconds" },
];

type SettingsTabId = "dictation" | "formatting" | "cloud" | "privacy" | "general";

const TAB_KEY = "popo:settings-tab";
const TAB_IDS: SettingsTabId[] = ["dictation", "formatting", "cloud", "privacy", "general"];

/** The tab open last in this session, so coming back to Settings keeps your place. */
function initialTab(): SettingsTabId {
  try {
    const saved = sessionStorage.getItem(TAB_KEY) as SettingsTabId | null;
    return saved && TAB_IDS.includes(saved) ? saved : "dictation";
  } catch {
    return "dictation";
  }
}

function rememberTab(id: SettingsTabId): void {
  try {
    sessionStorage.setItem(TAB_KEY, id);
  } catch {
    // ignore
  }
}

export default function SettingsPage() {
  const [tab, setTab] = useState<SettingsTabId>(initialTab);
  const bodyRef = useRef<HTMLDivElement>(null);
  const selectTab = (next: SettingsTabId) => {
    setTab(next);
    rememberTab(next);
    bodyRef.current?.scrollTo({ top: 0 });
  };
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const gcp = useSettingsStore((s) => s.gcp);
  const modes = useModesStore((s) => s.modes);

  // Real mic list from cpal via Rust. Loaded on mount; refreshed when
  // the user flips the dropdown open (cheap call). Falls back to a
  // single "System default" row if Rust isn't reachable (plain Vite
  // preview) so the UI still renders.
  const [micDevices, setMicDevices] = useState<MicDevice[]>(MIC_FALLBACK);
  useEffect(() => {
    let cancelled = false;
    invoke<MicDevice[]>("cmd_list_mics")
      .then((list) => {
        if (!cancelled && Array.isArray(list) && list.length > 0) {
          // A chosen mic that isn't connected right now stays chosen:
          // earbuds that are off are not a reason to forget them. Rust
          // records from the Windows default until they are back, and
          // the row's hint says so.
          setMicDevices(list);
        }
      })
      .catch((e) => {
        // eslint-disable-next-line no-console
        console.warn("[popo] cmd_list_mics failed:", e);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Non-blocking error shown under the HotkeyInput when Rust rejects
  // a new combo (unparseable or registration conflict). Cleared when
  // the user picks a different hotkey.
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);
  // Set when the saved shortcut was refused at start-up or after sync.
  const savedHotkeyError = useHotkeyStatusStore((s) => s.error);
  const [startAtLoginError, setStartAtLoginError] = useState<string | null>(
    null,
  );

  // ── Check for updates button (System group) ──
  // Rust picks the page: the Microsoft Store listing for a Store
  // install (the Store updates it), GitHub Releases otherwise. The
  // status state is kept so a real updater can be wired in later
  // without reshuffling the UI.
  const [updateStatus, setUpdateStatus] = useState<
    "idle" | "checking" | "current" | "error"
  >("idle");
  const [updateError, setUpdateError] = useState<string | null>(null);

  const handleCheckUpdates = async () => {
    setUpdateStatus("checking");
    setUpdateError(null);
    try {
      await invoke("cmd_open_updates");
      // We don't actually know if the user updated — reset to idle.
      setUpdateStatus("idle");
    } catch (e) {
      setUpdateStatus("error");
      setUpdateError(e instanceof Error ? e.message : String(e));
    }
  };

  // ── Report a problem (System group) ──
  // Store policy 11.16: users must be able to report problems with
  // AI-generated text to the developer.
  const handleReportProblem = async () => {
    try {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl("https://github.com/Cryptobitsbee/PoPo/issues/new/choose");
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn("[popo] could not open the issue page:", e);
    }
  };

  // ── Export history (Privacy group) ──
  const [exporting, setExporting] = useState(false);

  const handleExport = async () => {
    setExporting(true);
    try {
      // Every session, including those older than History has loaded.
      const sessions = await allSessionsNow();
      if (sessions.length === 0) {
        alert("No sessions to export yet.");
        setExporting(false);
        return;
      }
      const suggested = `popo-history-${new Date().toISOString().slice(0, 10)}.json`;
      // Build both representations before opening the trusted Rust-side
      // save dialog. Rust chooses the matching contents from the user-
      // approved .json/.txt extension and performs the write itself.
      const payload = {
        exportedAt: new Date().toISOString(),
        appVersion: "0.2.0",
        sessionCount: sessions.length,
        sessions: sessions.map((s) => ({
          id: s.id,
          createdAt: s.createdAt,
          durationMs: s.durationMs,
          wordCount: s.wordCount,
          language: s.language,
          appName: s.appName,
          modeId: s.modeId,
          rawTranscript: s.rawTranscript,
          formattedTranscript: s.formattedTranscript,
          expandedSnippets: s.expandedSnippets,
        })),
      };
      const jsonContents = JSON.stringify(payload, null, 2);
      const textContents = sessions
        .map(
          (s) =>
            `[${new Date(s.createdAt).toISOString()}] ${s.appName ?? "unknown"} \u2014 ${s.formattedTranscript ?? s.rawTranscript}`,
        )
        .join("\n\n");

      const result = await invoke<{
        bytesWritten: number;
        path: string;
      } | null>("cmd_export_history", {
        jsonContents,
        textContents,
        suggestedName: suggested,
      });
      if (result) {
        // eslint-disable-next-line no-console
        console.info(
          `[popo] exported ${result.bytesWritten} bytes to ${result.path}`,
        );
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      alert(`Export failed: ${msg}`);
    } finally {
      setExporting(false);
    }
  };

  // When the user changes the language in the Transcription group,
  // immediately tell Rust so the next dictation uses the right locale.
  // useApplySettingsToRust sends the language to Rust.
  const handleLanguageChange = (language: string) => update({ language });

  const handleHotkeyChange = async (hotkey: string) => {
    setHotkeyError(null);
    try {
      await invoke("cmd_set_hotkey", { hotkey });
      useHotkeyStatusStore.getState().setError(null);
      update({ hotkey });
    } catch (e) {
      setHotkeyError(String(e));
    }
  };

  // System default's actual resolved name (e.g. "OnePlus Buds 3" if
  // earphones are connected, or "Microphone Array" for the built-in).
  // Surfaced both inline on the "System default" dropdown row AND
  // in the SettingRow description below, so the user always knows
  // what popo will actually capture from when nothing is pinned.
  const systemDefaultResolvedName = micDevices.find(
    (d) => d.id !== "" && d.isDefault,
  )?.name;

  const micOptions = micDevices.map((d) => ({
    value: d.id,
    label: d.name,
    description:
      d.id === ""
        ? systemDefaultResolvedName
          ? `→ ${systemDefaultResolvedName}`
          : undefined
        : d.isDefault
          ? "Current system default"
          : undefined,
  }));

  const modeOptions = modes.length
    ? modes.map((m) => ({ value: m.id, label: m.name }))
    : [{ value: "mode-auto", label: "Auto" }];

  // Settings is split into tabs, each short enough to read at a glance.
  // Every panel stays mounted (hidden when not selected), so the Google
  // Cloud setup's effects and any result on screen behave as before.
  const gcpReady = Boolean(gcp.serviceAccountJsonPath && gcp.projectId.trim());
  const tabs: SettingsTab<SettingsTabId>[] = [
    { id: "dictation", label: "Dictation" },
    { id: "formatting", label: "AI formatting" },
    { id: "cloud", label: "Google Cloud", note: gcpReady ? undefined : "Not set up" },
    { id: "privacy", label: "Privacy & account" },
    { id: "general", label: "General" },
  ];

  const panel = (id: SettingsTabId) => ({
    role: "tabpanel" as const,
    id: panelId(id),
    "aria-labelledby": tabId(id),
    hidden: tab !== id,
  });

  return (
    <PageShell
      maxWidth={680}
      bodyRef={bodyRef}
      header={
        <>
      <h1
        style={{
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-xl)",
          lineHeight: 1.1,
          fontWeight: 500,
          color: "var(--text-primary)",
          margin: 0,
        }}
      >
        Settings
      </h1>
      <SettingsTabs tabs={tabs} value={tab} onChange={selectTab} />
        </>
      }
    >
      {/* ── DICTATION ──────────────────────────── */}
      <div {...panel("dictation")}>
        <SettingsGroup label="Recording" first>
        <SettingRow
          label="Hotkey"
          description={
            (hotkeyError ?? savedHotkeyError)
              ? `Rejected: ${hotkeyError ?? savedHotkeyError}`
              : "Hold anywhere. Release to paste."
          }
        >
          <HotkeyInput value={settings.hotkey} onChange={handleHotkeyChange} />
        </SettingRow>
        <SettingRow label="Mode" description="Hold to talk, or tap to toggle.">
          <SegmentedControl
            value={settings.recordingMode}
            onChange={(recordingMode) => update({ recordingMode })}
            options={[
              { value: "push-to-talk", label: "Push to talk" },
              { value: "toggle", label: "Toggle" },
            ]}
            aria-label="Recording mode"
          />
        </SettingRow>
        <SettingRow
          label="Microphone"
          hint={(() => {
            if (settings.micDeviceId) {
              const picked = micDevices.find(
                (d) => d.id === settings.micDeviceId,
              );
              return picked
                ? `Capturing from ${picked.name}.`
                : `Selected mic isn't connected. PoPo records from ${systemDefaultResolvedName ?? "the Windows default"} until it's back.`;
            }
            return systemDefaultResolvedName
              ? `System default — capturing from ${systemDefaultResolvedName}.`
              : "Follows Windows default.";
          })()}
        >
          <Select
            value={settings.micDeviceId ?? ""}
            options={micOptions}
            onChange={(v) => update({ micDeviceId: v === "" ? null : v })}
            aria-label="Input device"
            minWidth={240}
          />
        </SettingRow>
        <SettingRow
          label="Silence timeout"
          description="Auto-stops Toggle mode after this much silence."
        >
          <Select
            value={String(settings.silenceDetectionSeconds)}
            options={SILENCE_OPTIONS}
            onChange={(v) => update({ silenceDetectionSeconds: Number(v) })}
            aria-label="Silence detection"
            minWidth={140}
          />
        </SettingRow>
        <SettingRow
          label="Language"
          description={
            settings.language === "auto"
              ? "Detected automatically."
              : "Only this language."
          }
          last
        >
          <Select
            value={settings.language}
            options={LANGUAGE_OPTIONS}
            onChange={handleLanguageChange}
            aria-label="Language"
          />
        </SettingRow>
        </SettingsGroup>

        <SettingsGroup label="Paste">
        <SettingRow
          label="Leave on clipboard"
          description="Keep the transcript copied after pasting."
        >
          <Toggle
            checked={!settings.restoreClipboard}
            onChange={(keep) => update({ restoreClipboard: !keep })}
            label="Leave on clipboard"
          />
        </SettingRow>
        {/* Per-app paste keystroke overrides. Renders its own full-
            width block (label + list + add button) directly inside the
            group — see GCPSetup for the same "unwrapped" pattern. */}
        <PasteOverridesEditor />
        </SettingsGroup>

      </div>

      {/* ── AI FORMATTING ──────────────────────── */}
      <div {...panel("formatting")}>
        <SettingsGroup first>
        <SettingRow
          label="Auto-format"
          hint={
            settings.autoFormat
              ? gcp.geminiProvider === "vertex"
                ? gcp.serviceAccountJsonPath && gcp.projectId.trim()
                  ? "On. Each transcript is polished through Gemini 3.5 Flash-Lite on Vertex AI using the active mode's prompt. The selected GCP JSON must remain available."
                  : "On, but Vertex AI needs your Google Cloud key. Set it up in the Google Cloud tab."
                : gcp.geminiApiKey
                  ? "On. Each transcript is polished through Gemini 3.5 Flash-Lite on AI Studio using the active mode's prompt."
                  : "On, but no AI Studio API key is set yet, so modes other than Auto fall back to Auto. Add a key below or switch the provider to Vertex AI."
              : "Off. Transcripts paste as spoken, with no AI cleanup. Modes, app rules and mode shortcuts don't apply; snippets still expand."
          }
        >
          <Toggle
            checked={settings.autoFormat}
            onChange={(autoFormat) => update({ autoFormat })}
            label="Auto-format"
          />
        </SettingRow>
        {settings.autoFormat && (
          <SettingRow
            label="Formatting mode"
            description="Edit prompts in Modes."
          >
            <Select
              value={settings.defaultModeId ?? modeOptions[0].value}
              options={modeOptions}
              onChange={(defaultModeId) => update({ defaultModeId })}
              aria-label="Formatting mode"
            />
          </SettingRow>
        )}


        {/* AI provider (AI Studio vs Vertex AI) + key/region + a
            single connection test. Lives in its own component so the
            rows stay tidy and the Vertex setup guide has a home. */}
        {settings.autoFormat && <GeminiSetup />}
        </SettingsGroup>
      </div>

      {/* ── GOOGLE CLOUD ───────────────────────── */}
      <div {...panel("cloud")}>
        <SettingsGroup first>
          <GCPSetup />
        </SettingsGroup>
      </div>

      {/* ── PRIVACY & ACCOUNT ──────────────────── */}
      <div {...panel("privacy")}>
        <SettingsGroup label="Privacy" first>
        <SettingRow
          label="Store audio"
          description={
            <>
              Save the recording with each transcript. Turning this off
              keeps recordings you already have.
              <CloudHint
                when="signed-in"
                inlineNote={
                  settings.privacyMode
                    ? "Kept on this PC only, because Keep sessions local is on."
                    : "Also backed up to your Google account."
                }
                signedOutNote="Local only. Sign in to back up."
              />
            </>
          }
        >
          <Toggle
            checked={settings.storeAudio}
            onChange={(storeAudio) => update({ storeAudio })}
            label="Store audio"
          />
        </SettingRow>
        <SettingRow
          label="Keep sessions local"
          hint="Don't sync transcripts or recordings to the cloud. Settings, modes, snippets and the dictionary still sync."
        >
          <Toggle
            checked={settings.privacyMode}
            onChange={(privacyMode) => update({ privacyMode })}
            label="Privacy mode"
          />
        </SettingRow>
        <SettingRow
          label="Export history"
          hint="Save all your session transcripts as a JSON file. Useful for backup or migrating to another app."
          last
        >
          <Button
            variant="subtle"
            iconLeft={<DownloadSimple size={14} weight="regular" />}
            onClick={handleExport}
            disabled={exporting}
          >
            {exporting ? "Exporting\u2026" : "Export\u2026"}
          </Button>
        </SettingRow>
        </SettingsGroup>

        <SettingsGroup label="Account">
        <AccountRow />
        {/* Danger zone renders below the account row as a full-width
            block. Hides itself when the user is signed out. */}
        <AccountDangerZone />
        </SettingsGroup>
      </div>

      {/* ── GENERAL ────────────────────────────── */}
      <div {...panel("general")}>
        <SettingsGroup first>
        <SettingRow
          label="Start at login"
          description={
            startAtLoginError
              ? `Couldn't change this: ${startAtLoginError}`
              : "Launch popo with Windows."
          }
        >
          <Toggle
            checked={settings.startAtLogin}
            onChange={(startAtLogin) => {
              void applyStartAtLogin(startAtLogin).then(setStartAtLoginError);
            }}
            label="Start at login"
          />
        </SettingRow>

        <SettingRow
          label="Sound effects"
          description="Ping on record, chime on paste."
        >
          <Toggle
            checked={settings.soundEffects}
            onChange={(soundEffects) => update({ soundEffects })}
            label="Sound effects"
          />
        </SettingRow>

        <SettingRow
          label="Check for updates"
          description={
            updateStatus === "checking"
              ? "Checking\u2026"
              : updateStatus === "current"
                ? "You're on the latest version."
                : updateStatus === "error"
                  ? (updateError ??
                    "Couldn't check \u2014 check your connection.")
                  : "Opens the page where new popo versions are published."
          }
        >
          <Button
            variant="subtle"
            iconLeft={<Download size={14} weight="regular" />}
            onClick={handleCheckUpdates}
            disabled={updateStatus === "checking"}
          >
            {updateStatus === "checking"
              ? "Checking\u2026"
              : "Check for updates"}
          </Button>
        </SettingRow>

        <SettingRow
          label="Report a problem"
          description="Report a bug, or a problem with text rewritten by AI. Opens popo's issue page on GitHub."
          last
        >
          <Button
            variant="subtle"
            iconLeft={<Flag size={14} weight="regular" />}
            onClick={handleReportProblem}
          >
            Report
          </Button>
        </SettingRow>
        </SettingsGroup>
      </div>

      {/* Bottom breathing room so last row doesn't hug the viewport bottom */}
      <div style={{ height: "var(--sp-12)" }} />
    </PageShell>
  );
}

// ─── Account row ────────────────────────────────────

/**
 * Live Account row inside the Settings page. Mirrors the four
 * authStore states:
 *   - `loading`      → subtle placeholder label
 *   - `unconfigured` → "Firebase not configured" hint, disabled
 *   - `signed-out`   → pill says "Not signed in" + real sign-in button
 *   - `signed-in`    → pill shows display name + sign-out button +
 *                      link to the fuller Account page
 *
 * Uses the same signInWithGoogle / signOut helpers the AccountPage
 * uses, so the Tauri system-browser OAuth flow fires here too.
 */
function AccountRow() {
  const navigate = useNavigate();
  const status = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  const authError = useAuthStore((s) => s.error);
  const setAuthError = useAuthStore((s) => s.setError);
  const [busy, setBusy] = useState(false);

  const handleSignIn = async () => {
    setAuthError(null);
    setBusy(true);
    try {
      await signInWithGoogle();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setAuthError(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    setBusy(true);
    try {
      await fbSignOut();
    } finally {
      setBusy(false);
    }
  };

  if (status === "loading") {
    return (
      <SettingRow label="Signed in" description="Checking your account…" last>
        <span />
      </SettingRow>
    );
  }

  if (status === "unconfigured") {
    return (
      <SettingRow
        label="Signed in"
        description="Firebase is not configured. Local usage still works; cross-device sync is off."
        last
      >
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "0 10px",
            height: 28,
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            borderRadius: "var(--radius-pill)",
            fontFamily: "var(--font-pixel-grid)",
            fontSize: "var(--text-xs)",
            color: "var(--text-secondary)",
          }}
        >
          <User size={12} color="var(--text-ghost)" />
          Unconfigured
        </span>
      </SettingRow>
    );
  }

  if (status === "signed-in" && user) {
    return (
      <SettingRow
        label="Signed in"
        description={authError ?? (user.email || "Synced via Google.")}
        last
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Button
            variant="ghost"
            iconRight={<ArrowRight size={12} weight="regular" />}
            onClick={() => navigate("/account")}
          >
            Manage
          </Button>
          <Button
            variant="ghost"
            iconLeft={<SignOut size={14} weight="regular" />}
            disabled={busy}
            onClick={handleSignOut}
          >
            {busy ? "Signing out…" : "Sign out"}
          </Button>
        </div>
      </SettingRow>
    );
  }

  // signed-out
  return (
    <SettingRow
      label="Signed in"
      description={
        authError ??
        "Sign in to sync sessions, modes, and settings across devices."
      }
      last
    >
      <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "0 10px",
            height: 28,
            background: "var(--bg-elevated)",
            border: "1px solid var(--border-subtle)",
            borderRadius: "var(--radius-pill)",
            fontFamily: "var(--font-pixel-grid)",
            fontSize: "var(--text-xs)",
            color: "var(--text-secondary)",
          }}
        >
          <User size={12} color="var(--text-ghost)" />
          Not signed in
        </span>
        <Button
          variant="subtle"
          iconLeft={<SignOut size={14} weight="regular" />}
          disabled={busy}
          onClick={handleSignIn}
        >
          {busy ? "Signing in…" : "Sign in with Google"}
        </Button>
      </div>
    </SettingRow>
  );
}

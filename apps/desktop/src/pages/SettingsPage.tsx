import { useEffect, useRef, useState } from "react";
import { Download, DownloadSimple, Flag } from "@phosphor-icons/react";
import { invoke } from "@tauri-apps/api/core";
import type { MicDevice } from "@popo/shared-types";
import { useSettingsStore } from "../store/settingsStore";
import { useHotkeyStatusStore } from "../store/hotkeyStatusStore";
import { useStartAtLogin } from "../lib/startAtLogin";
import { useHistoryStore } from "../store/historyStore";
import { useModesStore } from "../store/modesStore";
import { TRANSCRIBE_LANGUAGE_OPTIONS } from "../lib/languages";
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
import PasteOverridesEditor from "../components/settings/PasteOverridesEditor";
import DeleteLocalData from "../components/settings/DeleteLocalData";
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
 *   Tabs: Dictation · AI formatting · Google Cloud · Privacy · General.
 *
 * Phase 4 [12] ships the full row grammar + localStorage persistence.
 * Real Rust IPC for settings replaces the persistence hook in
 * Phase 2 [6].
 */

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
  // Set when the saved shortcut was refused at start-up.
  const savedHotkeyError = useHotkeyStatusStore((s) => s.error);
  const startAtLogin = useStartAtLogin();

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
      const sessions = useHistoryStore.getState().sessions;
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
        appVersion: "0.3.0",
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
    { id: "privacy", label: "Privacy" },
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
          label="Shortcut"
          description={
            (hotkeyError ?? savedHotkeyError)
              ? `This shortcut can't be used: ${hotkeyError ?? savedHotkeyError}. Pick another.`
              : settings.recordingMode === "toggle"
                ? "Press it in any app to start, and again to paste."
                : "Hold it in any app while you talk. Release to paste."
          }
        >
          <HotkeyInput value={settings.hotkey} onChange={handleHotkeyChange} />
        </SettingRow>
        <SettingRow
          label="Recording style"
          description="Hold the shortcut while you talk, or tap it to start and stop."
        >
          <SegmentedControl
            value={settings.recordingMode}
            onChange={(recordingMode) => update({ recordingMode })}
            options={[
              { value: "push-to-talk", label: "Push to talk" },
              { value: "toggle", label: "Toggle" },
            ]}
            aria-label="Recording style"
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
            aria-label="Microphone"
            minWidth={240}
          />
        </SettingRow>
        <SettingRow
          label="Silence timeout"
          description="With Toggle, recording stops after this much silence."
        >
          <Select
            value={String(settings.silenceDetectionSeconds)}
            options={SILENCE_OPTIONS}
            onChange={(v) => update({ silenceDetectionSeconds: Number(v) })}
            aria-label="Silence timeout"
            minWidth={140}
          />
        </SettingRow>
        <SettingRow
          label="Main language"
          description={
            settings.language === "auto"
              ? "Detected automatically, even mid-sentence."
              : "Improves accuracy for this language. Others still come through."
          }
          last
        >
          <Select
            value={settings.language}
            options={TRANSCRIBE_LANGUAGE_OPTIONS}
            onChange={handleLanguageChange}
            aria-label="Main language"
          />
        </SettingRow>
        </SettingsGroup>

        <SettingsGroup label="Selected text">
        <SettingRow
          label="Edit by voice"
          description="Select text in any app, use your shortcut and say what to change, like “make this a list”. Ctrl+Z undoes it. Needs your Google key."
          last
        >
          <Toggle
            checked={settings.voiceEdit}
            onChange={(voiceEdit) => update({ voiceEdit })}
            label="Edit selected text by voice"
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
                  ? "On. Gemini 3.5 Flash-Lite on Vertex AI rewrites each transcript with the active mode's prompt. Keep your Google Cloud key file where it is."
                  : "On, but Vertex AI needs your Google Cloud key. Add it in the Google Cloud tab."
                : gcp.geminiApiKey
                  ? "On. Gemini 3.5 Flash-Lite on AI Studio rewrites each transcript with the active mode's prompt."
                  : "On, but there is no AI Studio key yet, so every mode works like Auto. Add a key below, or switch the provider to Vertex AI."
              : "Off. Transcripts paste as spoken, without AI cleanup. Modes, app rules and mode shortcuts don't apply; snippets still expand."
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
            label="Default mode"
            description="Used when no app rule or mode shortcut picks another. Edit modes on the Modes page."
          >
            <Select
              value={settings.defaultModeId ?? modeOptions[0].value}
              options={modeOptions}
              onChange={(defaultModeId) => update({ defaultModeId })}
              aria-label="Default mode"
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

      {/* ── PRIVACY ────────────────────────────── */}
      <div {...panel("privacy")}>
        <SettingsGroup label="Your data" first>
        <SettingRow
          label="Where your data is"
          description="Your history, recordings, modes, snippets, dictionary and settings stay on this PC. To transcribe, PoPo sends your voice to your own Google Cloud project. With Auto-format on, the text goes to Vertex AI or AI Studio."
        >
          {null}
        </SettingRow>
        <SettingRow
          label="Store audio"
          description="Keep the recording of each dictation on this PC. Turning this off keeps recordings you already have."
        >
          <Toggle
            checked={settings.storeAudio}
            onChange={(storeAudio) => update({ storeAudio })}
            label="Store audio"
          />
        </SettingRow>
        <SettingRow
          label="Export history"
          hint="Saves every transcript to one file (JSON or text), for a backup or to move to another app."
          last
        >
          <Button
            variant="subtle"
            iconLeft={<DownloadSimple size={14} weight="regular" />}
            onClick={handleExport}
            busy={exporting}
          >
            {exporting ? "Exporting\u2026" : "Export\u2026"}
          </Button>
        </SettingRow>

        {/* Full-width block, rendered unwrapped like GCPSetup. */}
        <DeleteLocalData />
        </SettingsGroup>
      </div>

      {/* ── GENERAL ────────────────────────────── */}
      <div {...panel("general")}>
        <SettingsGroup first>
        <SettingRow
          label="Start at login"
          description={
            startAtLogin.error
              ? `Couldn't change this: ${startAtLogin.error}`
              : "Launch PoPo with Windows."
          }
        >
          <Toggle
            checked={startAtLogin.checked}
            busy={startAtLogin.busy}
            onChange={startAtLogin.toggle}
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
                    "Couldn't reach GitHub. Check your connection and try again.")
                  : "Opens the page where new PoPo versions are published."
          }
        >
          <Button
            variant="subtle"
            iconLeft={<Download size={14} weight="regular" />}
            onClick={handleCheckUpdates}
            busy={updateStatus === "checking"}
          >
            {updateStatus === "checking"
              ? "Checking\u2026"
              : "Check for updates"}
          </Button>
        </SettingRow>

        <SettingRow
          label="Report a problem"
          description="Report a bug, or a problem with text rewritten by AI. Opens PoPo's issue page on GitHub."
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

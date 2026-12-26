import { CaretUp } from "@phosphor-icons/react";
import Toggle from "../shared/Toggle";
import PopoMark from "../layout/PopoMark";
import SettingRow from "../settings/SettingRow";
import { useStartAtLogin } from "../../lib/startAtLogin";
import { KeyCombo, Stage, StepHeader } from "./setupParts";

/**
 * Step 4: the shortcut to remember, and how PoPo runs from now on: start
 * with Windows, and where to find it later. The rows are
 * the Settings page's own rows, so the next screen already looks
 * familiar. The other shortcuts (Esc, Ctrl+Shift+M) are taught by the
 * pill's own hints during the first dictations (pill/FirstRunHint).
 *
 * Start with Windows is shown on by default and applied through
 * settings → cmd_set_start_at_login, so the user sees and controls it
 * here (Microsoft Store policy 10.2.8 asks for consent before changing
 * startup behaviour).
 */
export default function FinishStep({ keys }: { keys: string[] }) {
  const startAtLogin = useStartAtLogin();

  return (
    <>
      <StepHeader title="PoPo is ready">
        Hold <KeyCombo keys={keys} /> in any app to dictate. PoPo keeps
        running after you close this window.
      </StepHeader>

      <Stage style={{ maxWidth: 600, margin: "0 auto", padding: "4px 24px" }}>
        <SettingRow
          label="Start PoPo when you sign in to Windows"
          description={
            startAtLogin.error
              ? `Couldn't change this: ${startAtLogin.error}`
              : "So the shortcut always works."
          }
        >
          <Toggle
            checked={startAtLogin.checked}
            busy={startAtLogin.busy}
            onChange={startAtLogin.toggle}
            label="Start PoPo when you sign in to Windows"
          />
        </SettingRow>
        <SettingRow
          label="Find PoPo in the system tray"
          description="Next to the clock. Right-click it to quit."
          last
        >
          <TrayGlyph />
        </SettingRow>
      </Stage>
    </>
  );
}

/** The tray's overflow arrow and the PoPo icon, as a recognisable cue. */
function TrayGlyph() {
  return (
    <div
      aria-hidden
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        height: 32,
        padding: "0 10px",
        background: "var(--bg-surface)",
        border: "1px solid var(--border-faint)",
        borderRadius: "var(--radius-button)",
        color: "var(--text-secondary)",
      }}
    >
      <CaretUp size={13} weight="bold" />
      <PopoMark size={18} />
    </div>
  );
}

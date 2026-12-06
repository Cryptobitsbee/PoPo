import { applyStartAtLogin } from "../../lib/startAtLogin";
import { useState, type ReactNode } from "react";
import { CaretUp, GoogleLogo } from "@phosphor-icons/react";
import Button from "../shared/Button";
import Toggle from "../shared/Toggle";
import PopoMark from "../layout/PopoMark";
import { useAuthStore } from "../../store/authStore";
import { useSettingsStore } from "../../store/settingsStore";
import { isFirebaseConfigured, signInWithGoogle } from "../../lib/firebase";
import { KeyCombo, StatusLine, StepHeader } from "./setupParts";

/**
 * Step 4: how PoPo runs from now on, the two choices that matter on day
 * one (start with Windows, optional sync), and the three shortcuts.
 *
 * Start with Windows is shown on by default and applied through
 * settings → cmd_set_start_at_login, so the user sees and controls it
 * here (Microsoft Store policy 10.2.8 asks for consent before changing
 * startup behaviour).
 */
export default function FinishStep({ keys }: { keys: string[] }) {
  const startAtLogin = useSettingsStore((s) => s.settings.startAtLogin);
  const [startError, setStartError] = useState<string | null>(null);

  return (
    <>
      <StepHeader title="PoPo is ready">
        PoPo keeps running after you close this window, so your shortcut works
        in every app.
      </StepHeader>

      <div>
        <Row
          title="Start PoPo when you sign in to Windows"
          detail={
            startError
              ? `Couldn't change this: ${startError}`
              : "Recommended, so the shortcut always works. You can change this in Settings."
          }
          control={
            <Toggle
              checked={startAtLogin}
              onChange={(value) => {
                void applyStartAtLogin(value).then(setStartError);
              }}
              label="Start PoPo when you sign in to Windows"
            />
          }
        />
        {isFirebaseConfigured && <SyncRow />}
        <Row
          title="Open PoPo from the system tray"
          detail="Select the PoPo icon next to the clock to open this window. Right-click it to quit."
          control={<TrayGlyph />}
          last
        />
      </div>

      <section
        aria-labelledby="setup-shortcuts"
        style={{ marginTop: "var(--sp-8)" }}
      >
        <h2
          id="setup-shortcuts"
          style={{
            margin: "0 0 var(--sp-3)",
            fontFamily: "var(--font-pixel-square)",
            fontSize: "var(--text-sm)",
            fontWeight: 500,
            color: "var(--text-primary)",
          }}
        >
          Shortcuts
        </h2>
        <dl
          style={{
            margin: 0,
            display: "grid",
            gridTemplateColumns: "max-content 1fr",
            columnGap: "var(--sp-6)",
            rowGap: "var(--sp-3)",
            alignItems: "center",
          }}
        >
          <Shortcut keys={keys}>Dictate</Shortcut>
          <Shortcut keys={["Ctrl", "Shift", "M"]}>
            Choose a mode for the next dictation
          </Shortcut>
          <Shortcut keys={["Esc"]}>Cancel a dictation</Shortcut>
        </dl>
      </section>
    </>
  );
}

function SyncRow() {
  const status = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signIn = async () => {
    setSigningIn(true);
    setError(null);
    try {
      await signInWithGoogle();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Sign-in did not finish. Try again.",
      );
    } finally {
      setSigningIn(false);
    }
  };

  const signedIn = status === "signed-in";

  return (
    <Row
      title="Sync with your Google account"
      detail={
        signedIn ? (
          <StatusLine tone="ok" style={{ fontSize: "var(--text-xs)" }}>
            Signed in as {user?.email ?? user?.displayName ?? "your account"}
          </StatusLine>
        ) : error ? (
          <StatusLine tone="error" style={{ fontSize: "var(--text-xs)" }}>
            {error}
          </StatusLine>
        ) : (
          "Optional. Keeps history, modes, snippets and your dictionary on all your PCs. The Google Cloud key stays on this one."
        )
      }
      control={
        signedIn ? null : (
          <Button
            variant="subtle"
            onClick={signIn}
            disabled={signingIn || status === "loading"}
            iconLeft={<GoogleLogo size={14} weight="bold" />}
          >
            {signingIn ? "Waiting for browser…" : "Sign in"}
          </Button>
        )
      }
    />
  );
}

function Row({
  title,
  detail,
  control,
  last,
}: {
  title: string;
  detail: ReactNode;
  control: ReactNode;
  last?: boolean;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--sp-6)",
        padding: "var(--sp-4) 0",
        borderBottom: last ? "none" : "1px solid var(--border-faint)",
      }}
    >
      <div
        style={{
          flex: 1,
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
          gap: 4,
        }}
      >
        <span
          style={{
            fontFamily: "var(--font-pixel-square)",
            fontSize: "var(--text-sm)",
            color: "var(--text-primary)",
          }}
        >
          {title}
        </span>
        <div
          style={{
            fontFamily: "var(--font-pixel-line)",
            fontSize: "var(--text-xs)",
            lineHeight: 1.6,
            color: "var(--text-secondary)",
          }}
        >
          {detail}
        </div>
      </div>
      {control && <div style={{ flexShrink: 0 }}>{control}</div>}
    </div>
  );
}

function Shortcut({ keys, children }: { keys: string[]; children: ReactNode }) {
  return (
    <>
      <dt style={{ margin: 0 }}>
        <KeyCombo keys={keys} />
      </dt>
      <dd
        style={{
          margin: 0,
          fontFamily: "var(--font-pixel-line)",
          fontSize: "var(--text-sm)",
          color: "var(--text-secondary)",
        }}
      >
        {children}
      </dd>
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

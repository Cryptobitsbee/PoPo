import type { ReactNode } from "react";
import { Clock, CloudCheck } from "@phosphor-icons/react";
import HotkeyDemo from "./HotkeyDemo";
import { StepHeader } from "./setupParts";

/** Step 1: what PoPo does, shown rather than described, and what setup needs. */
export default function WelcomeStep({ keys }: { keys: string[] }) {
  return (
    <>
      <StepHeader title="Welcome to PoPo">
        PoPo types what you say into any app on your PC. Hold a shortcut, speak,
        and let go.
      </StepHeader>

      <div
        style={{
          padding: "28px 24px 8px",
          background: "var(--bg-surface)",
          border: "1px solid var(--border-faint)",
          borderRadius: "var(--radius-card)",
        }}
      >
        <HotkeyDemo keys={keys} />
      </div>

      <ul
        aria-label="What setup involves"
        style={{
          listStyle: "none",
          margin: "var(--sp-6) 0 0",
          padding: 0,
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
          gap: "var(--sp-5) var(--sp-6)",
        }}
      >
        <Fact
          icon={<Clock size={16} weight="regular" />}
          title="About three minutes"
        >
          Connect Google Cloud, try one dictation, and you are done.
        </Fact>
        <Fact
          icon={<CloudCheck size={16} weight="regular" />}
          title="Your own Google Cloud project"
        >
          Speech is transcribed by Gemini in your project. Google bills it about
          $0.009 a minute.
        </Fact>
      </ul>
    </>
  );
}

function Fact({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <li style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
      <span
        aria-hidden
        style={{
          display: "inline-flex",
          marginTop: 1,
          color: "var(--text-secondary)",
          flexShrink: 0,
        }}
      >
        {icon}
      </span>
      <span style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <span
          style={{
            fontFamily: "var(--font-pixel-square)",
            fontSize: "var(--text-sm)",
            color: "var(--text-primary)",
          }}
        >
          {title}
        </span>
        <span
          style={{
            fontFamily: "var(--font-pixel-line)",
            fontSize: "var(--text-xs)",
            lineHeight: 1.6,
            color: "var(--text-secondary)",
          }}
        >
          {children}
        </span>
      </span>
    </li>
  );
}

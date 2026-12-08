import { motion } from "framer-motion";
import type { LanguageBucket } from "../../lib/stats-compute";
import { languageLabel } from "../../lib/languages";

/**
 * LanguageBreakdown — horizontal-bar list of session counts per language.
 *
 * Per brief §3 Stats:
 *   Label: "Languages"  GeistPixelSquare --text-sm --text-secondary
 *   Bar rows: language name (left) + bar (center, grows 0→value on mount)
 *     Bar: height 4px, bg --bg-elevated, fill --text-primary, radius 9999
 *     Staggered mount animation 60ms per row
 *   Count right: GeistPixelGrid --text-xs --text-ghost
 *
 * Animation: each row's bar fill grows from the left (scaleX 0 → 1) with a
 * 60ms-per-row stagger and 500ms ease-out-quart, on the first Stats visit
 * in a window only.
 */

export interface LanguageBreakdownProps {
  buckets: LanguageBucket[];
  /** Grow the bars in on mount (the first Stats visit). Default true. */
  animate?: boolean;
}

export default function LanguageBreakdown({
  buckets,
  animate = true,
}: LanguageBreakdownProps) {
  if (buckets.length === 0) return null;

  const maxSessions = Math.max(...buckets.map((b) => b.sessions), 1);

  return (
    <section style={{ marginTop: "var(--sp-10)" }}>
      <h2
        style={{
          margin: 0,
          marginBottom: "var(--sp-4)",
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-sm)",
          lineHeight: 1.2,
          fontWeight: 500,
          color: "var(--text-secondary)",
        }}
      >
        Languages
      </h2>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "var(--sp-3)",
        }}
      >
        {buckets.map((b, i) => (
          <LanguageBar
            key={b.language}
            language={b.language}
            sessions={b.sessions}
            fraction={b.sessions / maxSessions}
            delayMs={i * 60}
            animate={animate}
          />
        ))}
      </div>
    </section>
  );
}

function LanguageBar({
  language,
  sessions,
  fraction,
  delayMs,
  animate,
}: {
  language: string;
  sessions: number;
  fraction: number;
  delayMs: number;
  animate: boolean;
}) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "140px minmax(0, 1fr) 60px",
        alignItems: "center",
        gap: "var(--sp-3)",
      }}
    >
      <span
        style={{
          fontFamily: "var(--font-pixel-grid)",
          fontSize: "var(--text-xs)",
          color: "var(--text-secondary)",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
        title={languageLabel(language)}
      >
        {languageLabel(language)}
      </span>

      <div
        style={{
          height: 4,
          background: "var(--bg-elevated)",
          borderRadius: 9999,
          overflow: "hidden",
        }}
      >
        {/* Grows with scaleX from the left: a transform, so it skips
            layout on every frame and MotionConfig's reduced-motion
            setting shows the bar at its length at once. */}
        <motion.div
          initial={animate ? { scaleX: 0 } : false}
          animate={{ scaleX: 1 }}
          transition={{
            duration: 0.5,
            delay: delayMs / 1000,
            ease: [0.25, 1, 0.5, 1],
          }}
          style={{
            width: `${Math.max(2, fraction * 100)}%`,
            height: "100%",
            background: "var(--text-primary)",
            borderRadius: 9999,
            transformOrigin: "left center",
          }}
        />
      </div>

      <span
        style={{
          fontFamily: "var(--font-pixel-grid)",
          fontSize: "var(--text-xs)",
          // Session 54: ghost → secondary so the count is readable.
          color: "var(--text-secondary)",
          textAlign: "right",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {sessions}
      </span>
    </div>
  );
}

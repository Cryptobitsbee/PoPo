import { useEffect, useMemo, useState } from "react";
import { useAllSessions } from "../lib/allSessions";
import {
  computeMetrics,
  computeLanguageBuckets,
  computeWeekBuckets,
  formatCost,
  formatHoursCompact,
} from "../lib/stats-compute";
import PageShell from "../components/layout/PageShell";
import StatGrid from "../components/stats/StatGrid";
import StatCard from "../components/stats/StatCard";
import LanguageBreakdown from "../components/stats/LanguageBreakdown";
import WeekHeatmap from "../components/stats/WeekHeatmap";

/**
 * StatsPage — brief §3 Stats.
 *
 *   Title "Stats"
 *   4-metric grid: Total Words / Sessions / Hours / Est. Cost
 *   Language breakdown bars (staggered mount)
 *   Weekly heatmap (7 DotMatrix cells, opacity by intensity)
 *
 * All data is computed from `historyStore.sessions`, which is populated
 * by either (a) useHistorySync subscribing to Firestore when signed in,
 * or (b) useSessionSave prepending new dictations. Fresh installs with
 * no sessions yet show empty metrics — we no longer seed demo data.
 */

/**
 * Whether Stats has been shown in this window yet. The count-up, the bars
 * growing and the heatmap fading in are a first-look moment; on every
 * later visit the page opens at rest, like the other pages.
 */
let statsShownBefore = false;

export default function StatsPage() {
  // Every session, not just the ones History has loaded.
  const sessions = useAllSessions();
  const [animateIn] = useState(() => !statsShownBefore);
  useEffect(() => {
    statsShownBefore = true;
  }, []);

  const metrics = useMemo(() => computeMetrics(sessions), [sessions]);
  const languageBuckets = useMemo(
    () => computeLanguageBuckets(sessions),
    [sessions],
  );
  const weekDays = useMemo(() => computeWeekBuckets(sessions), [sessions]);

  return (
    <PageShell
      header={
        <>
          <h1
        style={{
          margin: 0,
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-xl)",
          lineHeight: 1.1,
          fontWeight: 500,
          color: "var(--text-primary)",
        }}
      >
        Stats
      </h1>

      <p
        style={{
          marginTop: "var(--sp-3)",
          marginBottom: 0,
          maxWidth: 520,
          fontFamily: "var(--font-pixel-line)",
          fontSize: "var(--text-xs)",
          color: "var(--text-secondary)",
          lineHeight: 1.5,
        }}
      >
        Usage across all your sessions. Cost is an estimate recorded per
        session, around $0.009 a minute today. Treat it as a gauge, not a bill.
          </p>
        </>
      }
    >

      {/* 4-metric headline */}
      <StatGrid>
        <StatCard value={metrics.totalWords} label="Total words" animate={animateIn} />
        <StatCard value={metrics.totalSessions} label="Sessions" animate={animateIn} />
        <StatCard
          value={metrics.totalMs}
          label="Dictated"
          format={formatHoursCompact}
          animate={animateIn}
        />
        <StatCard
          value={metrics.gcpCostUsd}
          label="Est. cost"
          format={formatCost}
          animate={animateIn}
        />
      </StatGrid>

      {/* Breakdown sections */}
      <LanguageBreakdown buckets={languageBuckets} animate={animateIn} />
      <WeekHeatmap days={weekDays} animate={animateIn} />

    </PageShell>
  );
}

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowCounterClockwise,
  Trash,
  WarningCircle,
} from "@phosphor-icons/react";
import type { RecoveryItem, RecoveryReason } from "@popo/shared-types";
import Button from "../shared/Button";
import ConfirmDialog from "../shared/ConfirmDialog";
import type { RecoveryActivity } from "../../hooks/useRecovery";
import { formatDuration, relativeTime } from "../../lib/time-format";

/**
 * RecoveryBanner — unfinished recordings at the top of History (ROADMAP #5).
 *
 * Renders nothing when there is nothing to recover, so it costs a normal
 * History page no space and no placeholder.
 *
 * Copy is deliberately calm. A dictation the user thought was lost is
 * still here; the banner's job is to say so and offer the one obvious
 * action, not to alarm.
 *
 * Errors are shown in --text-secondary with an icon rather than in
 * --accent-error: that red measures about 2:1 on --bg-surface, below the
 * 4.5:1 small text needs, so red text here would be unreadable.
 */

export interface RecoveryBannerProps {
  items: RecoveryItem[];
  activity: Record<string, RecoveryActivity>;
  errors: Record<string, string>;
  onRecover: (id: string) => void;
  onDiscard: (id: string) => void;
}

const REASON_COPY: Record<RecoveryReason, string> = {
  interrupted: "PoPo closed while recording",
  failed: "Transcription failed",
  damaged: "Saved file is damaged",
};

export default function RecoveryBanner({
  items,
  activity,
  errors,
  onRecover,
  onDiscard,
}: RecoveryBannerProps) {
  const [confirmId, setConfirmId] = useState<string | null>(null);

  if (items.length === 0) return null;

  const title =
    items.length === 1
      ? "1 recording wasn't transcribed"
      : `${items.length} recordings weren't transcribed`;

  return (
    <section
      aria-label="Unfinished recordings"
      style={{
        marginTop: "var(--sp-5)",
        padding: "var(--sp-4) var(--sp-5)",
        background: "var(--bg-surface)",
        border: "1px solid var(--border-subtle)",
        borderRadius: "var(--radius-card)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--sp-2)",
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-sm)",
          color: "var(--text-primary)",
        }}
      >
        <ArrowCounterClockwise size={14} weight="regular" />
        {title}
      </div>
      <p
        style={{
          margin: "var(--sp-1) 0 0",
          fontFamily: "var(--font-pixel-line)",
          fontSize: "var(--text-xs)",
          lineHeight: 1.5,
          color: "var(--text-secondary)",
        }}
      >
        The audio is saved on this device. Saved recordings are removed after
        7 days.
      </p>

      {/*
        Capped at about three rows. The banner lives in History's fixed
        header zone, so an outage that leaves many failed recordings must
        not push the session list off the screen.
      */}
      <ul
        style={{
          listStyle: "none",
          margin: "var(--sp-3) 0 0",
          padding: 0,
          maxHeight: 186,
          overflowY: "auto",
        }}
      >
        <AnimatePresence initial={false}>
          {items.map((item) => (
            <motion.li
              key={item.id}
              layout
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.15, ease: [0.25, 1, 0.5, 1] }}
              style={{
                borderTop: "1px solid var(--border-faint)",
                overflow: "hidden",
              }}
            >
              <Row
                item={item}
                activity={activity[item.id]}
                error={errors[item.id]}
                onRecover={() => onRecover(item.id)}
                onDiscard={() => setConfirmId(item.id)}
              />
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>

      <ConfirmDialog
        open={confirmId !== null}
        onConfirm={() => {
          const id = confirmId;
          setConfirmId(null);
          if (id) onDiscard(id);
        }}
        onCancel={() => setConfirmId(null)}
        title="Discard recording?"
        description="The saved audio will be permanently deleted without being transcribed. This can't be undone."
        confirmLabel="Discard recording"
        tone="destructive"
      />
    </section>
  );
}

function Row({
  item,
  activity,
  error,
  onRecover,
  onDiscard,
}: {
  item: RecoveryItem;
  activity: RecoveryActivity | undefined;
  error: string | undefined;
  onRecover: () => void;
  onDiscard: () => void;
}) {
  const busy = activity !== undefined;
  const canTranscribe = item.reason !== "damaged";

  const meta = [
    item.startedAtMs !== null ? relativeTime(item.startedAtMs) : null,
    formatDuration(item.durationMs),
    item.appName,
  ].filter((part): part is string => !!part);

  return (
    <div style={{ padding: "var(--sp-3) 0" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--sp-4)",
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontFamily: "var(--font-pixel-line)",
              fontSize: "var(--text-sm)",
              color: "var(--text-primary)",
            }}
          >
            {REASON_COPY[item.reason]}
          </div>
          <div
            style={{
              marginTop: 2,
              fontFamily: "var(--font-pixel-grid)",
              fontSize: "var(--text-xs)",
              color: "var(--text-ghost)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
            title={meta.join(" · ")}
          >
            {meta.join("  ·  ")}
          </div>
        </div>

        {canTranscribe && (
          <Button
            variant="subtle"
            // The one running keeps focus and says so; the rest of the
            // row is unavailable until it settles.
            busy={activity === "transcribing"}
            disabled={busy && activity !== "transcribing"}
            onClick={onRecover}
          >
            Transcribe
          </Button>
        )}
        <Button
          variant="ghost"
          busy={activity === "discarding"}
          disabled={busy && activity !== "discarding"}
          onClick={onDiscard}
          aria-label="Discard recording"
          iconLeft={<Trash size={14} weight="regular" />}
        >
          Discard
        </Button>
      </div>

      {error && (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: "var(--sp-2)",
            marginTop: "var(--sp-2)",
            fontFamily: "var(--font-pixel-line)",
            fontSize: "var(--text-xs)",
            lineHeight: 1.5,
            color: "var(--text-secondary)",
          }}
        >
          <WarningCircle
            size={13}
            weight="regular"
            style={{ flexShrink: 0, marginTop: 2 }}
          />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}

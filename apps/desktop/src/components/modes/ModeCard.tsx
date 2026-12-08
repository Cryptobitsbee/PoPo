import {
  useState,
  type ComponentType,
  type MouseEvent,
  type ReactNode,
} from "react";
import { AppWindow, Copy, Diamond, Trash, type IconProps } from "@phosphor-icons/react";
import type { Mode } from "@popo/shared-types";
import Chip from "../shared/Chip";
import { useAppIconsStore } from "../../store/appIconsStore";
import { useSettingsStore } from "../../store/settingsStore";
import { useFocusWithin } from "../../hooks/useFocusWithin";
import { isTranscribeLanguage, languageLabel } from "../../lib/languages";
import { translationTarget } from "../../lib/translationPrompt";

/**
 * ModeCard — a single card in the 2-column Modes grid.
 *
 * Per brief §3 Modes MODE CARD:
 *   bg --bg-surface · border 1px --border-subtle · radius --radius-card
 *   padding --sp-6 · min-height 120px
 *   Hover: border --border-default · bg --bg-elevated (180ms ease)
 *
 *   Name:   GeistPixelSquare --text-base --text-primary
 *   Prompt: GeistPixelLine   --text-sm   --text-secondary · 3-line clamp
 *   Footer: [spoken language] · [→ translation] · "N uses" · apps
 *           GeistPixelGrid --text-xs; chips only when they apply
 *   Default marker: ◆ GeistPixelTriangle 8px --text-ghost (top-right)
 *   Hover actions: Copy (duplicate) + Delete (top-right)
 */

/** "123,456 uses", in the user's number format. */
const USES = new Intl.NumberFormat();

export interface ModeCardProps {
  mode: Mode;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

export default function ModeCard({
  mode,
  onEdit,
  onDuplicate,
  onDelete,
}: ModeCardProps) {
  const [hovered, setHovered] = useState(false);
  const [focusWithin, focusHandlers] = useFocusWithin();
  // The actions show on hover, and while focus is in the card, so a
  // keyboard user never tabs onto a button they cannot see.
  const showActions = hovered || focusWithin;
  const iconsByName = useAppIconsStore((s) => s.iconsByName);
  // Session 37 fix: the default-mode ◆ marker reads from
  // settingsStore.defaultModeId, NOT mode.isDefault. SEED_MODES bakes
  // `isDefault: true` on Auto as a first-install fallback, so the old
  // `mode.isDefault` check showed the marker on Auto forever even
  // after the user picked a different default. Match the Rust
  // resolution logic: settings.defaultModeId wins when set.
  const defaultModeId = useSettingsStore((s) => s.settings.defaultModeId);
  const isCurrentDefault = defaultModeId
    ? mode.id === defaultModeId
    : mode.isDefault;

  // An empty prompt is the signal for the no-LLM path: Gemini 3.5
  // Transcribe Live's SMART mode does the cleanup inline, so no
  // Flash-Lite round trip happens. See docs/GEMINI_TRANSCRIBE_LIVE.md §3.
  const isSmartMode = !mode.systemPrompt.trim();
  const translation = translationTarget(mode.systemPrompt);

  // Only what the mode actually does, separated by dots. No chip for a
  // mode that uses the Settings language.
  const footerItems: ReactNode[] = [];
  if (isTranscribeLanguage(mode.language)) {
    footerItems.push(<Chip key="language">{languageLabel(mode.language!)}</Chip>);
  }
  if (isSmartMode) {
    footerItems.push(<Chip key="smart">smart transcription</Chip>);
  }
  if (translation) {
    footerItems.push(
      <Chip key="translate">→ {translateLabel(translation.value)}</Chip>,
    );
  }
  footerItems.push(
    <span key="uses">
      {USES.format(mode.usageCount)} {mode.usageCount === 1 ? "use" : "uses"}
    </span>,
  );

  return (
    <article
      onClick={onEdit}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      {...focusHandlers}
      style={{
        position: "relative",
        minWidth: 0,
        minHeight: 120,
        padding: "var(--sp-6)",
        background: hovered ? "var(--bg-elevated)" : "var(--bg-surface)",
        border: `1px solid ${
          hovered ? "var(--border-default)" : "var(--border-subtle)"
        }`,
        borderRadius: "var(--radius-card)",
        display: "flex",
        flexDirection: "column",
        cursor: "pointer",
        transition: "background-color 180ms ease, border-color 180ms ease",
      }}
    >
      {/* Default indicator (shows when NOT hovered so it doesn't fight with action icons) */}
      {isCurrentDefault && !showActions && (
        <span
          role="img"
          aria-label="Default mode"
          title="Default mode"
          style={{
            position: "absolute",
            top: 12,
            right: 12,
            display: "inline-flex",
            color: "var(--text-ghost)",
            pointerEvents: "none",
          }}
        >
          <Diamond size={10} weight="fill" aria-hidden="true" />
        </span>
      )}

      {/* Name. An h2: the cards sit directly under the page's h1. */}
      <h2
        style={{
          margin: 0,
          fontFamily: "var(--font-pixel-square)",
          fontSize: "var(--text-base)",
          fontWeight: 500,
          lineHeight: 1.3,
          color: "var(--text-primary)",
          // Right padding makes room for the default marker / hover actions.
          paddingRight: 32,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {/* The keyboard way to open the editor: Enter clicks this
            button, and the click reaches the card's own handler. The
            full name is in the editor, and in the tooltip. */}
        <button
          type="button"
          title={mode.name}
          aria-label={`Edit ${mode.name}`}
          dir="auto"
          style={{
            display: "block",
            width: "100%",
            margin: 0,
            padding: 0,
            background: "transparent",
            border: "none",
            font: "inherit",
            color: "inherit",
            textAlign: "start",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            cursor: "pointer",
          }}
        >
          {mode.name}
        </button>
      </h2>

      {/* Hover-revealed actions (top-right). After the name in the DOM,
          so Tab reaches the card's name before its actions. */}
      <div
        style={{
          position: "absolute",
          top: 10,
          right: 10,
          display: "flex",
          gap: "var(--sp-1)",
          opacity: showActions ? 1 : 0,
          transition: "opacity 120ms ease",
          pointerEvents: showActions ? "auto" : "none",
        }}
      >
        <CardAction
          icon={Copy}
          label={`Duplicate ${mode.name}`}
          onClick={onDuplicate}
        />
        <CardAction
          icon={Trash}
          label={`Delete ${mode.name}`}
          onClick={onDelete}
          destructive
        />
      </div>

      {/*
        Prompt preview — 3-line clamp per brief.

        A prompt-less mode (the stock Auto) is not a broken mode with a
        missing prompt: it is the no-LLM path, handled entirely by
        Gemini 3.5 Transcribe Live's SMART transcription. Describing that
        here keeps the card the same height as its siblings in the grid
        and explains the behaviour rather than rendering blank space.
      */}
      <p
        dir="auto"
        style={{
          marginTop: "var(--sp-2)",
          marginBottom: 0,
          fontFamily: "var(--font-pixel-line)",
          fontSize: "var(--text-sm)",
          lineHeight: 1.4,
          color: isSmartMode
            ? "var(--text-secondary)"
            : "var(--text-secondary)",
          display: "-webkit-box",
          WebkitBoxOrient: "vertical",
          WebkitLineClamp: 3,
          overflow: "hidden",
          // A URL or other unbroken string wraps inside the card rather
          // than widening it.
          overflowWrap: "anywhere",
          // Reserve three lines so every card in the row shares a
          // baseline height regardless of prompt length.
          minHeight: "calc(var(--text-sm) * 1.4 * 3)",
        }}
      >
        {isSmartMode
          ? "Cleaned up during transcription: filler words removed, spoken corrections resolved, punctuation, capitalisation, and list, number and date formatting applied. No separate AI step, so it is the fastest mode."
          : mode.systemPrompt}
      </p>

      {/* Footer */}
      <div
        style={{
          marginTop: "auto",
          paddingTop: "var(--sp-4)",
          display: "flex",
          alignItems: "center",
          gap: "var(--sp-2)",
          fontFamily: "var(--font-pixel-grid)",
          fontSize: "var(--text-xs)",
          color: "var(--text-secondary)",
          flexWrap: "wrap",
        }}
      >
        {footerItems.map((item, i) => (
          <FooterItem key={i} separated={i > 0}>
            {item}
          </FooterItem>
        ))}
        {mode.apps && mode.apps.length > 0 && (
          <FooterItem separated>
            <span
              title={mode.apps.join(", ")}
              style={{
                display: "inline-flex",
                alignItems: "center",
              }}
            >
              <AppIconStack appNames={mode.apps} iconsByName={iconsByName} />
            </span>
          </FooterItem>
        )}
      </div>
    </article>
  );
}

/** One footer entry, with the dot before it when it is not the first. */
function FooterItem({
  separated,
  children,
}: {
  separated: boolean;
  children: ReactNode;
}) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "var(--sp-2)",
        whiteSpace: "nowrap",
      }}
    >
      {separated && <span style={{ color: "var(--text-ghost)" }}>·</span>}
      {children}
    </span>
  );
}

interface AppIconStackProps {
  appNames: string[];
  iconsByName: Record<string, string>;
  maxVisible?: number;
}

function AppIconStack({
  appNames,
  iconsByName,
  maxVisible = 3,
}: AppIconStackProps) {
  const visible = appNames.slice(0, maxVisible);
  const overflow = appNames.length - visible.length;

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
      }}
    >
      {visible.map((name, i) => (
        <AppAvatar
          key={name}
          name={name}
          iconBase64={iconsByName[name]}
          style={{
            marginLeft: i === 0 ? 0 : -6,
            zIndex: maxVisible - i,
          }}
        />
      ))}
      {overflow > 0 && (
        <span
          style={{
            marginLeft: 4,
            fontFamily: "var(--font-pixel-grid)",
            fontSize: "var(--text-xs)",
            color: "var(--text-secondary)",
          }}
        >
          +{overflow}
        </span>
      )}
    </span>
  );
}

interface AppAvatarProps {
  name: string;
  iconBase64?: string;
  style?: React.CSSProperties;
}

function AppAvatar({ name, iconBase64, style }: AppAvatarProps) {
  return (
    <span
      title={name}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: 18,
        height: 18,
        borderRadius: "50%",
        background: "var(--bg-surface)",
        // 1.5px halo against the card background — makes stacked
        // circles read as overlapping chips rather than a blob.
        outline: "1.5px solid var(--bg-surface)",
        overflow: "hidden",
        flexShrink: 0,
        position: "relative",
        ...style,
      }}
    >
      {iconBase64 ? (
        <img
          src={`data:image/png;base64,${iconBase64}`}
          alt=""
          width={16}
          height={16}
          style={{ objectFit: "contain", display: "block" }}
        />
      ) : (
        <AppWindow size={10} weight="regular" color="var(--text-ghost)" />
      )}
    </span>
  );
}

/**
 * Short display label for a translation target code, e.g.
 *   "hi-IN" → "Hindi"
 *   "en-US" → "English"
 *   "es-ES" → "Spanish"
 *
 * Falls back to the raw code for unknown values so misconfigured
 * modes still render readably.
 */
function translateLabel(code: string): string {
  switch (code) {
    case "en-US":
    case "en-GB":
    case "en-IN":
      return "English";
    case "hi-IN":
      return "Hindi";
    case "te-IN":
      return "Telugu";
    case "ta-IN":
      return "Tamil";
    case "bn-IN":
      return "Bengali";
    case "mr-IN":
      return "Marathi";
    case "es-ES":
      return "Spanish";
    case "fr-FR":
      return "French";
    case "de-DE":
      return "German";
    case "ja-JP":
      return "Japanese";
    default:
      return code;
  }
}

interface CardActionProps {
  icon: ComponentType<IconProps>;
  label: string;
  destructive?: boolean;
  onClick: () => void;
}

function CardAction({
  icon: Icon,
  label,
  destructive,
  onClick,
}: CardActionProps) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={(e: MouseEvent) => {
        e.stopPropagation(); // don't trigger card click (edit)
        onClick();
      }}
      style={{
        width: 26,
        height: 26,
        padding: 0,
        background: hovered ? "var(--bg-high)" : "transparent",
        border: "none",
        borderRadius: "var(--radius-micro)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        transition: "background-color 120ms ease",
      }}
    >
      <Icon
        size={14}
        weight="regular"
        color={
          hovered
            ? destructive
              ? "var(--accent-error)"
              : "var(--text-primary)"
            : "var(--text-secondary)"
        }
        style={{ transition: "color 120ms ease" }}
      />
    </button>
  );
}

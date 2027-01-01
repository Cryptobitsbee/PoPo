import { create } from "zustand";
import {
  DEFAULT_SETTINGS,
  DEFAULT_GCP_SETTINGS,
  type Settings,
  type GCPSettings,
} from "@popo/shared-types";
import {
  emitCrossWebview,
  SETTINGS_CHANGED_EVENT,
} from "../lib/cross-webview-sync";

/**
 * settingsStore — user preferences + GCP credentials surface.
 *
 * Persistence: localStorage on this PC (POPO_SETTINGS_KEY, POPO_GCP_KEY).
 *   - On first access, hydrate from localStorage.
 *   - On every `update` / `updateGcp`, write to localStorage
 *     synchronously and tell the other webviews.
 *
 * Intentionally no zustand persist middleware: Zustand stores stay thin,
 * with no middleware. Hand-rolled persistence
 * keeps the swap to Rust trivial.
 */

const POPO_SETTINGS_KEY = "popo:settings";
const POPO_GCP_KEY = "popo:gcp";

/** Every field of `Settings`. */
const SETTINGS_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];

/**
 * Only the current `Settings` fields of `source`. Older builds stored
 * fields that no longer exist (for example `pasteMethod`, or
 * `privacyMode` from when PoPo could sync); they are ignored and
 * dropped from the saved copy.
 */
export function pickSettings(source: object): Partial<Settings> {
  const picked: Record<string, unknown> = {};
  for (const key of SETTINGS_KEYS) {
    if (key in source) picked[key] = (source as Record<string, unknown>)[key];
  }
  return picked as Partial<Settings>;
}

/** The language code Rust expects: "" for automatic detection. */
export function rustLanguageCode(language: string): string {
  return language === "auto" ? "" : language;
}

/** True when `source` holds fields that are not current `Settings`. */
export function hasStaleSettingsFields(source: object): boolean {
  return Object.keys(source).some(
    (key) => !(SETTINGS_KEYS as string[]).includes(key),
  );
}

function hydrate<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as object;
    // Settings: keep only current fields.
    const stored = key === POPO_SETTINGS_KEY ? pickSettings(parsed) : parsed;
    const merged = { ...fallback, ...stored } as T;
    if (key === POPO_SETTINGS_KEY && hasStaleSettingsFields(parsed)) {
      persist(POPO_SETTINGS_KEY, merged);
    }

    // One-shot migration (Session 50): the Session 49 build of
    // popo shipped with `pillSleepOpacity` defaulting to 0.18
    // which made the sleep pill barely visible. The intended
    // value (matching the previous hardcoded behaviour) is 0.78.
    // Anyone whose stored value is EXACTLY 0.18 almost certainly
    // got it from the broken default rather than deliberately
    // landing there with the 0.01-step slider, so we fix it up.
    //
    // After they next adjust the slider this becomes a no-op (the
    // value won't equal 0.18 anymore). Also persists the fix so
    // we don't keep re-applying.
    if (key === POPO_SETTINGS_KEY) {
      const settings = merged as unknown as Settings;
      if (settings.pillSleepOpacity === 0.18) {
        settings.pillSleepOpacity = 0.78;
        persist(POPO_SETTINGS_KEY, settings);
      }
    }

    // Gemini 3.5 Flash-Lite is served only from global, us, and eu.
    // Older popo builds offered single regions such as us-central1;
    // normalize those persisted values so the next test/dictation does
    // not keep hitting a guaranteed Vertex 404.
    if (key === POPO_GCP_KEY) {
      const gcp = merged as unknown as GCPSettings;
      const supported = new Set(["global", "us", "eu"]);
      if (!supported.has((gcp.vertexLocation ?? "").trim().toLowerCase())) {
        gcp.vertexLocation = "global";
      }
      // Always rewrite the legacy record through persist(), which strips
      // geminiApiKey. A pre-hardening plaintext key remains in this
      // in-memory `merged` value long enough for the Rust DPAPI migration.
      persist(POPO_GCP_KEY, gcp);
    }

    return merged;
  } catch {
    return fallback;
  }
}

function persist(key: string, value: unknown): void {
  try {
    const diskValue =
      key === POPO_GCP_KEY && value && typeof value === "object"
        ? { ...(value as Record<string, unknown>), geminiApiKey: undefined }
        : value;
    localStorage.setItem(key, JSON.stringify(diskValue));
  } catch {
    // Quota / private mode — settings survive only for the session.
  }
}

interface SettingsStore {
  settings: Settings;
  gcp: GCPSettings;
  /** Partial update to Settings. */
  update: (patch: Partial<Settings>) => void;
  /** Partial update to GCPSettings. */
  updateGcp: (patch: Partial<GCPSettings>) => void;
  /** Back to the defaults ("Delete all my data on this PC"). */
  reset: () => void;
}

export const useSettingsStore = create<SettingsStore>((set) => ({
  settings: hydrate<Settings>(POPO_SETTINGS_KEY, DEFAULT_SETTINGS),
  gcp: hydrate<GCPSettings>(POPO_GCP_KEY, DEFAULT_GCP_SETTINGS),

  update: (patch) =>
    set((state) => {
      const next = { ...state.settings, ...patch };
      persist(POPO_SETTINGS_KEY, next);
      // Tell every other webview (pill, switcher) that settings
      // changed. They re-hydrate from localStorage on receipt. See
      // `lib/cross-webview-sync.ts` for the mechanism.
      void emitCrossWebview(SETTINGS_CHANGED_EVENT);
      return { settings: next };
    }),

  updateGcp: (patch) =>
    set((state) => {
      const next = { ...state.gcp, ...patch };
      persist(POPO_GCP_KEY, next);
      return { gcp: next };
    }),

  reset: () =>
    set(() => {
      persist(POPO_SETTINGS_KEY, DEFAULT_SETTINGS);
      persist(POPO_GCP_KEY, DEFAULT_GCP_SETTINGS);
      void emitCrossWebview(SETTINGS_CHANGED_EVENT);
      return { settings: DEFAULT_SETTINGS, gcp: DEFAULT_GCP_SETTINGS };
    }),
}));

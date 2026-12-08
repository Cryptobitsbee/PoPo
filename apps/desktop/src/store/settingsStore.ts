import { create } from "zustand";
import {
  DEFAULT_SETTINGS,
  DEFAULT_GCP_SETTINGS,
  type Settings,
  type GCPSettings,
} from "@popo/shared-types";
import { saveSettings } from "../lib/firestore";
import { useAuthStore } from "./authStore";
import { isFirebaseConfigured } from "../lib/firebase";
import { dataOwner } from "../lib/pendingSync";
import { trackSync } from "./syncLogStore";
import {
  emitCrossWebview,
  SETTINGS_CHANGED_EVENT,
} from "../lib/cross-webview-sync";

/**
 * settingsStore — user preferences + GCP credentials surface.
 *
 * Persistence strategy (Phase 4 [12] + Phase C, Session 18):
 *   - On first access, hydrate from localStorage (POPO_SETTINGS_KEY,
 *     POPO_GCP_KEY).
 *   - On every `update` / `updateGcp`, write to localStorage
 *     synchronously.
 *   - If a Firebase user is signed in, `update` ALSO pushes the patch
 *     to Firestore (best-effort). GCP settings are NOT synced —
 *     service-account JSON path is machine-specific, and connection
 *     test results are per-device.
 *   - `hydrateFromRemote(settings)` replaces local settings WITHOUT a
 *     Firestore write — used by `useSettingsSync` after loading the
 *     remote doc. This avoids a load→write loop.
 *
 * When Phase 2 [6] Rust core fully lands:
 *   - Replace the localStorage read with `invoke("cmd_get_settings")`.
 *   - Replace the localStorage write with `invoke("cmd_update_settings",
 *     { patch })`. Rust owns SQLite + Firestore mirror.
 *   - The public hook shape (settings / gcp / update / updateGcp) does
 *     NOT change — consumers stay unchanged.
 *
 * Intentionally no zustand persist middleware: Zustand stores stay thin,
 * with no middleware. Hand-rolled persistence
 * keeps the swap to Rust trivial.
 */

const POPO_SETTINGS_KEY = "popo:settings";
const POPO_GCP_KEY = "popo:gcp";
/** Set while a settings change has not been confirmed by Firestore. */
const POPO_SETTINGS_UNSYNCED_KEY = "popo:settings-unsynced";

/** Every field of `Settings`. All of them are allowed by firestore.rules. */
const SETTINGS_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];

/**
 * Only the current `Settings` fields of `source`. Older builds stored
 * fields that no longer exist (for example `pasteMethod`); Firestore's
 * rules reject a settings document that holds any field outside the
 * current list, so they must never be written back.
 */
export function pickSettings(source: object): Partial<Settings> {
  const picked: Record<string, unknown> = {};
  for (const key of SETTINGS_KEYS) {
    if (key in source) picked[key] = (source as Record<string, unknown>)[key];
  }
  return picked as Partial<Settings>;
}

/**
 * Settings that describe this PC rather than the person, so they never
 * sync: a microphone's name means nothing on another PC (and pinning it
 * there broke dictation), and start at login is per Windows install.
 */
const DEVICE_ONLY_KEYS: (keyof Settings)[] = ["micDeviceId", "startAtLogin"];

/** The fields of `source` that sync to Firestore. */
export function cloudSettings(source: object): Partial<Settings> {
  const picked = pickSettings(source) as Record<string, unknown>;
  for (const key of DEVICE_ONLY_KEYS) delete picked[key];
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

// ─── Unsynced changes ───────────────────────────────────────────────
//
// A settings write that Firestore rejects, or that never finishes
// because PoPo closed, leaves the cloud copy older than this PC's. The
// fields changed here are recorded with their values until Firestore
// confirms them, for the account whose data this PC shows
// (lib/pendingSync dataOwner). At that account's next sign-in those
// fields keep the recorded value and are written again; every other
// field comes from the cloud, so changes made on another PC are not
// overwritten.
//
// Each account has its own record, kept while another account is signed
// in: switching accounts replaces the settings on screen, so the values
// are stored here rather than read back from the screen later. Changes
// made before any sign-in ("") go to the first account that signs in
// (`adoptUnsyncedSettings`).

interface UnsyncedField {
  /** Sequence number of the field's latest unconfirmed change. */
  seq: number;
  value: unknown;
}

/** Owner ("" before any sign-in) → field name → change. */
type UnsyncedSettings = Record<string, Record<string, UnsyncedField>>;

let lastSettingsSeq = 0;

function ownerKey(owner: string | null): string {
  return owner ?? "";
}

/** Settings fields as recorded by builds that stored only their names. */
function legacyFields(owner: string | null, names: string[]): UnsyncedSettings {
  const settings = useSettingsStore.getState().settings as unknown as Record<string, unknown>;
  const fields: Record<string, UnsyncedField> = {};
  for (const name of names) {
    if (name in settings) fields[name] = { seq: 0, value: settings[name] };
  }
  return { [ownerKey(owner)]: fields };
}

function readUnsynced(): UnsyncedSettings {
  try {
    const raw = localStorage.getItem(POPO_SETTINGS_UNSYNCED_KEY);
    if (!raw) return {};
    if (raw === "1") {
      // Earliest format: one flag meaning "every field may be newer here".
      return legacyFields(dataOwner(), Object.keys(cloudSettings(DEFAULT_SETTINGS)));
    }
    const parsed = JSON.parse(raw) as
      | { v: 2; owners: UnsyncedSettings }
      | { owner?: string | null; fields?: Record<string, number> };
    if ("v" in parsed && parsed.v === 2) return parsed.owners ?? {};
    // One owner and field names only. The values are the ones on screen,
    // which belong to that owner only if this PC still shows its data;
    // unowned changes counted for the first account to sign in.
    const legacy = parsed as { owner?: string | null; fields?: Record<string, number> };
    const owner = legacy.owner ?? dataOwner();
    if (owner !== dataOwner()) return {};
    return legacyFields(owner, Object.keys(legacy.fields ?? {}));
  } catch {
    return {};
  }
}

function writeUnsynced(value: UnsyncedSettings): void {
  try {
    for (const owner of Object.keys(value)) {
      if (Object.keys(value[owner]).length === 0) delete value[owner];
    }
    if (Object.keys(value).length === 0) {
      localStorage.removeItem(POPO_SETTINGS_UNSYNCED_KEY);
    } else {
      localStorage.setItem(POPO_SETTINGS_UNSYNCED_KEY, JSON.stringify({ v: 2, owners: value }));
    }
  } catch {
    // Quota / private mode: worst case the cloud copy wins next time.
  }
}

/** Record `fields` as changed here. Returns the change's sequence number. */
function markUnsynced(fields: Record<string, unknown>): number {
  const current = readUnsynced();
  // The signed-in account's, even if switching to it failed and this PC
  // still shows the previous account's data; signed out, that data's.
  const { status, user } = useAuthStore.getState();
  const owner = ownerKey(status === "signed-in" && user?.uid ? user.uid : dataOwner());
  const record = (current[owner] ??= {});
  lastSettingsSeq = Math.max(lastSettingsSeq + 1, Date.now());
  for (const [key, value] of Object.entries(fields)) {
    record[key] = { seq: lastSettingsSeq, value };
  }
  writeUnsynced(current);
  return lastSettingsSeq;
}

/** Firestore confirmed `owner`'s change `seq` of `keys`. */
export function confirmSettings(owner: string, keys: string[], seq: number): void {
  const current = readUnsynced();
  const record = current[owner];
  if (!record) return;
  for (const key of keys) {
    if (record[key] !== undefined && record[key].seq <= seq) delete record[key];
  }
  writeUnsynced(current);
}

/**
 * The fields changed on this PC that `uid`'s cloud copy may not have,
 * with their values and the sequence number to confirm them.
 */
export function unsyncedSettings(uid: string): {
  keys: string[];
  values: Record<string, unknown>;
  seq: number;
} {
  const record = readUnsynced()[uid] ?? {};
  const values: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(record)) values[key] = field.value;
  return {
    keys: Object.keys(record),
    values,
    seq: Math.max(0, ...Object.values(record).map((field) => field.seq)),
  };
}

/** Give settings changed before any sign-in to the first account that signs in. */
export function adoptUnsyncedSettings(uid: string): void {
  const current = readUnsynced();
  const unowned = current[""];
  if (!unowned) return;
  const record = (current[uid] ??= {});
  for (const [key, field] of Object.entries(unowned)) {
    if (!record[key] || record[key].seq < field.seq) record[key] = field;
  }
  delete current[""];
  writeUnsynced(current);
}

function hydrate<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as object;
    // Settings: keep only current fields, so a field an older build
    // stored never reaches Firestore again.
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

/** Firestore patch for Settings fields only (not GCP), recorded until confirmed. */
function syncSettings(patch: Partial<Settings>): void {
  if (!isFirebaseConfigured) return;
  const fields = cloudSettings(patch);
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const seq = markUnsynced(fields);
  const { user, status, deleting } = useAuthStore.getState();
  const uid = status === "signed-in" && !deleting ? user?.uid : undefined;
  // Only into the account whose data this PC shows; otherwise the change
  // waits for that account's next sign-in.
  if (!uid || dataOwner() !== uid) return;
  trackSync("write", `users/${uid}/settings/doc`, () => saveSettings(uid, fields))
    .then(() => confirmSettings(uid, keys, seq))
    .catch(() => {
      // trackSync already logged it. The fields stay recorded, so the
      // next sign-in writes them instead of loading the older cloud copy.
    });
}

interface SettingsStore {
  settings: Settings;
  gcp: GCPSettings;
  /** Partial update to Settings. Syncs to Firestore if signed in. */
  update: (patch: Partial<Settings>) => void;
  /**
   * Partial update to GCPSettings. Local-only — intentionally never
   * synced to Firestore (service-account path is machine-specific).
   */
  updateGcp: (patch: Partial<GCPSettings>) => void;
  /**
   * Replace Settings from a remote Firestore doc WITHOUT writing back.
   * Intended for `useSettingsSync` only. Merges over DEFAULT_SETTINGS
   * to tolerate schema additions.
   */
  hydrateFromRemote: (remote: Partial<Settings>) => void;
  /** Reset local state without any Firestore write (account erasure path). */
  resetLocal: () => void;
  reset: () => void;
}

export const useSettingsStore = create<SettingsStore>((set) => ({
  settings: hydrate<Settings>(POPO_SETTINGS_KEY, DEFAULT_SETTINGS),
  gcp: hydrate<GCPSettings>(POPO_GCP_KEY, DEFAULT_GCP_SETTINGS),

  update: (patch) =>
    set((state) => {
      const next = { ...state.settings, ...patch };
      persist(POPO_SETTINGS_KEY, next);
      // Sync only the patch — Firestore merge:true applies it atop the
      // existing doc. Reduces payload and avoids needless field churn.
      syncSettings(patch);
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
      // Intentionally NO Firestore sync — GCP is machine-local.
      return { gcp: next };
    }),

  hydrateFromRemote: (remote) =>
    set((state) => {
      // Merge remote fields over DEFAULT_SETTINGS so new fields added
      // after the remote doc was last written still get their defaults,
      // then over the current local state so any in-flight local edits
      // made BEFORE sync completes aren't silently dropped. Remote
      // still wins per the sync contract.
      const next: Settings = {
        ...DEFAULT_SETTINGS,
        ...state.settings,
        ...cloudSettings(remote),
      };
      persist(POPO_SETTINGS_KEY, next);
      // No syncSettings() call — we just loaded from remote.
      // DO emit cross-webview though: the switcher / pill should
      // see the freshly-loaded remote values without waiting for a
      // visibility change.
      void emitCrossWebview(SETTINGS_CHANGED_EVENT);
      return { settings: next };
    }),

  resetLocal: () =>
    set(() => {
      persist(POPO_SETTINGS_KEY, DEFAULT_SETTINGS);
      persist(POPO_GCP_KEY, DEFAULT_GCP_SETTINGS);
      void emitCrossWebview(SETTINGS_CHANGED_EVENT);
      return { settings: DEFAULT_SETTINGS, gcp: DEFAULT_GCP_SETTINGS };
    }),

  reset: () =>
    set(() => {
      persist(POPO_SETTINGS_KEY, DEFAULT_SETTINGS);
      persist(POPO_GCP_KEY, DEFAULT_GCP_SETTINGS);
      // Also push the default settings to Firestore so other devices
      // observe the reset. GCP remains local.
      syncSettings(DEFAULT_SETTINGS);
      void emitCrossWebview(SETTINGS_CHANGED_EVENT);
      return { settings: DEFAULT_SETTINGS, gcp: DEFAULT_GCP_SETTINGS };
    }),
}));

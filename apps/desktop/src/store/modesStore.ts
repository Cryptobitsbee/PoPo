import { create } from "zustand";
import type { Mode } from "@popo/shared-types";
import {
  emitCrossWebview,
  MODES_CHANGED_EVENT,
} from "../lib/cross-webview-sync";

/**
 * modesStore — the authoritative list of transcription modes.
 *
 * Phase 4 [13] owns this as a dedicated store. Previously (Sessions 7–8)
 * modes lived inside `historyStore` for seeding convenience; that was a
 * layering violation — modes are user-configurable persistent entities,
 * not history. The session row references a mode by id.
 *
 * Persistence: localStorage on this PC (key `popo:modes`). Every
 * mutation writes it synchronously and tells the other webviews.
 *
 * Default modes (5): Auto / Casual / Professional / Email / Code.
 * First-run users get these seeded; they can edit, duplicate, delete.
 */

const POPO_MODES_KEY = "popo:modes";
const POPO_MODES_VERSION_KEY = "popo:modes-version";
/**
 * Bump this when SEED_MODES prompts change, and add the hash of each prompt
 * being replaced to RETIRED_FACTORY_PROMPTS.
 *
 * v12: the modes rewrite. Earlier prompts were "verbatim cleanup" tools that
 * forbade changing words, so Casual, Professional and Email barely differed
 * from plain dictation. The rules that stop the model answering what was
 * dictated live in Rust (gemini::mode_system_prompt), not in these prompts.
 */
const SEED_MODE_VERSION = 12;
const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;

/** The five factory-default modes. Users can rename/delete them. */
export const SEED_MODES: Mode[] = [
  {
    id: "mode-auto",
    name: "Auto",
    // Auto is handled entirely by Gemini 3.5 Transcribe Live's SMART
    // transcription: filler-word removal, spoken self-correction
    // resolution, punctuation, capitalisation, and list/number/date
    // formatting all happen inside the transcription pass. An empty
    // prompt is the signal for that path, so this mode makes NO
    // separate AI call and is the fastest way to dictate clean text.
    // Do not give it a prompt: that would route it through Flash-Lite
    // and add a round trip for work the STT model already did.
    systemPrompt: "",
    outputFormat: "paragraph",
    isDefault: true,
    usageCount: 214,
    createdAt: NOW - 30 * DAY,
  },
  {
    id: "mode-casual",
    name: "Casual",
    systemPrompt:
      "Rewrite the dictation as a casual message to someone you know, the way a person would type it in a chat.\n\n• Use short, relaxed sentences, contractions and everyday words. Rephrase rambling speech so it reads easily.\n• Fix grammar mistakes. Keep the speaker's slang and friendliness.\n• Keep every fact, name, number, date, request and question, and the speaker's point of view. Keep the language they spoke, including mixed languages.\n• Do not add ideas, greetings or emojis the speaker did not say.",
    outputFormat: "paragraph",
    isDefault: false,
    usageCount: 89,
    createdAt: NOW - 30 * DAY,
  },
  {
    id: "mode-professional",
    name: "Professional",
    systemPrompt:
      "Rewrite the dictation as clear, professional writing that is ready to send to a manager or a client.\n\n• Turn spoken, rambling phrasing into well-built sentences. Reword freely to make it clear, polite and direct.\n• Replace slang and blunt wording with plain professional language, without stiff corporate phrases.\n• Put the points in a logical order and start a new paragraph when the topic changes.\n• Keep every fact, name, number, date, request and question, and the speaker's point of view. Keep the language they spoke, including mixed languages.\n• Keep any greeting, name or sign-off the speaker said. Do not add one, or any information they did not say.",
    outputFormat: "paragraph",
    isDefault: false,
    usageCount: 47,
    createdAt: NOW - 30 * DAY,
  },
  {
    id: "mode-email",
    name: "Email",
    systemPrompt:
      "Turn the dictation into a well-written email body.\n\n• Rewrite spoken phrasing into clear, polite sentences, in short paragraphs separated by a blank line.\n• If the speaker greets someone or signs off, put that on its own line. Never invent a greeting, sign-off or subject.\n• When they give several items or steps, write them as a simple numbered or dashed list.\n• Keep every fact, name, number, date, request and question, and the speaker's point of view. Keep the language they spoke, including mixed languages.\n• No markdown.",
    outputFormat: "paragraph",
    isDefault: false,
    usageCount: 31,
    createdAt: NOW - 30 * DAY,
  },
  {
    id: "mode-code",
    name: "Code",
    systemPrompt:
      "The speaker is a developer dictating code, commands, comments or technical notes.\n\n• Turn spoken syntax into symbols: \"open paren\" → (, \"equals\" → =, \"arrow\" → =>, \"open curly\" → {, \"semicolon\" → ;.\n• Apply the casing they ask for (camelCase, snake_case, PascalCase). Keep identifiers and technical terms as said.\n• For prose, such as a comment, commit message or note to a coding assistant, rewrite it so it is clear and concise.\n• Do not write code they did not dictate, explain anything or add code fences.",
    outputFormat: "raw",
    isDefault: false,
    usageCount: 58,
    createdAt: NOW - 30 * DAY,
  },
];

/**
 * Hydrate modes with a version check. If factory prompts were updated
 * (SEED_MODE_VERSION bumped), merge: factory modes get the latest
 * `systemPrompt` from SEED_MODES, but every OTHER field (apps, name,
 * language override, outputFormat, isDefault, usageCount) is
 * preserved from the user's local state. User-created modes are
 * untouched. Missing seed modes are added.
 *
 * The earlier version of this function replaced factory modes
 * wholesale with SEED_MODES when storedVersion mismatched. That
 * wiped user edits to factory modes (notably `apps` app bindings)
 * on every app restart after a version bump. Fixed Session 33.
 */
function hydrate(): Mode[] {
  const storedVersion = Number(
    localStorage.getItem(POPO_MODES_VERSION_KEY) || "0",
  );
  const stored = localStorage.getItem(POPO_MODES_KEY);

  if (!stored) {
    // First install — seeds are the starting point.
    localStorage.setItem(POPO_MODES_KEY, JSON.stringify(SEED_MODES));
    localStorage.setItem(POPO_MODES_VERSION_KEY, String(SEED_MODE_VERSION));
    writeKnownSeeds();
    return [...SEED_MODES];
  }

  const existingModes: Mode[] = (() => {
    try {
      const parsed = JSON.parse(stored);
      return Array.isArray(parsed) ? (parsed as Mode[]) : [];
    } catch {
      return [];
    }
  })();

  if (storedVersion < SEED_MODE_VERSION) {
    // Factory prompts updated: refresh the ones still on an old stock
    // prompt, keep the user's edits and deletions (normalizeModes).
    const merged = normalizeModes(existingModes);
    localStorage.setItem(POPO_MODES_KEY, JSON.stringify(merged));
    localStorage.setItem(POPO_MODES_VERSION_KEY, String(SEED_MODE_VERSION));
    return merged;
  }

  // Version matches — use stored as-is
  return existingModes.length > 0 ? existingModes : [...SEED_MODES];
}

// ─── Factory modes: prompt updates and deletions ───────────────────

/** True for the five built-in modes. */
export function isFactoryMode(id: string): boolean {
  return SEED_MODES.some((m) => m.id === id);
}

/**
 * Factory prompts that shipped before today's, as cyrb53 hashes (taken
 * from git history). A factory mode still on one of these gets today's
 * prompt; any other prompt is the user's own edit and is kept. Before
 * this, an edited factory prompt was reset on every start.
 *
 * When a factory prompt changes, add the hash of the prompt it replaces.
 */
const RETIRED_FACTORY_PROMPTS: Record<string, string[]> = {
  "mode-auto": ["27c33jzpq0z"],
  "mode-casual": ["1xnb7yd552u"],
  "mode-professional": ["vyjkf0uffx"],
  "mode-email": ["sbjeqinhvc"],
  "mode-code": ["2agh4qmgqem"],
};

function cyrb53(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * Factory modes this install already knows about. A factory mode missing
 * from the list is one the user deleted, and stays deleted; only a
 * factory mode added in a later release is added.
 */
const POPO_KNOWN_SEEDS_KEY = "popo:modes-known-seeds";

/**
 * The factory modes when the list above was introduced (0.2.0). An
 * install from before it knew exactly these. Fixed, not `SEED_MODES`:
 * a factory mode added later must count as new on such an install, not
 * as one the user deleted.
 */
const SEEDS_BEFORE_KNOWN_LIST = [
  "mode-auto",
  "mode-casual",
  "mode-professional",
  "mode-email",
  "mode-code",
];

function knownSeeds(): Set<string> {
  try {
    const raw = localStorage.getItem(POPO_KNOWN_SEEDS_KEY);
    if (!raw) return new Set(SEEDS_BEFORE_KNOWN_LIST);
    return new Set(JSON.parse(raw) as string[]);
  } catch {
    return new Set(SEEDS_BEFORE_KNOWN_LIST);
  }
}

function writeKnownSeeds(): void {
  try {
    localStorage.setItem(POPO_KNOWN_SEEDS_KEY, JSON.stringify(SEED_MODES.map((m) => m.id)));
  } catch {
    /* ignore */
  }
}

/** Refresh old stock factory prompts and add factory modes new in this release. */
function normalizeModes(modes: Mode[]): Mode[] {
  const seedMap = new Map(SEED_MODES.map((m) => [m.id, m]));
  const known = knownSeeds();
  const refreshed = modes.map((m) => {
    const seed = seedMap.get(m.id);
    if (!seed || m.systemPrompt === seed.systemPrompt) return m;
    const retired = RETIRED_FACTORY_PROMPTS[m.id] ?? [];
    return retired.includes(cyrb53(m.systemPrompt ?? ""))
      ? { ...m, systemPrompt: seed.systemPrompt }
      : m;
  });
  const added = SEED_MODES.filter(
    (seed) => !known.has(seed.id) && !refreshed.some((m) => m.id === seed.id),
  );
  writeKnownSeeds();
  return [...refreshed, ...added];
}

function persist(modes: Mode[]): void {
  try {
    localStorage.setItem(POPO_MODES_KEY, JSON.stringify(modes));
  } catch {
    /* quota / private mode — keep the run-time copy */
  }
}

interface ModesStore {
  modes: Mode[];

  /** Insert or replace by id. */
  upsert: (mode: Mode) => void;
  /** Remove by id. */
  remove: (id: string) => void;
  /** Mark one mode as the default; clear the flag on others. */
  setDefault: (id: string) => void;
  /** Factory-reset to SEED_MODES ("Delete all my data on this PC"). */
  reset: () => void;
}

export const useModesStore = create<ModesStore>((set) => ({
  modes: hydrate(),

  upsert: (mode) =>
    set((state) => {
      const exists = state.modes.some((m) => m.id === mode.id);
      const next = exists
        ? state.modes.map((m) => (m.id === mode.id ? mode : m))
        : [...state.modes, mode];
      persist(next);
      void emitCrossWebview(MODES_CHANGED_EVENT);
      return { modes: next };
    }),

  remove: (id) =>
    set((state) => {
      const next = state.modes.filter((m) => m.id !== id);
      persist(next);
      void emitCrossWebview(MODES_CHANGED_EVENT);
      return { modes: next };
    }),

  setDefault: (id) =>
    set((state) => {
      const next = state.modes.map((m) => ({ ...m, isDefault: m.id === id }));
      persist(next);
      void emitCrossWebview(MODES_CHANGED_EVENT);
      return { modes: next };
    }),

  reset: () =>
    set(() => {
      persist(SEED_MODES);
      try {
        localStorage.setItem(POPO_MODES_VERSION_KEY, String(SEED_MODE_VERSION));
        writeKnownSeeds();
      } catch {
        /* quota / private mode: the factory modes still apply in memory */
      }
      void emitCrossWebview(MODES_CHANGED_EVENT);
      return { modes: [...SEED_MODES] };
    }),
}));

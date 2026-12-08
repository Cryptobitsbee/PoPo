// lib/firestore.ts — typed Firestore collection references.
//
// IMPORTANT — named database, NOT (default):
//   The popo-flow project's Firestore is a NAMED database called
//   "popo-flow" at asia-south1, not the default. `lib/firebase.ts`
//   initializes `db` via `getFirestore(firebaseApp, "popo-flow")`.
//   If that id is ever wrong, every call here silently resolves to
//   a non-existent database and writes fail with NOT_FOUND.
//
// Firestore schema:
//   users/
//     {uid}/
//       sessions/
//         {sessionId} — one per dictation
//       modes/
//         {modeId} — user's custom + default modes
//       settings/
//         doc — single document with Settings shape. firestore.rules
//               allows only the listed fields, so callers pass
//               `pickSettings(...)` output (store/settingsStore.ts).
//
// GCP configuration is machine-local and never stored in Firestore.
//
// Location: asia-south1 (Mumbai) — closest to the user's region (India).
// All writes go through the JS SDK's gRPC channel which auto-routes.
//
// Security rules live at `/firestore.rules` at the project root and are
// deployed via `firebase deploy --project popo-flow --only firestore:rules`.
// The rule-set allows read/write only when request.auth.uid == userId.

import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  startAfter,
  deleteDoc,
  onSnapshot,
  orderBy,
  query,
  limit,
  serverTimestamp,
  type CollectionReference,
  type DocumentData,
  type Query,
  type Unsubscribe,
} from "firebase/firestore";
import { db } from "./firebase";
import type {
  Session,
  Mode,
  Settings,
  GCPSettings,
  Snippet,
  DictionaryEntry,
} from "@popo/shared-types";

// ─── Collection helpers ──────────────────────────────────────

/** Reference to the sessions sub-collection for a given user. */
function sessionsCol(uid: string): CollectionReference<DocumentData> {
  if (!db) throw new Error("Firestore not initialized");
  return collection(db, "users", uid, "sessions");
}

function modesCol(uid: string): CollectionReference<DocumentData> {
  if (!db) throw new Error("Firestore not initialized");
  return collection(db, "users", uid, "modes");
}

function settingsDoc(uid: string) {
  if (!db) throw new Error("Firestore not initialized");
  return doc(db, "users", uid, "settings", "doc");
}

// ─── Sessions ───────────────────────────────────────────────

/** Persist a single dictation session. Overwrites if id already exists. */
export async function saveSession(
  uid: string,
  session: Session,
): Promise<void> {
  if (!db) return;
  // Strip machine-local and bearer-capability fields before writing.
  // Icons are stored once per app, local WAV paths can reveal Windows
  // usernames and are meaningless on other devices, and legacy Firebase
  // download URLs must not be copied into new documents. New cloud audio
  // persists only its owner-scoped Storage object path.
  const {
    appIcon: _appIcon,
    audioStoragePath: _audioStoragePath,
    audioDownloadUrl: _audioDownloadUrl,
    ...sessionForCloud
  } = session;
  const ref = doc(sessionsCol(uid), session.id);
  await setDoc(ref, {
    ...sessionForCloud,
    // The rules allow at most 100; a longer list would reject the session.
    expandedSnippets: sessionForCloud.expandedSnippets?.slice(0, 100),
    // serverTimestamp is a sentinel value that Firestore resolves to
    // the actual server timestamp — avoids client clock drift.
    _serverCreatedAt: serverTimestamp(),
  });
}

/**
 * Load the most recent `n` sessions for a user.
 * Returns them newest-first, matching the History page display order.
 */
export async function loadSessions(uid: string, n = 200): Promise<Session[]> {
  if (!db) return [];
  const q = query(sessionsCol(uid), orderBy("createdAt", "desc"), limit(n));
  const snap = await getDocs(q);
  return snap.docs.map((d) => d.data() as Session);
}

/**
 * Subscribe to session updates in real-time. Fires immediately with the
 * current list, then on every remote change. Returns an unsubscribe fn.
 */
export function subscribeToSessions(
  uid: string,
  onUpdate: (sessions: Session[]) => void,
  max = 200,
): Unsubscribe {
  if (!db) return () => {};
  const q: Query<DocumentData> = query(
    sessionsCol(uid),
    orderBy("createdAt", "desc"),
    limit(max),
  );
  // Server snapshots only: starting offline serves an empty list from the
  // cache first, which would wipe the screen until the network is back.
  return onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
    if (snap.metadata.fromCache) return;
    const sessions = snap.docs.map((d) => d.data() as Session);
    onUpdate(sessions);
  });
}

/**
 * Save an edited transcript. A merge, so fields this client does not
 * write (the audio link of an older recording, an upload finishing now)
 * stay, and so does the session's `_serverCreatedAt`. The rules require
 * that field, and sessions from older builds lack it: pass
 * `addServerCreatedAt` for those (`lacksServerCreatedAt`).
 */
export async function saveSessionEdit(
  uid: string,
  id: string,
  edit: Pick<Session, "rawTranscript" | "formattedTranscript">,
  addServerCreatedAt: boolean,
): Promise<void> {
  if (!db) return;
  await setDoc(
    doc(sessionsCol(uid), id),
    addServerCreatedAt ? { ...edit, _serverCreatedAt: serverTimestamp() } : edit,
    { merge: true },
  );
}

/**
 * True when a session read from Firestore has no `_serverCreatedAt`
 * (written by a build from before the field existed).
 */
export function lacksServerCreatedAt(session: Session): boolean {
  return !(session as { _serverCreatedAt?: unknown })._serverCreatedAt;
}

/** Every session of the account, newest first, read in pages (lib/allSessions). */
export async function loadAllSessions(uid: string): Promise<Session[]> {
  if (!db) return [];
  const PAGE = 500;
  const out: Session[] = [];
  let after: Awaited<ReturnType<typeof getDocs>>["docs"][number] | undefined;
  for (;;) {
    const q = after
      ? query(sessionsCol(uid), orderBy("createdAt", "desc"), startAfter(after), limit(PAGE))
      : query(sessionsCol(uid), orderBy("createdAt", "desc"), limit(PAGE));
    const snap = await getDocs(q);
    for (const d of snap.docs) out.push(d.data() as Session);
    if (snap.docs.length < PAGE) return out;
    after = snap.docs[snap.docs.length - 1];
  }
}

/** Delete a session. Mirrors the local delete in historyStore. */
export async function deleteSession(uid: string, id: string): Promise<void> {
  if (!db) return;
  await deleteDoc(doc(sessionsCol(uid), id));
}

// ─── App icons ──────────────────────────────────────────
//
// One document per unique app the user has dictated into. Keyed by
// the app's display name ("Chrome", "VS Code"), which Rust resolves
// from the foreground window's process image path. Body:
//   { name: string, iconBase64: string, lastSeenAt: server timestamp }
//
// Session docs carry `appName` only; the icon is joined at render
// time via appIconsStore. This dedups ~2–5 KB of PNG data per dictation
// into a one-time cost per app.

function appIconsCol(uid: string): CollectionReference<DocumentData> {
  if (!db) throw new Error("Firestore not initialized");
  return collection(db, "users", uid, "appIcons");
}

/** Upsert the icon for a given app name. Safe to call repeatedly; a
 *  `merge: true` setDoc keeps the `firstSeenAt` field intact if present. */
export async function saveAppIcon(
  uid: string,
  name: string,
  iconBase64: string,
): Promise<void> {
  if (!db) return;
  if (!name || !iconBase64) return;
  // Sanitize the doc id: Firestore rejects `/` and `.` in path
  // segments. App names we generate are already safe but a defensive
  // replace covers edge cases (weird exe names, future localisations).
  const id = name.replace(/[./\[\]#]/g, "_");
  await setDoc(
    doc(appIconsCol(uid), id),
    {
      name,
      iconBase64,
      lastSeenAt: serverTimestamp(),
    },
    { merge: true },
  );
}

/** Subscribe to the full appIcons collection. Fires with the whole
 *  map on every change so the caller can `setAll()` in one go. */
export function subscribeToAppIcons(
  uid: string,
  onUpdate: (iconsByName: Record<string, string>) => void,
): Unsubscribe {
  if (!db) return () => {};
  return onSnapshot(appIconsCol(uid), (snap) => {
    const map: Record<string, string> = {};
    for (const d of snap.docs) {
      const data = d.data() as { name?: string; iconBase64?: string };
      if (data.name && data.iconBase64) {
        map[data.name] = data.iconBase64;
      }
    }
    onUpdate(map);
  });
}

/** Remove the icon doc for a given app. Called when the LAST session
 *  using this app is deleted — prevents orphaned icons from sitting
 *  in Firestore forever. Sessions for the same app that still exist
 *  keep their row rendering because the in-memory fallback on
 *  `session.appIcon` takes over once the store entry is gone. */
export async function deleteAppIcon(uid: string, name: string): Promise<void> {
  if (!db) return;
  if (!name) return;
  const id = name.replace(/[./\[\]#]/g, "_");
  await deleteDoc(doc(appIconsCol(uid), id));
}

// ─── Snippets ────────────────────────────────────────
//
// User-defined text-expansion shortcuts. Post-dictation Rust scans
// the transcript for snippet triggers and substitutes their values
// before paste. See snippetsStore + hotkey::expand_snippets.

function snippetsCol(uid: string): CollectionReference<DocumentData> {
  if (!db) throw new Error("Firestore not initialized");
  return collection(db, "users", uid, "snippets");
}

export async function saveSnippet(
  uid: string,
  snippet: Snippet,
): Promise<void> {
  if (!db) return;
  await setDoc(doc(snippetsCol(uid), snippet.id), snippet);
}

export async function deleteSnippet(uid: string, id: string): Promise<void> {
  if (!db) return;
  await deleteDoc(doc(snippetsCol(uid), id));
}

export function subscribeToSnippets(
  uid: string,
  onUpdate: (snippets: Snippet[]) => void,
): Unsubscribe {
  if (!db) return () => {};
  return onSnapshot(snippetsCol(uid), { includeMetadataChanges: true }, (snap) => {
    if (snap.metadata.fromCache) return; // see subscribeToSessions
    onUpdate(snap.docs.map((d) => d.data() as Snippet));
  });
}

// ─── Dictionary ───────────────────────────────────────
//
// Custom vocabulary biased into the speech model. See
// dictionaryStore + gcp::streaming::start (adaptation param).

function dictionaryCol(uid: string): CollectionReference<DocumentData> {
  if (!db) throw new Error("Firestore not initialized");
  return collection(db, "users", uid, "dictionary");
}

export async function saveDictionaryEntry(
  uid: string,
  entry: DictionaryEntry,
): Promise<void> {
  if (!db) return;
  await setDoc(doc(dictionaryCol(uid), entry.id), entry);
}

export async function deleteDictionaryEntry(
  uid: string,
  id: string,
): Promise<void> {
  if (!db) return;
  await deleteDoc(doc(dictionaryCol(uid), id));
}

export function subscribeToDictionary(
  uid: string,
  onUpdate: (entries: DictionaryEntry[]) => void,
): Unsubscribe {
  if (!db) return () => {};
  return onSnapshot(dictionaryCol(uid), { includeMetadataChanges: true }, (snap) => {
    if (snap.metadata.fromCache) return; // see subscribeToSessions
    onUpdate(snap.docs.map((d) => d.data() as DictionaryEntry));
  });
}

// ─── Modes ──────────────────────────────────────────────────────

/** Upsert a mode document. */
export async function saveMode(uid: string, mode: Mode): Promise<void> {
  if (!db) return;
  await setDoc(doc(modesCol(uid), mode.id), mode);
}

/** Load all modes for a user. */
export async function loadModes(uid: string): Promise<Mode[]> {
  if (!db) return [];
  const snap = await getDocs(modesCol(uid));
  return snap.docs.map((d) => d.data() as Mode);
}

/**
 * Subscribe to the modes collection, so a change made on another PC
 * arrives here instead of being overwritten by this PC's older copy.
 */
export function subscribeToModes(
  uid: string,
  onUpdate: (modes: Mode[]) => void,
): Unsubscribe {
  if (!db) return () => {};
  return onSnapshot(modesCol(uid), { includeMetadataChanges: true }, (snap) => {
    if (snap.metadata.fromCache) return; // see subscribeToSessions
    onUpdate(snap.docs.map((d) => d.data() as Mode));
  });
}

/** Delete a mode. */
export async function deleteMode(uid: string, id: string): Promise<void> {
  if (!db) return;
  await deleteDoc(doc(modesCol(uid), id));
}

// ─── Settings ───────────────────────────────────────────────

/**
 * Persist changed user settings. Merges with the existing doc.
 *
 * The rules check the document as it is AFTER the merge, so a merge is
 * rejected while the stored doc still holds a field outside the
 * allowed list, however valid the patch is. `replaceSettings` clears
 * such a doc.
 */
export async function saveSettings(
  uid: string,
  settings: Partial<Settings>,
): Promise<void> {
  if (!db) return;
  await setDoc(settingsDoc(uid), settings, { merge: true });
}

/**
 * Replace the whole settings doc with `settings`, dropping every field
 * it does not contain (fields from older builds, and the old `gcp` map).
 */
export async function replaceSettings(
  uid: string,
  settings: Partial<Settings>,
): Promise<void> {
  if (!db) return;
  await setDoc(settingsDoc(uid), settings);
}

/** Load settings doc. Returns null if not yet written. */
export async function loadSettings(
  uid: string,
): Promise<(Settings & { gcp?: GCPSettings }) | null> {
  if (!db) return null;
  const snap = await getDoc(settingsDoc(uid));
  return snap.exists()
    ? (snap.data() as Settings & { gcp?: GCPSettings })
    : null;
}

// ─── User profile ────────────────────────────────

/**
 * Minimal shape of the public User object we care about.
 * Matches firebase/auth's User but decoupled so callers don't need
 * to pass the full User class around.
 */
interface UserProfileInput {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}

/**
 * Upsert the user's profile document at `users/{uid}`.
 *
 * Two reasons this exists:
 *   1. Store useful metadata (email / name / photo / timestamps).
 *   2. Promote `users/{uid}` from a ghost/implicit parent doc to a
 *      real doc. Ghost parents are inconsistently rendered by the
 *      Firebase Console Data viewer — it often shows
 *      "This collection has no documents" even when subcollections
 *      are full. Writing real fields here fixes the console display
 *      so you can see your modes/sessions/settings collections
 *      normally instead of having to navigate via direct URL.
 *
 * Uses `merge: true` so subsequent sign-ins update `lastSeenAt` (and
 * refresh email / displayName / photoURL if they changed on Google's
 * side) without clobbering anything else. `firstSeenAt` is only
 * written when the caller sets `isFirstSeen = true`.
 */
export async function saveUserProfile(
  user: UserProfileInput,
  isFirstSeen: boolean,
): Promise<void> {
  if (!db) return;
  const profile: Record<string, unknown> = {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    photoURL: user.photoURL,
    lastSeenAt: serverTimestamp(),
  };
  if (isFirstSeen) {
    profile.firstSeenAt = serverTimestamp();
  }
  await setDoc(doc(db, "users", user.uid), profile, { merge: true });
}

/**
 * Check whether the user profile doc already exists at `users/{uid}`.
 * Used to decide whether to set `firstSeenAt` on the next save.
 */
export async function userProfileExists(uid: string): Promise<boolean> {
  if (!db) return false;
  const snap = await getDoc(doc(db, "users", uid));
  return snap.exists();
}

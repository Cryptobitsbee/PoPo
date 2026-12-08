import { useEffect, useMemo, useState } from "react";
import type { Session } from "@popo/shared-types";
import { loadAllSessions } from "./firestore";
import { useAuthStore } from "../store/authStore";
import { useHistoryStore } from "../store/historyStore";
import { trackSync } from "../store/syncLogStore";

/**
 * Every session, for the totals in Stats, Account and Export. History
 * itself shows the newest ones live (hooks/useHistorySync); counting
 * only those undercounted anyone with a longer history.
 *
 * The full cloud list is read on demand and kept for ten minutes, so
 * opening Stats again does not read every session again. Sessions in the
 * live list (newer, or kept on this PC) are merged in, and deleted ones
 * are left out.
 */

const REFRESH_MS = 10 * 60 * 1000;
let cache: { uid: string; sessions: Session[]; loadedAt: number } | null = null;
/** Deleted session id → the account it was deleted from (null: none). */
const deletedIds = new Map<string, string | null>();

/** Leave a deleted session out of the cached list (HistoryPage). */
export function forgetCachedSession(
  id: string,
  uid: string | null = useAuthStore.getState().user?.uid ?? null,
): void {
  deletedIds.set(id, uid);
}

async function cloudSessions(uid: string, fresh: boolean): Promise<Session[]> {
  if (!fresh && cache?.uid === uid && Date.now() - cache.loadedAt < REFRESH_MS) {
    return cache.sessions;
  }
  const sessions = await trackSync("load", `users/${uid}/sessions/*`, () => loadAllSessions(uid));
  cache = { uid, sessions, loadedAt: Date.now() };
  // A read can still return a session deleted a moment ago. Keep leaving
  // those out; forget only the ids this account's read confirms are gone
  // (another account's read says nothing about them).
  const fetched = new Set(sessions.map((s) => s.id));
  for (const [id, owner] of [...deletedIds]) {
    if (owner === uid && !fetched.has(id)) deletedIds.delete(id);
  }
  return sessions;
}

function mergeLists(full: Session[], live: Session[]): Session[] {
  const byId = new Map<string, Session>();
  for (const s of full) if (!deletedIds.has(s.id)) byId.set(s.id, s);
  for (const s of live) byId.set(s.id, s);
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
}

/** Every session, read fresh from the cloud (Export). */
export async function allSessionsNow(): Promise<Session[]> {
  const live = useHistoryStore.getState().sessions;
  const { user, status } = useAuthStore.getState();
  if (status !== "signed-in" || !user?.uid) return live;
  return mergeLists(await cloudSessions(user.uid, true), live);
}

/** Every session, starting with the live list while the rest loads. */
export function useAllSessions(): Session[] {
  const live = useHistoryStore((s) => s.sessions);
  const uid = useAuthStore((s) => (s.status === "signed-in" ? (s.user?.uid ?? null) : null));
  // Kept with its account, so another account's totals never show while
  // the new account's list loads (or if it fails to).
  const [full, setFull] = useState<{ uid: string; sessions: Session[] } | null>(() =>
    uid && cache?.uid === uid ? { uid, sessions: cache.sessions } : null,
  );

  useEffect(() => {
    if (!uid) {
      setFull(null);
      return;
    }
    let cancelled = false;
    cloudSessions(uid, false)
      .then((sessions) => {
        if (!cancelled) setFull({ uid, sessions });
      })
      .catch(() => {
        // trackSync logged it; the live list is shown on its own.
      });
    return () => {
      cancelled = true;
    };
  }, [uid]);

  return useMemo(
    () => mergeLists(uid && full?.uid === uid ? full.sessions : [], live),
    [full, live, uid],
  );
}

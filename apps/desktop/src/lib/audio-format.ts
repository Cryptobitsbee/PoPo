/**
 * audio-format.ts — which format a stored recording is in.
 *
 * Since Session 66 PoPo stores recordings as Ogg Opus (`.opus`, MIME
 * `audio/ogg`, RFC 7845), about a tenth of the size of the 16 kHz WAV
 * used before. Recordings made by earlier versions stay `.wav`.
 *
 * Every place that turns a stored path into a Blob, an upload, or a
 * cloud object name goes through here, so the two formats can't be
 * mixed up (for example an Opus file uploaded as `audio/wav`, which
 * Storage Rules reject).
 */

import { invoke } from "@tauri-apps/api/core";

export type StoredAudioFormat = "opus" | "wav";

/** Format implied by a stored file path's extension. */
export function audioFormatOfPath(path: string): StoredAudioFormat {
  return /\.opus$/i.test(path) ? "opus" : "wav";
}

/** MIME type for a Blob or an upload of this format. */
export function audioMimeType(format: StoredAudioFormat): string {
  return format === "opus" ? "audio/ogg" : "audio/wav";
}

/**
 * Read a local recording through `cmd_read_audio_bytes`.
 *
 * The command returns raw bytes, which Tauri delivers as an
 * `ArrayBuffer`. A JSON number array (what it returned before Session
 * 66) is still accepted, so the call can't break on an IPC path that
 * serialises differently.
 */
export async function readLocalAudio(
  path: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const result = await invoke<ArrayBuffer | number[] | Uint8Array>(
    "cmd_read_audio_bytes",
    { path },
  );
  if (result instanceof ArrayBuffer) return new Uint8Array(result);
  if (result instanceof Uint8Array) return Uint8Array.from(result);
  if (Array.isArray(result)) return new Uint8Array(result);
  return new Uint8Array(0);
}

/** Firebase Storage object path for a session's recording. */
export function cloudAudioPath(
  uid: string,
  sessionId: string,
  format: StoredAudioFormat,
): string {
  return `audio/${uid}/${sessionId}.${format}`;
}

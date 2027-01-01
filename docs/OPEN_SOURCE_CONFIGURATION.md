# Open-source configuration

PoPo is offline-only. It has no sign-in, no cloud sync and no server, so a source build needs no build-time configuration: no Firebase project, no OAuth client, no required `VITE_*` values. Transcription (Vertex AI) and AI formatting (Vertex AI or Google AI Studio) use credentials each user selects at runtime in Settings.

Versions up to 0.2.1 could sign in and sync through Firebase. That code, its rules and its configuration are removed; nothing in a current build reads them.

## What must never be in the repository or a build

- GCP service-account JSON/private keys;
- Gemini/Google AI Studio API keys;
- Authenticode/Artifact Signing/Store credentials or PFX/P12 passwords.

Vite substitutes any `VITE_*` variable into client JavaScript, readable by anyone who has the executable. PoPo reads only the optional development flag `VITE_PILL_DEMO` (see `.env.example`).

## Build and validate

```powershell
pnpm install --frozen-lockfile
pnpm --filter desktop typecheck
pnpm --filter desktop build
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib
```

## Runtime GCP and Gemini credentials

Vertex AI setup happens inside Settings:

- PoPo stores only the selected service-account source **path**, project ID, and language in `%APPDATA%\ai.popo.desktop\gcp.json`.
- The external JSON remains authoritative and is never copied or deleted by PoPo.
- Grant the service account only `roles/aiplatform.user` (Vertex AI User), with the Vertex AI API (`aiplatform.googleapis.com`) enabled. Since Session 65 this one role covers transcription and, when the Vertex provider is chosen, formatting too; `roles/speech.client` is no longer used. Avoid Owner/Editor.
- Prefer a dedicated project/service account, budgets, restricted quotas, key rotation, and immediate revocation after suspected exposure.
- The AI Studio key is persisted only in `%APPDATA%\ai.popo.desktop\gemini-api-key.dpapi`, encrypted to the current Windows user through DPAPI. It is never placed in local storage or build variables.

A service-account JSON is a long-lived private key. Keep it outside the repository, restrict file permissions, never attach it to bug reports, and delete/revoke it in Google Cloud when no longer needed.

The webview's Content Security Policy (`tauri.conf.json`) allows connections only to `aiplatform.googleapis.com`, `oauth2.googleapis.com` (the service-account token exchange) and `generativelanguage.googleapis.com`. The requests themselves are made by the Rust core.

## Official-release checklist

Before producing an official executable:

- build only from a reviewed clean revision in a protected release environment;
- run the checks in `docs/RELEASE_SECURITY_CHECKLIST.md`;
- sign and timestamp every distributed binary/installer under the publisher identity;
- enable GitHub secret scanning/private vulnerability reporting and review Dependabot/CodeQL/audit results.

# Product

<!-- impeccable:product-schema 1 -->

<!--
  Sections marked "From the repo" were filled in from README.md, PRIVACY.md,
  docs/USER_GUIDE.md and the Microsoft Store listing
  (docs/MICROSOFT_STORE_SUBMISSION_GUIDE.md), with the owner's go-ahead,
  not from an interview. Correct anything that is wrong.
-->

## Platform

web

## Users

Windows-based engineers, writers, and knowledge workers who dictate while staying inside the application and text field where they are already working. They need fast, dependable voice input without changing windows, moving focus, or managing transcripts manually.

## Product Purpose

PoPo is a system-level voice keyboard daemon. A global hotkey captures speech, transcribes it, optionally applies a reusable writing mode, and pastes the result at the existing cursor. Success means the interaction feels like quiet operating-system infrastructure: immediate, reliable, private, and nearly invisible.

## Positioning

From the repo. Free and open source (Apache-2.0), with no subscription and no PoPo servers: audio goes from the user's PC to the user's own Google Cloud project, which Google bills directly (about $0.009 per minute of speech). It works in every Windows app by pasting at the cursor, and a mode can switch on by itself for the app in focus.

## Operating Context

From the repo.

- A Windows 10 or 11 desktop app (Tauri: Rust engine, React UI in WebView2), installed from the Microsoft Store (ID 9MVFK1RFMD2X) or the GitHub installer. It runs from the system tray and starts with Windows if the user allows it.
- Four surfaces: the floating pill (recording, processing, success and error states, with a mode label above it), the Quick Switcher (Ctrl+Shift+M), the first-run setup assistant, and the main window (History, Modes, Snippets, Dictionary, Test, Stats, Settings).
- Default hotkey Ctrl+Shift+Space, push-to-talk or toggle. Escape cancels.
- Requires the user's own Google Cloud project with billing and an internet connection. Transcription: Gemini 3.5 Transcribe Live (a Preview model). Mode rewriting: Gemini 3.5 Flash-Lite on Vertex AI or Google AI Studio.

## Capabilities and Constraints

From the repo.

- Modes: Auto (cleanup during transcription, no extra AI step), Casual, Professional, Email, Code, and the user's own prompts, with optional app bindings, a per-mode hotkey, sound and spoken-language hint. Modes only apply while Auto-format is on.
- 86 languages with automatic detection and mid-sentence switching. A chosen language is a hint, not a filter.
- Dictations up to two hours; a crash-safe copy can be recovered from History.
- Snippets (spoken triggers that expand to saved text) and a Dictionary of up to 1,000 terms.
- Offline-only: no account, no sign-in, no sync. History, recordings, modes, snippets, the dictionary and settings stay on the PC. Audio goes to the user's own Google Cloud project to be transcribed, and text to Vertex AI or AI Studio for formatting. Settings → Privacy can export history or delete everything on the PC.
- Constraints: no analytics; the Google Cloud key file never leaves the PC; the Gemini API key is stored DPAPI-encrypted on the PC and sent only to Google's API with each request; rewritten text comes from generative AI, so users are told to check it before sending.

## Brand Personality

Quiet, precise, considered. PoPo should feel like an obsidian instrument for serious work: calm enough to disappear into the task, but refined enough to earn trust whenever it surfaces.

## Anti-references

Do not resemble a marketing surface, generic enterprise SaaS, a decorative AI assistant, or a transcription notepad. Reject neon or purple AI gradients, gratuitous glassmorphism, card-heavy dashboards, microphone decoration, invented affordances, ornamental motion, and unfamiliar controls without a task-driven reason.

## Evidence on Hand

From the repo.

- Store and GitHub screenshots with headlines: `docs/assets/marketing/v2/store/` and `docs/assets/marketing/v2/github/` (cover, apps, cleanup, modes, languages, snippets, history, privacy, cost), plus `v2/social-preview.png`.
- Logos: `docs/assets/logo-dark.png`, `docs/assets/logo-light.png`, the app icons in `apps/desktop/src-tauri/icons/` and the in-app mark `apps/desktop/public/popo-mark.svg`.
- The cost figure (about $0.009 per minute) and the 86-language list come from Google's pricing and model pages.
- None yet: user testimonials, usage numbers, reviews or press. Do not invent them.

## Product Principles

1. Preserve the user's flow: interaction should happen at the cursor with minimal attention shift.
2. Earn familiarity: standard product affordances and consistent behavior matter more than novelty.
3. Practice quiet authority: every visible element must carry information or enable an action.
4. Make state unmistakable: active, selected, disabled, processing, success, and error states must remain clear without decorative color.
5. Treat reliability and privacy as part of the interface, not implementation details.

## Accessibility & Inclusion

Support complete keyboard operation, visible focus, semantic names and states, readable contrast, and concise copy. Motion must communicate state rather than decorate, stay brief, and respect reduced-motion preferences where animation is present. Never rely on color alone to communicate status.

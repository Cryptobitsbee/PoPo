# Contributing to PoPo

Thanks for helping. Bug reports, fixes, documentation and ideas are all
welcome.

## Before you start

- **Found a bug?** Search the [issues](https://github.com/Cryptobitsbee/PoPo/issues)
  first, then open one with the bug report form.
- **Want a feature?** Open a feature request before writing code, so we can
  agree on the approach. Planned work is listed in
  [`docs/ROADMAP.md`](docs/ROADMAP.md).
- **Security issue?** Don't open a public issue. Follow [`SECURITY.md`](SECURITY.md).

## Set up

You need Windows 10 21H2+ or Windows 11, [Node.js](https://nodejs.org/) 20+,
[pnpm](https://pnpm.io/) 9, [Rust](https://rustup.rs/) 1.90+, and Visual
Studio Build Tools 2022 with the C++ workload.

```sh
git clone https://github.com/Cryptobitsbee/PoPo.git
cd PoPo
pnpm install
pnpm dev
```

Transcription needs your own Google Cloud project; see the
[Getting started](README.md#getting-started) section. PoPo needs no other
configuration; see
[`docs/OPEN_SOURCE_CONFIGURATION.md`](docs/OPEN_SOURCE_CONFIGURATION.md).

## Making a change

1. Create a branch from `main`.
2. Keep the change focused. Separate refactors from behaviour changes.
3. Run the checks below. CI runs the same ones on every pull request.
4. Open a pull request that says what changed, why, and how you tested it.

```sh
pnpm --filter desktop typecheck
pnpm --filter desktop build

cd apps/desktop/src-tauri
cargo fmt -- --check
cargo test --lib
```

### Commit messages

PoPo uses [Conventional Commits](https://www.conventionalcommits.org/) with
these types: `feat`, `fix`, `docs`, `deps`, `chore`. For example:

```
fix(paste): restore the clipboard after a failed paste
```

### Code guidelines

- **Interface:** use the design tokens in `apps/desktop/src/styles/globals.css`
  (`var(--token-name)`), not raw colours, and
  [Phosphor](https://phosphoricons.com/) icons. See
  [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md).
- **New Tauri commands** must be allowed for each window that calls them in
  `custom_command_allowed()` in `src-tauri/src/lib.rs`, with a test. A
  missing entry fails silently.
- **Paste pipeline:** read [`docs/PASTE_MECHANICS.md`](docs/PASTE_MECHANICS.md)
  first, and record what you retested in `docs/PASTE_TEST_RESULTS.md`.
- **Speech engine:** read [`docs/GEMINI_TRANSCRIBE_LIVE.md`](docs/GEMINI_TRANSCRIBE_LIVE.md)
  before changing `gcp/`. `gcp/relay.rs` carries every dictation; its limits
  were measured against the real service.
- **Data:** PoPo is offline-only. Anything new it keeps on the PC must be
  removed by `commands/local_data.rs` ("Delete all my data on this PC") and
  listed in `PRIVACY.md` in the same change. Nothing may be sent anywhere but
  the user's own Google Cloud project or AI Studio key.
- **Logs** must never contain transcripts, prompts, tokens, keys or
  service-account contents.

## License of contributions

PoPo is licensed under the [Apache License 2.0](LICENSE). Unless you state
otherwise, a contribution you submit is licensed under the same terms, as
section 5 of the license says. Keep new dependencies under a permissive
license that `apps/desktop/src-tauri/about.toml` or
`scripts/gen-third-party-notices.mjs` already accepts; a copyleft license
needs a discussion first.

## Code of conduct

Everyone taking part is expected to follow the
[code of conduct](CODE_OF_CONDUCT.md).

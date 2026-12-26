# Code signing the Windows installer

PoPo's installer (`PoPo_<version>_x64-setup.exe`) is not signed yet. This page explains what signing changes, which options are open to this project, and how each one plugs into the build. The release gate that must pass before any signed build ships is in [`RELEASE_SECURITY_CHECKLIST.md`](RELEASE_SECURITY_CHECKLIST.md) section 4.

## What signing changes

| Download | What the user sees |
| --- | --- |
| Unsigned (today) | SmartScreen shows "Windows protected your PC" with "Unknown publisher", and the user has to choose **More info → Run anyway**. Windows 11 with Smart App Control on blocks unknown unsigned apps, and the user cannot make an exception for one app. |
| Signed with a CA certificate | The verified publisher name is shown. A new publisher can still get an "unrecognized app" warning until reputation builds, which Microsoft says can take several weeks and hundreds of clean installs. |
| Microsoft Store | No warning. Microsoft re-signs Store packages. |

Since 2024 an EV certificate gets no faster reputation than an OV certificate, so paying for EV only to avoid SmartScreen is no longer worth it ([Microsoft: SmartScreen reputation](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)).

Reputation carries from one release to the next only when both are signed with the same publisher identity. Pick one identity and keep it.

## Options for PoPo

| Option | Cost | Open to PoPo | Publisher users see |
| --- | --- | --- | --- |
| [Microsoft Store](https://learn.microsoft.com/windows/apps/publish/) (MSIX) | Free individual developer account | Yes | Your Partner Center name |
| [SignPath Foundation](https://signpath.org/) | Free for qualifying open-source projects | Yes, after applying | "SignPath Foundation" |
| OV certificate from a CA (DigiCert, Sectigo, Certum, SSL.com and others) | About $150–300 a year | Yes, after identity validation | Your validated legal name |
| [Azure Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/quickstart) | About $9.99 a month | No. Individual developers must be in the USA or Canada | |
| EV certificate | $400 or more a year | Yes, but no SmartScreen benefit over OV | |

Sources: [Microsoft: Code signing options for Windows app developers](https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options), [SignPath Foundation terms](https://signpath.org/terms).

Certificates issued from 1 March 2026 are valid for at most 460 days ([CA/Browser Forum ballot CSC-31](https://cabforum.org/2025/11/17/ballot-csc-31-maximum-validity-reduction/)), and their private keys must live on a hardware token or a cloud HSM, so a CA certificate means a yearly renewal and a provider-specific signing tool.

## Recommended order

1. **Microsoft Store.** It is free, it is the only route with no warning on first install, and the packaging already exists: `pnpm --filter desktop tauri:build:msix` (see [`MICROSOFT_PARTNER_CENTER_TESTING.md`](MICROSOFT_PARTNER_CENTER_TESTING.md) and `scripts/build-msix.ps1`). The MSIX is uploaded unsigned and Microsoft signs it after certification.
2. **SignPath Foundation for the GitHub download.** Free, and it signs the same installer people download from Releases. The certificate names SignPath Foundation as the publisher, not you.
3. **An OV certificate** if you want your own name on the GitHub download. It costs money every year and needs your legal identity validated.

## How signing fits the build

Tauri signs Windows executables during `tauri build` when `bundle.windows` has either a certificate thumbprint (a certificate in the Windows certificate store) or a `signCommand`. `signCommand` runs any signing tool, with `%1` replaced by the file to sign, so it works with cloud HSM tools from CAs ([Tauri: Windows code signing](https://v2.tauri.app/distribute/sign/windows)):

```json
{
  "bundle": {
    "windows": {
      "signCommand": "<provider signing tool> ... %1"
    }
  }
}
```

Put that in a separate config file used only by the release job (as `src-tauri/tauri.store.conf.json` is for the Store), so local and pull-request builds stay unsigned and never need credentials.

The file people download is PoPo Setup (`apps/setup`), which contains the NSIS installer. Sign in this order: `popo.exe` and the NSIS installer during `tauri build`, then build Setup (`scripts/build-setup.mjs --skip-app`), then sign Setup itself. Setup's own window does not change what SmartScreen shows; only the signature and its reputation do.

Signing must run only in a protected GitHub Actions release workflow:

- triggered by a version tag, in a GitHub environment that requires your approval;
- credentials in that environment's secrets, never in the repository, a build log or an artifact;
- never available to pull requests or forks;
- every signed file verified afterwards with `signtool verify /pa /all /v`, as section 4 of the checklist lists.

## SignPath Foundation requirements

From the [SignPath Foundation terms](https://signpath.org/terms), and what each means for PoPo:

| Requirement | PoPo today |
| --- | --- |
| OSI-approved license for all components, no proprietary code | Done. Apache-2.0, and every dependency is under a permissive license (see `THIRD_PARTY_NOTICES.txt`). |
| Already released, actively maintained, functionality documented on the download page | Done. v0.1.0 is on GitHub Releases, and the README describes it. |
| Signed binaries built from the repository in a verifiable way | To do. Releases are built locally today; this needs a GitHub Actions release workflow. |
| Multi-factor authentication for everyone on the project, on GitHub and SignPath | To do. Turn it on for every maintainer account. |
| A manual approval for every signing request | Comes with the SignPath setup. |
| A "Code signing policy" section on the project home page, with the text "Free code signing provided by SignPath.io, certificate by SignPath Foundation", the team roles (authors, reviewers, approvers) and a link to the privacy policy | To do. Add it to the README after acceptance. |
| Product name and version set in every signed binary | Done. `productName` is PoPo and the version comes from `tauri.conf.json`. |
| Software that sends data to systems the user did not specify must say so during installation and let the user turn it off | Met: PoPo has no sign-in or sync. Audio goes only to the user's own Google Cloud project, and text for AI formatting to Vertex AI or the user's AI Studio key. The installer should still show or link the privacy policy. |

Apply at [signpath.org/apply](https://signpath.org/apply). SignPath reviews the project before issuing anything.

## Steps only the owner can take

These need your own accounts and identity, so they cannot be done from the repository:

- Register at [storedeveloper.microsoft.com](https://storedeveloper.microsoft.com/) and reserve the name PoPo in Partner Center.
- Apply to SignPath Foundation, or buy an OV certificate and complete the CA's identity validation.
- Turn on multi-factor authentication for every maintainer.
- Create the protected `release` environment in the GitHub repository settings and add the signing secrets there.

Once one of these is in place, the release workflow and the `signCommand` configuration can be written against the provider's actual tool.

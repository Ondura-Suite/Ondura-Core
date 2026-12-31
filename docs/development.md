# Ondura – developer guide

How Ondura is built, how to build it from source, and how releases are made. To use Ondura, download it from the [releases page](https://github.com/Ondura-Suite/Ondura-Core/releases) instead; see the [README](../README.md).

## Repository layout

```
Ondura-Core/
├── apps/
│   ├── ondura/              # the desktop suite (Tauri 2)
│   │   ├── src/             #   UI: React 19 + Fluent UI 9 (translations in src/locales)
│   │   │   ├── shell/       #     shared UI: title bar, theme, accessibility checker, macros
│   │   │   ├── lib/         #     API bindings and demo data for the browser
│   │   │   └── apps/        #     launcher (start page), mailwindow, mail, calendar, contacts, tasks, text, sheets, slides, pdf, notes, planner, diagram, forms
│   │   ├── src-tauri/       #   Rust host: commands, windows, credential store, updater, installer, MSIX package (msix/)
│   │   ├── public/          #   splash screen, app logos and file symbols (dark/: for the dark theme)
│   │   └── branding/        #   the Ondura logo, alone and with the name
│   └── setup/               # Ondura Setup for Windows (embeds the NSIS installer)
├── crates/
│   ├── mail-core/           # mail model, SQLite store, provider trait, sync engine, S/MIME keyring
│   ├── mail-imap/           # IMAP (async-imap) + SMTP (lettre), IDLE, ManageSieve
│   ├── mail-graph/          # Microsoft Graph (mail, calendar, contacts, To Do)
│   ├── mail-ews/            # Exchange Web Services (Exchange Server, NTLM)
│   ├── pim-core/            # calendars, contacts, tasks: model, store, iCalendar/vCard, recurrence, reminders
│   ├── pim-dav/             # CalDAV + CardDAV
│   ├── smime/               # S/MIME in pure Rust: X.509, PKCS#12, CMS
│   ├── i18n/                # translations of backend messages (tr!)
│   └── office/              # Office Open XML and OpenDocument reader/writer
├── docs/                    # admin guide, this guide, Microsoft Store guide, screenshots
├── scripts/release.sh       # version bump + tag
└── .github/workflows/       # CI: tests, installers, releases
```

## Architecture

- **Local first.** The UI reads only from local SQLite stores (`mail.sqlite`, `pim.sqlite`). `SyncEngine` and `PimEngine` mirror server state into them. `photos.sqlite` keeps profile pictures and sender logos for all apps: shown at once, checked with the server in the background (at most every 30 minutes); it can be deleted at any time.
- **Action queue.** User actions (read, flag, move, delete, send, save draft) change the store immediately and are queued in `pending_ops`. A background flusher sends them in order and retries with backoff (15 s up to 15 min) while the server is unreachable. A sync that runs before a queued change reached the server does not undo it locally. Messages the server refuses stay in the outbox.
- **Push.** IMAP keeps an IDLE connection on the inbox; EWS uses streaming notifications; Graph polls the inbox every minute (change notifications would need a public webhook). All folders are synced every few minutes.
- **Separate connections.** IMAP uses one connection for background sync, one for user actions and one for IDLE, so opening a message never waits behind a sync. Every operation has a timeout; broken connections are re-established.
- **Background work fails alone.** Syncs, queued actions and push loops run inside `sync::apart`, per account, folder or collection: a panic in one of them becomes an error of that part and the rest goes on. Locks of the stores recover from it. What a foreign message can put into the list is cut in `store.rs` (names, subjects, number of recipients).
- **Reading mail.** Messages are taken apart by `mimeparts.rs` (the same file as in Ondura Server), never by the mail library itself, which follows whatever a message asks for: at most 10,000 parts and 1 MB of header, a separator that never comes is looked for once, and attached messages stay closed files. `preview.rs` is the only caller.
- **Links in messages.** The frame a message is shown in runs no script. On Windows a click is caught by the page (`ReadingPane.tsx`); WebKit (Linux, macOS) calls no click handlers in such a frame, so there the link asks for a new window. `on_new_window` in `windows.rs` never opens one and passes http(s) and mailto addresses to the system instead.
- **Loading ahead.** Bodies are downloaded ahead within `provider::Ahead` (40 MB a message, 100 MB a go) and added one by one with `add_body`, so one odd message can't stop the others.
- **Requests.** Every HTTP client gets `mail_core::net::redirects()`: at most ten redirects and never from an encrypted to an unencrypted address. What an unknown server answers is read with a limit (`update::read_text`, `net::read_up_to`). Addresses that get a password, key or text go through `net::sign_in_url`: `http://` stays only in the own network. Credentials follow an address from a server's answer only on the same server (`mail_graph::address`, `follow` and `on_this_server` in `pim-dav`). No protocol signs in without TLS; ManageSieve needs STARTTLS. Text goes into IMAP commands through `quoted`, and listed names come back through `unquoted`.
- **Protocols are adapters.** Mail adapters implement `MailProvider` (`crates/mail-core/src/provider.rs`), calendar/contact adapters `PimProvider` (`crates/pim-core/src/provider.rs`). Graph and EWS implement both.
- **One process per app, one suite.** Ondura Mail, Text, Sheets, … each run in their own process (Windows, Linux), so the Task Manager or system monitor lists them separately and one app can't take the others down. The code exists once: the app crate is a library (`src-tauri/src/lib.rs`, `ondura_app::run`). On Windows release builds it is `ondura_core.dll` (`apps/ondura/core-dll`), loaded by `ondura.exe` and the small per-app programs `ondura-mail.exe`, `ondura-text.exe`, … (`apps/ondura/launcher`, each with its own name, icon and version information); on Linux the programs are links `ondura-mail`, … to `ondura`. The program name decides the app; `ondura --app mail|text|…|forms` (`calendar`, `contacts`, `tasks` open Ondura Mail on that module) and documents passed to `ondura` are handed to the right program (`windows.rs`: `owner_of`, `hand_over`, `open_elsewhere`). An argument is only a document to open when no option is in front of it (`WITH_VALUE`), and names other people chose, such as that of a library, go along in one piece with their option (`--name=…`).
- **Single instance per app** (`src-tauri/src/instance.rs`): the first process of an app claims a named pipe (Windows, per user and session) or a Unix socket (`$XDG_RUNTIME_DIR`); later launches send it their command line and end. The same channel carries "open this" between the apps, "are you running?" and "restart for an update". All processes share the stores (SQLite in WAL mode), the credential store and the web view profile, but only Ondura Mail syncs mail and calendars, keeps the tray icon and shows notifications; the other apps read the stores and reach the servers only for what they open. On macOS the suite stays one process (`suite`) with one window per app.
- **Own title bar.** Windows have no native decorations; the header is the title bar (Windows 11 style buttons on all systems).
- **Secrets** (passwords, OAuth refresh tokens, S/MIME keys) live in the OS credential store (`src-tauri/src/secrets.rs`). What it refuses, on Windows everything over 1,280 characters, goes into a user-only `secrets.json`, sealed with a key from the credential store; without a credential store everything is in there as it is, with a warning in the settings. Every app is a process of its own and reads the file again for each answer; changes are made under a lock. One that hangs with the lock doesn't stop the others: after a few seconds they write without it, and before the file is replaced everyone looks whether it is still what they read.
- **Search.** SQLite FTS5 over subject, sender and text (prefix matching, umlauts folded). Encrypted messages are not indexed and stay encrypted in the store.
- **S/MIME** (`crates/smime`): BER/DER reader, X.509, PKCS#12 (PBES2, PKCS#12 PBE with 3DES/RC2), CMS SignedData and EnvelopedData (AES-CBC, 3DES, RSA PKCS#1 v1.5 and OAEP). Chains are checked against `webpki-roots`; as issuers count only CA certificates that were valid at the time and are made for the purpose, and the signer's key must be allowed to sign (`cert::chain_trust`). Hashes for signatures only come from `cert::digest`, which refuses SHA-1 and MD5. Prepared files end early: `der::Tlv::parse` limits depth and the number of elements, and a key file has one budget of key derivation rounds (`pkcs12`). `mail-core::smime` holds the process-wide keyring; message parsing (`preview::parse_body`) and the adapters' send paths call into it. Everything goes out through `smime::protect_outgoing`: the adapters first send its `copies()`, one per hidden recipient, then the message to `recipients()`, since an encrypted message names everybody it is encrypted for (RFC 9787, 9.4.1). Services that take the recipients from the header get `readdressed` messages. Drafts go through `protect_draft`, which encrypts what is to be encrypted for its author only (9.5). Certificates of other people are kept for the addresses they are proven for only: a known authority issued them, or the user trusts them for that address (`fingerprint|address`).
- **Calendars** (`crates/pim-core`, `crates/pim-dav`): entries come from strangers. `ical::parse` reads up to 16 levels, dates and durations are worked out with checked arithmetic, and series end after 100,000 dates or at the budget of the calendar (`occurrences`; the `rrule` crate gets ASCII only, inside `catch_unwind`). The text of an entry is stored once (`event_files`), not for every date. Names of new entries on the server come from `resource_name`, never from the entry. What is written goes through `write_component` or, in the UI, `icsText` (`src/lib/ics.ts`), so that a name can't add lines or attendees. `pim-core/tests/hostile.rs` and `pim-dav/tests/foreign_names.rs` try the odd cases.
- **Office formats** (`crates/office`): each format has a reader and writer to a JSON-serialisable model shared with the UI. Parts the model doesn't cover are reported as warnings (*Datei › Informationen*). Any value in a file may be prepared: colours, fonts, numbers and sizes go through `plain.rs`, cell ranges are cut to the sheet and never walked without a limit, and no memory is reserved by a size the file states. The first use of anything in a file is free, every further one (a picture, header, layout or text that stands in many places) is paid from budgets of the whole file: `Package::copy` for what gets copied, `room` for what the model takes, a limit for parts that are read again and for XML elements (8 million in texts and presentations, 40 million in workbooks). A file that wants more is refused with "Ein Teil der Datei ist zu groß." instead of being opened in part. What belongs together is looked up in maps, never by going through another list of the file for each entry. The writers stay below the same limits, so that what was saved can be opened again: equal columns and empty cells are one element with a count, the same picture is stored once (`PackageWriter::add_media`), a comment has one range (`CommentRanges`). `tests/hostile.rs` puts odd values into every place of the sample files and uses things thousands of times.
- **Charts** (`src/apps/chart`): axes come from `niceScale` and `ticksOf`, which end for any numbers; more than 20,000 points are thinned out so that peaks stay visible (`drawable`). Charts in a workbook read their cells through `resolveChart`, which remembers the result until the workbook changes.
- **Table formulas** (`src/apps/sheets/formula.ts`) have a budget per calculation: loops and arrays whose size comes from a value pay with `spend` and `room`, and a formula that wants too much shows `#KALK!`. Patterns from a formula go through `textPattern`.
- **Foreign content in the UI.** Values from documents, mails and the clipboard get into CSS, SVG or HTML built as text only through `src/lib/css.ts`. Names from outside are looked up in a `table()` (`lib/table.ts`), long lists are compared with `least`/`most` (`lib/extremes.ts`). Regular expressions on foreign text have to run in linear time (helpers in `lib/linear.ts`, checked with long texts in `linear.test.ts`), and a replacement text from outside is passed as a function, because `$&` has a meaning in a string.
- **Extras without a file format counterpart.** Sheets keeps slicers, threaded comments, sheet views, in-cell checkboxes and data queries as JSON in the custom document property `OnduraExtras` (`docProps/custom.xml`); other apps ignore it, and threaded comments are also written as notes. Whoever made the workbook wrote that JSON: only `readExtras` (`src/apps/sheets/extras.ts`) takes it over, value by value, and leaves out what doesn't fit. What a query loads has to fit a sheet (`fits` in `dataQuery.tsx`). Text and Slides map their features to standard OOXML (OMML equations, `wps` shapes, VML watermarks, `w:documentProtection`, `p14:sectionLst`, PowerPoint comments).
- **Web services** (`src-tauri/src/textservices.rs`, `weather.rs`): LanguageTool, LibreTranslate/DeepL, Open-Meteo and the web source of data queries are called from Rust only when the user starts them. Speech output uses the system engine (PowerShell System.Speech, `say`, `spd-say`/`espeak`); dictation, live captions and Presenter Coach use the web view's speech recognition (Windows dictation via Win+H for Text).
- **Printing** (`src-tauri/src/printing.rs`, `src/shell/printView.tsx`): the office apps lay out their print view, the webview writes it into a temporary PDF for the preview, and printing uses explicit settings (WebView2 `Print` on Windows, CUPS `lp` on Linux and macOS). Every `@page` rule defines margin boxes, so browsers never add their own header and footer. The print layout must be a direct child of `<body>` (portal) and `html`, `body` need `height: auto; overflow: visible` in print: otherwise everything beyond the first page is cut off. The preview in Ondura PDF shows the file itself, not this layout.
- **Ondura PDF tools** (`src/apps/pdf`): `textModel.ts` groups pdf.js text runs into lines; `compare.ts` diffs the words of two PDFs (Myers, `diff.ts`); `ocr.ts` runs Tesseract (worker, WebAssembly core and German/English data bundled under `/ocr/` by a Vite plugin) and writes invisible text with pdf-lib; `toWord.ts` rebuilds a Text document model from the lines. pdf-lib writes every object it has read, also those of deleted and replaced pages, so a PDF is only written through `save` in `ops.ts`, which first removes what nothing uses any more (`clean.ts`); pages that are deleted or redacted go through `detach` before (form values, structure texts, previews, and the pictures and fonts only they used of a list all pages share), and pages are copied with `copyPages` in `ops.ts`, or a form field would bring its whole form along and a shared list the pictures of all other pages. A signature (`sign.ts`) counts only if it covers the file from its first byte and leaves out nothing but its own `/Contents`.
- **Notes and Planner** (`src-tauri/src/appdata.rs`): local notebooks and plans are JSON documents in the data directory (`store_*` commands, atomic writes). OneNote and Microsoft Planner go through `graph_request`, which adds the token of the chosen account for the area's scope only (`Notes.ReadWrite`, `Tasks.ReadWrite`) and allows only that area's endpoints; missing consent is reported as `ONDURA_CONSENT_REQUIRED` and granted with `graph_grant`. OneNote pages are edited as blocks with their generated ids and written back with PATCH commands (`src/apps/notes/onenote.ts`).
- **Diagrams** keep their own file format: draw.io XML (`src/apps/diagram/drawio.ts`, compressed pages are inflated with `DecompressionStream`). **Forms** live on the Ondura Server (`/api/v1/forms`, `src/apps/forms/api.ts`) in the server's form spec (`src/apps/forms/model.ts`) and are answered through their link; `.ondform` files of earlier versions are only read, to move them to the server (`fromLegacy`).
- **Questions.** Never `window.confirm()` or `alert()`: in the desktop program they answer at once with a promise, so `if (!confirm(…))` never stops anything and the action has run before the question is read. Ask with `askUser(question, action)` or `askChoice(title, text, actions)` from `src/shell/confirm.tsx` and await the answer (`confirm.test.ts` looks for the browser's own functions in the sources). What leaves Ondura PDF (saving, printing, exporting, signing) goes through `outgoing()`, which asks when areas are marked for redaction but not redacted yet.
- **Design.** The windows look like the app logos: frosted glass in front of soft light. Each app has three tones of its colour (`src/shell/tones.ts`): `light` and `base` light the ground of the window (`src/styles.css`), `base` fills buttons (white text on it reads well), and gradients and shadows end in `deep`. Large areas are panes (`PANE` in `src/shell/theme.tsx`) with 8 px between them; the title bar has no fill of its own. Text, Sheets, Slides, PDF, Notes, Planner, Diagram and Forms keep their colour, everything else follows the accent colour chosen in the settings.
- **Movement** (`src/shell/motion.ts`). One watcher per window adds it to whatever opens, closes or changes, so the code that does so needs no animation of its own. Fluent's menus, dialogs, lists to choose from, tooltips and toasts move by themselves; what an app draws itself says what it is: `data-surface` (a pane, card or bar that opens and closes), `data-list` with `data-row` (rows that come, go and change places; `useRowIds` names entries without an id), `data-mark` with `data-on` (the mark of the chosen entry glides), `data-frame` (content that is replaced), `data-pop` (a number that changes). The head of the file explains them. Tiles take the class `nx-lift`, small buttons `nx-press`, bars of a chart `nx-grow` or `nx-fill` (`src/styles.css`). Only `transform` and `opacity` move, nothing moves while nobody does anything, and who has told the system to show less movement (Windows: *Animation effects* off) gets none at all. Don't switch Fluent's own movement off with `MotionBehaviourProvider`, its progress bars can't do without. The web app moves the same way with the same times (`webmail/motion.js` in ondura-server); the installer has a few rules of its own at the end of `apps/setup/ui/setup.css`.

## Building

Requirements: Rust ≥ 1.90 and Node.js ≥ 20.

- **Linux (Debian/Ubuntu):**
  ```sh
  sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev build-essential
  ```
- **Windows:** Visual Studio Build Tools (C++ workload). WebView2 is part of Windows 10/11.

```sh
cd apps/ondura
npm ci
npx tauri dev                       # development, with hot reload
npx tauri build                     # installers in target/release/bundle/
npx tauri build --bundles deb       # only the .deb package
```

`npm run dev` alone starts the UI in the browser with **demo data** – handy for UI work without any account.

### Build-time settings

| Variable | Purpose |
| --- | --- |
| `ONDURA_GRAPH_CLIENT_ID` | Client ID of the Entra app registration used for Microsoft 365 sign-in. Without it, users have to enter a client ID when adding a Microsoft 365 account. |
| `ONDURA_UPDATE_PUBKEY` | Minisign public key for updates. Without it, Ondura announces updates but only links to the release page. |

Official builds get both from the repository variables. A fork that publishes its own builds needs its own app registration (see [admin guide › Using your own app registration](admin.md#using-your-own-app-registration-optional), with *Accounts in any organizational directory and personal Microsoft accounts*) and its own update key.

## Tests

```sh
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cd apps/ondura && npm test
```

- Office formats: fixtures created with python-docx, openpyxl and python-pptx, plus round trips (read → write → read).
- S/MIME: fixtures made with OpenSSL 3 (`crates/smime/tests/fixtures`) – PKCS#12 in OpenSSL 3, Windows and legacy formats, detached and opaque signatures, AES, 3DES and RSA-OAEP encryption. Ondura's output was verified with `openssl smime`.
- Graph and EWS: mock servers (`crates/mail-graph/tests`, `crates/mail-ews/tests`); the NTLM crypto is checked against the MS-NLMP test vectors.

Tests against real servers (ignored or skipped by default):

```sh
# IMAP (e.g. a local Dovecot): sync, IDLE, flags, action queue, move/delete, drafts
ONDURA_IMAP_TEST_PORT=10993 ONDURA_IMAP_TEST_USER=test@localhost ONDURA_IMAP_TEST_PASS=secret \
ONDURA_IMAP_TEST_CA=/path/to/ca.pem cargo test -p ondura-mail-imap --test dovecot -- --ignored --test-threads=1

# ManageSieve automatic replies (Dovecot with Pigeonhole, port 4190, with TLS)
ONDURA_SIEVE_TEST=localhost:user:password ONDURA_IMAP_TEST_CA=/path/to/ca.pem cargo test -p ondura-mail-imap live_server

# CalDAV/CardDAV (e.g. Radicale with a calendar "privat" and an address book "kontakte")
ONDURA_DAV_URL=http://127.0.0.1:5232/user/ ONDURA_DAV_USER=user ONDURA_DAV_PASS=password \
cargo test -p ondura-pim-dav --test radicale -- --ignored --test-threads=1
```

## Continuous integration

Ondura is built only by **GitHub Actions** (`.github/workflows/build.yml`): every push runs the tests and builds Ondura Setup and the NSIS installer for Windows, `.deb`/`.rpm`/`.AppImage` for Linux and a universal `.dmg` (plus `Ondura_<version>_universal.app.tar.gz` for the updater) for macOS. A tag `vX.Y.Z` publishes a GitHub release.

GitHub has too few Macs at times and cancels a job that gets none within a quarter of an hour. The job `again` of the build then asks `retry.yml` to start such jobs once more, up to seven times, for the newest commit of `main` and the newest version only; what ran and failed stays as it is. By hand: Actions › Retry › Run workflow, with the number at the end of the build's address.

Whoever gets hold of the update key can hand every installed Ondura a program of their own, and a build runs code of a few hundred packages (build scripts, macros, npm). So the two never meet:

- `test` and `bundle` build and get no secrets. A certificate for the installers, where one is set up, is only given to steps of its own, which run `tauri bundle` on what is already built.
- `sign` is the only job with the update key. It runs on a fresh machine, takes the finished files of `bundle` and starts nothing but Tauri's signer; the signatures are the artifact `ondura-signatures`. A new package type with updates has to be added to its list (it expects five).
- `release` and `apt` publish what the others made.

Actions that aren't GitHub's own are pinned to a commit, builds use the versions of the lock files (`--locked`, `npm ci`), and `apps/ondura/.npmrc` keeps npm packages from running anything while they are installed. None of ours needs that; one that does has to be built explicitly (`npm rebuild <name> --ignore-scripts=false`).

Repository settings used by the workflow:

| Name | Kind | Content |
| --- | --- | --- |
| `ONDURA_GRAPH_CLIENT_ID` | variable | Client ID of the Entra app registration |
| `ONDURA_UPDATE_PUBKEY` | variable | Content of `update.key.pub` |
| `TAURI_SIGNING_PRIVATE_KEY` | secret | Content of `update.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | secret | Its password, if set |

## Releases and updates

The updater (`apps/ondura/src-tauri/src/update.rs`) reads the latest release of `Ondura-Suite/Ondura-Core`, downloads the installer for the running system from that repository's release assets and installs it only if its minisign signature (`<file>.sig`) matches `ONDURA_UPDATE_PUBKEY`.

The download runs in the background (`update_download`), `update_install` hands the verified file to the privileged helper in `update_helper.rs`, which checks the signature and version again before installing:

- Windows: service `OnduraUpdate` (registered in `windows/installer-hooks.nsh`), entry point `ondura.exe --update-service`.
- Linux: `linux/ondura-update.path` + `linux/ondura-update.service` (installed with `linux/postinst.sh`), entry point `ondura --apply-update`.

The Ondura agent (`agent.rs`, entry point `ondura --agent`) is a second service for computers that an Ondura server manages: `managed_updates.rs` asks the person and enrolls the computer, `agent_setup.rs` keeps the list of servers, which only the update helper writes, `hardware.rs` collects what is reported. Windows: `OnduraAgent` in `windows/installer-hooks.nsh`; Linux: `linux/ondura-agent.service`.

Fallbacks are a UAC prompt (Windows) and `pkexec` (Linux).

One-time key setup:

```sh
cd apps/ondura
npx tauri signer generate -w ~/.ondura/update.key
```

Keep `update.key` and its password safe: without them no further updates can be published, and installed versions only accept updates signed with this key. Never commit the private key.

Publishing a release – either in GitHub under *Actions › Release › Run workflow* (optionally with a version; empty means the current version if it hasn't been released yet, otherwise the next patch version), or locally:

```sh
scripts/release.sh 0.2.0          # sets the version everywhere, commits and tags
git push origin main v0.2.0       # CI builds, signs and publishes the release
```

Both end in the *Build* workflow for the tag, whose job `sign` signs the installers (secrets `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) and whose job `release` attaches them to the GitHub release. Builds of other commits only keep the installers as workflow artifacts (zipped by GitHub).

## Windows code signing

Unsigned Windows builds get SmartScreen warnings and are sometimes reported by Defender's machine learning (e.g. `Trojan:Win32/Bearfoos.B!ml`) – an installer that unpacks and starts another installer, as Ondura Setup does, looks like a dropper to these heuristics. Authenticode signing fixes this; `scripts/windows-sign.ps1` signs `ondura.exe`, the NSIS installer and uninstaller (as Tauri's `signCommand`, set by CI), `ondura_core.dll` and the per-app programs (`scripts/windows-binaries.ps1`, which builds them as Tauri's `beforeBundleCommand`, `src-tauri/tauri.windows.conf.json`) and Ondura Setup. Configure one of:

- **Azure Artifact Signing** (formerly Trusted Signing; for organisations in the EU, individual developers only in the USA and Canada): secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` (app registration with the *Artifact Signing Certificate Profile Signer* role), `ARTIFACT_SIGNING_ENDPOINT` (e.g. `https://weu.codesigning.azure.net`), `ARTIFACT_SIGNING_ACCOUNT`, `ARTIFACT_SIGNING_PROFILE`.
- **A code signing certificate as `.pfx`**: secrets `WINDOWS_CERTIFICATE` (base64 of the file) and `WINDOWS_CERTIFICATE_PASSWORD`.

Without them the build stays unsigned. With them the workflow bundles a second time after the build (steps *Sign with the certificate*), so the build itself never sees the certificate. Until then, a false positive can be reported at <https://www.microsoft.com/wdsi/filesubmission> (*Software developer*, select *Incorrectly detected as malware*).

## Microsoft Store (MSIX)

The *Build* workflow also packs the Windows build as MSIX (`scripts/windows-msix.ps1`, manifest and texts in `apps/ondura/src-tauri/msix`) as the artifact `ondura-msix`; it is uploaded to Partner Center and also attached to the GitHub release (unsigned, so not installable by double-clicking). The Store signs the package, so it needs no certificate. Running from the package, Ondura leaves updates to the Store and uses the Start entries' AppUserModelIDs (`src-tauri/src/package.rs`). Identity values, submission and local testing: [store.md](store.md).

## macOS

- One universal bundle (`--target universal-apple-darwin`), macOS 11 or later. Without the optional secrets `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY` (signing) and `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` (notarization) the app is signed ad hoc, and Gatekeeper asks users to confirm the first start (right-click › Open, or *System Settings › Privacy & Security*).
- Windows keep the system traffic lights over Ondura's own title bar (`chrome` in `windows.rs`, left padding in `SuiteHeader.tsx`).
- `src/macos.rs`: menu bar (its *Edit* menu makes ⌘C/⌘V work in the webview), documents opened from Finder (`RunEvent::Opened`), Dock click without windows (`RunEvent::Reopen`).
- PDF export: WKWebView print operation saved to a file (`pdf.rs`). Updates: `Ondura.app.tar.gz` replaces the bundle (`install_macos` in `update.rs`).
- Shortcut labels show ⌘ instead of Strg/Ctrl (`tl()`); keyboard handlers accept `metaKey` like `ctrlKey`.

## Context menus and taskbar

- The webview's own context menu is turned off in every window (`src/shell/contextMenu.tsx`, rendered in `main.tsx`). Components open their own menu with `openContextMenu(e, items)` in an `onContextMenu` handler; text fields and selected text without one get a standard edit menu (undo, cut, copy, paste, select all). Paste reads the clipboard through `navigator.clipboard`, falling back to the clipboard plugin.
- Each app has its own program and process. On Windows every window also gets its app's AppUserModelID (`de.mirranet.ondura.<app>`, `windows.rs`) and the Start menu/desktop shortcuts (pointing at `ondura-<app>.exe`) the same id (`ONDURA_SET_AUMID` in `windows/installer-hooks.nsh`), so every app has its own taskbar button and can be pinned separately.

## Translations

German is the source language: UI texts are written in German and wrapped in `tl()` (frontend) or `tr!()` (Rust); the German text is the key of the translation catalogs.

| Part | Function | Catalogs |
| --- | --- | --- |
| UI (`apps/ondura/src`) | `tl("Seite {0} von {1}", page, total)`, `tlc("app", "Tabellen")` for words with several meanings | `apps/ondura/src/locales/<code>.json` |
| Backend (errors, notifications, tray, compatibility notes) | `ondura_i18n::tr!("Die Datei konnte nicht gelesen werden: {0}", e)` | `crates/i18n/locales/<code>.json` |
| Windows setup (`apps/setup/ui`) | `T("…")` in `i18n.js` | `apps/setup/ui/i18n.js` |
| NSIS installer | `$(OnduraAppsTitle)` | `LangString`s in `windows/installer.nsi` |

- Placeholders are `{0}`, `{1}` …; keep them in every translation.
- The language is chosen in *Hilfe › Sprache* (stored in `localStorage` as `ondura.lang`, default: system language, fallback English). Each window reports it to the backend (`set_language`), which stores it for the next start.
- Dates and numbers use `LOCALE` from `src/lib/i18n.ts` instead of a fixed `"de-DE"`. The spreadsheet shows German function names only in the German UI.
- Each UI catalog is a chunk of its own; only the one of the active language is loaded (a top-level `await` in `src/lib/i18n.ts`, before any module using `tl()` runs). The language list offers the languages that have a catalog. In the backend a text a catalog lacks shows in English, then German.
- `src/lib/i18n.test.ts` fails when a `tl()` text is missing from a catalog; texts that are the same in every language (brand names, fonts) go into `src/locales/same.json`. `crates/i18n` tests that placeholders survive.

A new language needs a catalog file per part (`src/locales/<code>.json` is picked up by itself), an entry in `ALL_LANGUAGES` (`src/lib/i18n.ts`), `Lang` and `catalog_json` (`crates/i18n`), and the NSIS language in `tauri.conf.json`.

## Appearance

*Hilfe › Darstellung*, the Mail settings and Ondura Drive's settings (*Darstellung*) choose light, dark or the system's mode (`ondura.theme`, absent = system) and one of six accent colours (`ondura.accent`, absent = blue; `ACCENTS` in `src/shell/theme.tsx`, the same six as the web app). Mail, Meet, Drive, Sites and the start page use the accent colour; the editors (Text, Tabellen, Präsentation, PDF, Notizen, Planer, Diagramme, Formulare) keep their own colours (`OWN_COLOR` in `src/main.tsx`). Light/dark applies everywhere.

With an Ondura account signed in, the look is the account's (`src/shell/lookSync.ts`), shared with the web app both ways: windows ask the server (`GET /api/v1/look`, older servers `/settings`; `""` = the organization's default) at the start, when they come to the front, every minute while focused and after a sign-in, and send a change made here with `POST /settings { theme, accent }`. An unsent change (offline) is marked (`ondura.look.pending`) and sent before the server's look is taken over again. The first time an account whose look was never chosen meets this computer (`ondura.look.account`), the local choice goes to the account. Windows of one process follow through the `storage` event; the other apps' processes get the change through the Rust side (`look_changed` → `instance::Message::Look` → event `ondura-look`, `src-tauri/src/look.rs`).

## Logos

`scripts/logos.py` draws the logo of Ondura, those of the apps and the symbols of files and folders (SVG) from a table of shapes and one colour ramp per app, for the light and the dark theme. Every file also holds a plainer drawing with its lines on whole pixels, shown up to 26 px (title bars, taskbar, lists). After a change to the logos:

```sh
python3 scripts/logos.py                            # public/, branding/, setup window, tray icons
node scripts/icon-files.cjs                         # icons of the programs, the tray and the installers
node scripts/store-images.cjs                       # Store logos and hero art
python3 scripts/logos.py --server ../Ondura-Server  # the web app; run scripts/pwa-icons.js there afterwards
```

The scripts with `.cjs` need Playwright. `scripts/docs-screenshots.cjs` and `scripts/store-screenshots.cjs` renew the screenshots. A new app needs its shapes in `LOGOS` and `SMALL`, its colours in `RAMPS`, its name in `APPS` of `icon-files.cjs` and `msix-assets.py`, and a `html.dark` rule in `src/styles.css`.

## Licenses

Ondura is licensed under GPL-3.0-or-later (`LICENSE`, `license.workspace = true` in every crate). All dependencies must be compatible with it – permissive licenses (MIT, Apache-2.0, BSD, ISC, Zlib, Unicode) and MPL-2.0 are fine; GPL-2.0-only, AGPL and proprietary licenses are not.

`THIRD-PARTY-NOTICES.txt` contains the license texts of all shipped Rust crates and npm packages and is bundled with the app (shown in *Hilfe › Über Ondura*). After changing dependencies, regenerate it:

```sh
(cd apps/ondura && npm ci)
python3 scripts/third-party-notices.py
```

CI fails if the committed file is out of date.

## Commit and documentation conventions

- Code comments and technical documentation are in English; the user interface is in German.
- `crates/office` is formatted with `rustfmt --edition 2024`; the other crates and the app use a wider style and are not run through rustfmt.

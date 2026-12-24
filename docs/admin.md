# Ondura – admin guide

For IT administrators who roll out Ondura in a company, school or other organisation. End users only need the [README](../README.md) or the website [ondura.mirranet.de](https://ondura.mirranet.de).

Contents:

1. [Installation](#installation)
2. [Updates](#updates)
3. [Microsoft 365](#microsoft-365)
4. [Exchange Server (on-premises)](#exchange-server-on-premises)
5. [Ondura Server](#ondura-server)
6. [IMAP mail servers](#imap-mail-servers)
7. [CalDAV / CardDAV](#caldav--carddav)
8. [S/MIME](#smime)
9. [Network requirements](#network-requirements)
10. [Data and credentials](#data-and-credentials)
11. [Macros and security](#macros-and-security)

## Installation

### Windows

Each release contains two installers for Windows 10/11 (64-bit):

| File | Use |
| --- | --- |
| `Ondura_<version>_x64_Setup.exe` | Interactive setup in the Ondura design – for users who install themselves |
| `Ondura_<version>_x64_SilentInstall.exe` | Plain NSIS installer – for software distribution and silent installs |

Ondura is always installed **per machine** into `C:\Program Files\Ondura` and needs administrator rights. Every app is its own program and process (`ondura-mail.exe`, `ondura-text.exe`, `ondura-sheets.exe`, `ondura-slides.exe`, `ondura-pdf.exe`, `ondura-notes.exe`, `ondura-planner.exe`, `ondura-diagram.exe`, `ondura-forms.exe`, `ondura-meet.exe`, `ondura-drive.exe`, `ondura-sites.exe`, `ondura-archive.exe`; `ondura.exe` is the start page), all sharing the suite in `ondura_core.dll`. The installer adds a Start menu entry for each app that is installed (so every app, Ondura Archiv included, can be found in Windows search; updates add entries for new apps) and registers the file types `.docx`, `.xlsx`, `.pptx`, `.odt`, `.ods` and `.odp` for the office apps. Ondura Mail syncs in the background and has a tray icon; so does Ondura Meet while an Ondura account is signed in (it starts at sign-in to Windows from the `Run` key, `ondura-meet.exe --app meet --background`, for messages, calls and presence; an incoming call rings there with Meet's ring tone even while no Meet window is open, through the system's own player (PlaySound on Windows, `afplay` on macOS, `paplay`/`pw-play`/`aplay` on Linux), and a new message plays a short soft sound the same way with its notice (also while the Meet window is in front, except for the conversation open there); the setting *Run in the background* in Meet turns it off). Closing one app does not close the others.

Silent installation with the NSIS installer:

```bat
Ondura_<version>_x64_SilentInstall.exe /S                       :: all apps
Ondura_<version>_x64_SilentInstall.exe /S /APPS=mail            :: Ondura Mail only
Ondura_<version>_x64_SilentInstall.exe /S /APPS=office          :: the office apps only
Ondura_<version>_x64_SilentInstall.exe /S /APPS=mail,server     :: any combination of mail, office, server
Ondura_<version>_x64_SilentInstall.exe /S /D=D:\Apps\Ondura      :: other folder (/D= must be last)
```

The apps come in three groups, each can be installed on its own: **mail** (Ondura Mail with calendar, contacts and tasks), **office** (Text, Tabellen, Präsentation, PDF, Notizen, Planer, Diagramme; they need no server) and **server** (Meet, Drive, Sites, Archiv, Formulare; they need an account on an Ondura Server). Ondura Setup and the installer's own page offer the same three groups. `/MAILONLY` and `/OFFICEONLY` from earlier versions still work and leave the server group as it was. Without `/APPS=`, an update keeps the groups chosen at the last installation (stored in `HKLM\Software\MirraNET\Ondura`; installations from before 1.1.105 get the server group, which they always had). Running Ondura apps are closed by the installer. Uninstall silently with `"C:\Program Files\Ondura\uninstall.exe" /S`; user data stays in the user profiles (see [Data and credentials](#data-and-credentials)).

Desktop shortcuts: `/DESKTOP` creates them, `/NODESKTOP` removes them; the choice is remembered. A silent installation over an existing one (an update, or the installer run by the Microsoft Store) creates desktop shortcuts only if an Ondura shortcut is still on the desktop, so shortcuts a user deleted are not brought back.

**Default apps.** The installer registers Ondura under `HKLM\Software\RegisteredApplications` (capabilities in `HKLM\Software\MirraNET\Ondura\Capabilities`: `.docx`, `.odt`, `.xlsx`, `.ods`, `.pptx`, `.odp`, `.pdf`, `.drawio`, `.ondform` and `mailto:` links, depending on the apps installed), so it appears under *Settings › Apps › Default apps*. Windows does not allow an installer to make itself the default; interactive installations offer to open that settings page. For managed PCs, set the defaults with a default associations file, e.g. `Dism /Online /Import-DefaultAppAssociations:ondura.xml`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<DefaultAssociations>
  <Association Identifier=".docx" ProgId="Ondura.Text.docx" ApplicationName="Ondura" />
  <Association Identifier=".xlsx" ProgId="Ondura.Tabellen.xlsx" ApplicationName="Ondura" />
  <Association Identifier=".pptx" ProgId="Ondura.Praesentation.pptx" ApplicationName="Ondura" />
  <Association Identifier=".pdf" ProgId="Ondura.PDF.pdf" ApplicationName="Ondura" />
  <Association Identifier=".drawio" ProgId="Ondura.Diagramme.drawio" ApplicationName="Ondura" />
  <Association Identifier="mailto" ProgId="Ondura.Mail.mailto" ApplicationName="Ondura" />
</DefaultAssociations>
```

WebView2 is part of Windows 11 and of up-to-date Windows 10. If it is missing, the installer runs Microsoft's WebView2 setup, which it brings along (it is not downloaded during the installation); that setup then fetches the runtime from Microsoft.

### Linux

| Package | Install |
| --- | --- |
| `.deb` (Debian, Ubuntu, Mint) | `sudo apt install ./ondura_<version>_amd64.deb` |
| `.rpm` (Fedora, openSUSE, RHEL) | `sudo dnf install ./ondura-<version>-1.x86_64.rpm` |
| `.AppImage` | make it executable and run it; no installation |

The packages install all apps with one `.desktop` file each; each app runs as its own process (`ondura-mail`, `ondura-text`, …, links to `/usr/bin/ondura` created by the package). Passwords are stored via the Secret Service (GNOME Keyring, KWallet); without one, Ondura falls back to a file readable only by the user and shows a warning in the settings.

## Updates

Ondura checks the [GitHub releases](https://github.com/Ondura-Suite/Ondura-Core/releases) at start, at most every 12 hours, and via *Hilfe › Nach Updates suchen*. A new version is downloaded in the background and its signature is checked against the key built into Ondura. A *Restart* button then appears in the title bar; clicking it installs the update silently and restarts the open Ondura apps. An update that waits for a quiet moment is installed only once the last Ondura app is closed (Ondura Mail may stay in the tray). There is no installer window and no administrator prompt.

Installation is done by a small, privileged update helper that is part of the package. It accepts only files signed with the Ondura update key and only versions newer than the installed one, so users can update Ondura without being able to install anything else with it.

- **Windows:** the setup registers the service **Ondura Update** (`OnduraUpdate`, `ondura.exe --update-service`, LocalSystem, manual start). Signed-in users may start it, but not change or stop it. It takes only an installer signed with the Ondura update key, under the name it was signed with and newer than the installed version (an old release can't be brought back under a new name), copies it to `update` in Ondura's program folder, where only administrators can write, and runs it with `/S /UPDATE`, which keeps the selected apps. It takes installers on a local drive only (never a network path, which it would open with the computer's own account). Log: `update.log` in Ondura's program folder (`C:\Program Files\Ondura`), where only administrators can write. The service exists only for an installation in `C:\Program Files`, which Windows keeps closed to users. Installed anywhere else (`/D=D:\Ondura`), Ondura gets no service, because a user may have rights in a folder above and could put another program in its place; an update then shows a single UAC prompt, as it does if the service is missing or disabled. The setup still closes a folder of Ondura's own there, one with "Ondura" in its name, so that no user changes the programs the others run; other folders keep their rights. Disable automatic installation for users with `sc config OnduraUpdate start= disabled` and distribute new versions yourself.
- **Linux (`.deb`/`.rpm`):** the package installs the systemd units `ondura-update.path` and `ondura-update.service`. Ondura downloads the package into `~/.local/share/ondura/update/download` (not into `/tmp`: that folder is shared, and the helper runs with a `/tmp` of its own) and drops a request into `/var/lib/ondura/updates` (sticky, write-only for users); the path unit starts `ondura --apply-update` as root, which verifies the package, reads its version from the package itself, and installs it with `dpkg -i` / `rpm -U`. Logs: `journalctl -u ondura-update.service`. Disable with `systemctl disable --now ondura-update.path`; Ondura then falls back to `pkexec`.
- **Ondura agent** (Windows setup in `C:\Program Files`, `.deb`, `.rpm`): the service `OnduraAgent` or `ondura-agent.service` keeps a direct line to your Ondura server, so that updates can be pushed and the computer appears with its hardware under *Devices* in the Admin Center. It is installed switched off and runs only once a person agreed to the management in Ondura; when they take it back or an administrator removes the computer, it is switched off again. It has hardly any rights (`NT SERVICE\OnduraAgent` on Windows, a closed-off unit on Linux) and can't install anything itself: the update helper does, with the same checks. Which servers it talks to is in `agent.json` (`agent` in Ondura's program folder, `/var/lib/ondura/agent`), readable by administrators and the service only.
- **AppImage:** replaces itself if the user can write the file.
- **macOS:** the new `Ondura.app` replaces the installed bundle after the signature check. If the user can't write to its folder (e.g. `/Applications` for a standard user), macOS asks for an administrator password; to manage updates yourself, deploy Ondura to `/Applications` and don't give users admin rights.

The update check needs access to `api.github.com`, `github.com` and `objects.githubusercontent.com`. If these are blocked, Ondura simply finds no updates.

## Microsoft 365

Ondura signs in to Microsoft 365, Exchange Online and Outlook.com with **Microsoft Graph** and OAuth 2.0 (authorization code with PKCE, in the user's browser). It uses a multi-tenant app registration of the publisher, **MirraNET**, so you don't need to register an app yourself.

### Permissions

Ondura only uses **delegated** permissions: it acts as the signed-in user and can't access anything the user can't.

| Permission | Used for |
| --- | --- |
| `openid`, `profile`, `email`, `offline_access`, `User.Read` | Sign-in, staying signed in |
| `Mail.ReadWrite`, `Mail.Send` | E-mail |
| `Calendars.ReadWrite` | Calendar, meeting invitations, free/busy |
| `Contacts.ReadWrite` | Contacts |
| `Tasks.ReadWrite` | Tasks (Microsoft To Do) |
| `Files.ReadWrite` | Sharing attachments over 150 MB via the user's OneDrive |
| `MailboxSettings.ReadWrite` | Automatic replies, colour categories (master category list) |
| `Mail.ReadWrite.Shared`, `Mail.Send.Shared`, `Calendars.ReadWrite.Shared`, `Contacts.ReadWrite.Shared` | Shared mailboxes |
| `Files.ReadWrite.All`, `Sites.Read.All` | Office apps: open and save documents in OneDrive, files shared with the user and the SharePoint sites they follow (asked for when signing in under *Datei › Konto*; personal accounts only get `Files.ReadWrite.All`) |
| `People.Read`, `User.ReadBasic.All` | Address suggestions from the global address list, organization chart |
| `Place.Read.All` (optional) | Room finder – needs admin consent, never asked for at sign-in |
| `Notes.ReadWrite` | Ondura Notes: OneNote notebooks (asked for the first time a OneNote notebook is opened) |
| `Tasks.ReadWrite`, `User.ReadBasic.All` | Ondura Planner: plans, buckets and tasks in Microsoft Planner and the names of assigned people (asked for the first time Planner is used) |

Planner plans appear in Tasks with `Tasks.ReadWrite` (plans of the groups the user belongs to). Calendar sharing and opening colleagues' calendars use `Calendars.ReadWrite.Shared`.

### Allowing Ondura in your tenant

If users may consent to apps themselves, they can just sign in. If your tenant requires **admin consent**, users see "Administratorgenehmigung erforderlich". To approve Ondura for the whole organisation:

1. Sign in to Ondura Mail once with an account that is a *Global Administrator*, *Cloud Application Administrator* or *Application Administrator*.
2. In Microsoft's consent prompt, tick **Consent on behalf of your organization** and accept.

Afterwards Ondura appears in the [Entra admin center](https://entra.microsoft.com) under *Enterprise applications*. There you can:

- review and revoke the granted permissions (*Permissions*),
- grant admin consent for all permissions including `Place.Read.All` (*Permissions › Grant admin consent for …*) – this enables the room finder,
- limit Ondura to assigned users or groups (*Properties › Assignment required*, then *Users and groups*),
- apply Conditional Access policies (Ondura is a public client application that signs in through the system browser).

When a new Ondura version needs an additional permission, users are asked to sign in again the first time they use the feature; with admin consent you grant it once for everybody.

### Restricting sign-in to your organisation

Under *Konto hinzufügen › Microsoft 365 › Erweiterte Einstellungen*, users can enter the domain or tenant ID of the organisation (*Nur Konten dieser Organisation*). Sign-in then goes directly to your tenant instead of `common`.

### Using your own app registration (optional)

Organisations that want full control can register Ondura in their own tenant and enter its client ID under *Erweiterte Einstellungen › Eigene Anwendungs-ID*:

1. [Entra admin center](https://entra.microsoft.com) › *App registrations* › *New registration*. Name: `Ondura`. Supported account types: *Accounts in this organizational directory only*.
2. Redirect URI: platform **Public client/native (mobile & desktop)**, URI `http://localhost` (any port is allowed for loopback).
3. *Authentication*: **Allow public client flows** = *Yes*.
4. *API permissions*: add the delegated Microsoft Graph permissions from the table above, then *Grant admin consent*.
5. *Branding & properties*: optionally upload the Ondura logo.
6. Give users the *Application (client) ID*.

### OneDrive and SharePoint in the office apps

Under *Datei › Konto* users sign in with their Microsoft account, in each app separately: an account signed in to Ondura Text is not shown in Notizen or Planer until it is signed in there too (it then counts for both). The Microsoft 365 mail accounts of Ondura Mail stay in Mail, Kalender, Kontakte and Aufgaben. The Ondura account is the exception: signed in once, it counts for the whole suite. Apps that work with Ondura Server only (Drive, Forms, Sites, Meet) offer and show the Ondura account alone. The office apps open and save documents in OneDrive for Business and in the document libraries of the SharePoint sites the user follows; documents in the cloud are saved automatically. Sharing links (*Datei › Freigeben*) follow the sharing settings of your tenant.

### Shared mailboxes and rooms

- To open a shared mailbox (*Ansicht › Freigegebenes Postfach*), the user needs **Full Access** to it, and **Send As** or **Send on Behalf** to send from it (Exchange admin center › *Recipients › Mailboxes › Mailbox delegation*).
- The room finder lists room mailboxes from the directory (Graph `places`, which needs `Place.Read.All`). Rooms should belong to a room list so they are grouped by building.
- Automatic replies set in Ondura are the same as in Outlook (`mailboxSettings`); your Exchange policies for external replies apply.

## Exchange Server (on-premises)

Exchange Server 2013 SP1 and newer is supported via **Exchange Web Services (EWS)**:

- EWS must be reachable for the clients, usually `https://mail.<domain>/EWS/Exchange.asmx`.
- Authentication: NTLMv2 or Basic over HTTPS. User name as `DOMAIN\user` or `user@domain`.
- Certificates from an internal CA: Ondura shows the certificate and its SHA-256 fingerprint and can trust it after the user confirms.
- New mail arrives via EWS streaming notifications.
- Calendars, contacts, free/busy, room lists (`GetRoomLists`/`GetRooms`), automatic replies (`Get/SetUserOofSettings`) and shared mailboxes (Full Access) are supported.

Exchange Online can't be used via EWS: Microsoft is disabling it from 1 October 2026 and removing it on 1 April 2027. Use the Microsoft 365 account type instead.

## Ondura Server

[Ondura Server](https://github.com/Ondura-Suite/Ondura-Server) is a mail server with EWS and ActiveSync. Ondura Mail treats it as its own account type and signs in with Basic authentication:

- The server identifies itself: every HTTP response carries `X-Ondura-Server: Ondura-Server/<version>`, and `GET /.well-known/ondura-server` returns its version and endpoints without signing in.
- **Automatic setup** asks `https://<domain>`, `https://mail.<domain>`, `https://autodiscover.<domain>` and the MX host for that document first. If one answers, the user only enters the password; the EWS address comes from the server.
- **Manual setup**: *Add account › Ondura Server* with the server name (e.g. `mail.example.com`); Ondura checks that it is an Ondura Server before it signs in. An EWS account added under *Exchange Server* whose address points to an Ondura Server is recognised as well.
- **Mail over the native client API**: a server that offers it (`GET /api/v1/identity`, Ondura Server 0.1.5 and later) is used through `/api/v1` for mail: one change feed for the whole mailbox, push over the WebSocket `/api/v1/ws`, message sources and sending as raw MIME. Calendar, contacts and tasks, automatic replies and the address book keep using EWS, as does mail on older servers and for shared mailboxes. Switching from EWS to the client API (after a server update) loads the mailbox once more.
- **Colour categories**: the server's category list (`GET /api/v1/categories`) gives Ondura Mail the colours set in the web app; categories assigned in Ondura Mail are added to that list. Renaming or deleting a category in the web app reaches Ondura Mail with the next sync, and the category manager in Ondura Mail (Kategorisieren → Alle Kategorien, or Settings) changes the server's list, which renames or removes the category on the server's messages itself.
- **Profile pictures**: Ondura Mail shows the server's mailbox pictures (`/api/v1/avatar/<address>`) next to senders in the message list and reading pane, and the account settings set or remove one's own picture (up to 384 px). *Adjust picture* lets you move, resize and turn it in its frame first, as for contact photos, group pictures and one's own background in a Meet call.
- Certificates from an internal CA are handled as for Exchange.

## IMAP mail servers

| Service | Default port |
| --- | --- |
| IMAP with TLS / STARTTLS | 993 / 143 |
| SMTP with TLS / STARTTLS (submission) | 465 / 587 |
| ManageSieve (automatic replies) | 4190 |

- **Automatic setup:** when a user enters an address, Ondura looks for the settings in this order: `https://autoconfig.<domain>/mail/config-v1.1.xml`, `https://<domain>/.well-known/autoconfig/mail/config-v1.1.xml`, the Thunderbird ISP database (`autoconfig.thunderbird.net`, also for the domain of the MX host), DNS SRV records (RFC 6186: `_imaps._tcp`, `_imap._tcp`, `_submissions._tcp`, `_submission._tcp`) and finally `imap.`/`smtp.`/`mail.<domain>`, the domain and the MX host on the ports above. Every server is checked with a TLS handshake before it is suggested; plain-text servers are never suggested. To give your users the right settings, publish an autoconfig file or SRV records. Domains whose MX points to Microsoft 365 are offered the Microsoft 365 sign-in; a domain whose Autodiscover asks for NTLM/Negotiate is offered Exchange (EWS).
- New mail arrives via IMAP IDLE.
- **Automatic replies** need ManageSieve (RFC 5804) with the Sieve `vacation` extension, e.g. Dovecot with Pigeonhole (`protocols = … sieve`, `managesieved`). Ondura uploads a script named `ondura` and activates it. If the user already has an active Sieve script, Ondura's script includes it (needs the `include` extension) and activates it again when the reply is switched off. ManageSieve connects to the IMAP server name on port 4190 with STARTTLS and the account's credentials. A server that doesn't offer STARTTLS there never gets the password: automatic replies aren't available for its accounts then.
- Self-signed certificates can be trusted per server after confirming the SHA-256 fingerprint. The trust is kept for that server name: the same certificate shown by another server is refused again.

## CalDAV / CardDAV

Calendars, address books and task lists of any CalDAV/CardDAV server (Nextcloud, Radicale, SOGo, mailbox.org, iCloud, …). The server address is enough; collections are discovered via `.well-known`, the principal and the home sets. For Nextcloud, users should use an app password.

The password only goes to the server the user entered. Addresses in its answers, or in an invitation that is added to a calendar, are used only if they are on that server. A redirect to an unencrypted address isn't followed: if the server behind a proxy redirects to `http://`, enter the final address or correct the proxy's settings.

An entry that can't be read is left out, and the rest of the calendar is synced. Series are worked out up to 100,000 dates from their start.

## S/MIME

- Users import their own certificate with private key as PKCS#12 (`.p12`/`.pfx`) under *Einstellungen › S/MIME*. Exports from Windows, macOS, Firefox and OpenSSL work (PBES2/AES, 3DES and legacy RC2). Only **RSA** keys are supported.
- The private key is stored in the OS credential store, on Windows in a file sealed with a key from there (see [Data and credentials](#data-and-credentials)); certificates in the local profile.
- Signatures over a SHA-1 or MD5 hash don't count, neither on a message, a certificate nor a PDF: two texts with the same hash can be made. Senders whose mail program still signs like that see it after changing the signature algorithm to SHA-256.
- Signatures are checked against the Mozilla root store. Certificates from an internal CA show "Aussteller unbekannt" until the user chooses *Vertrauen* on a signed message (trusting the sender's certificate for that address). A signer's certificate needs the key usage *digital signature* or *non-repudiation*; one that is only made for encryption doesn't count as a signature. Certificates limited to certain names (name constraints) count as unknown. Revocation lists aren't checked. Central distribution of trusted CAs isn't available yet.
- Ondura signs with SHA-256 and encrypts with AES-256-CBC (RSA key transport), which current Outlook, Thunderbird and Apple Mail read. Certificates of recipients are learned from signed messages the user opens: at once if a known authority issued them, otherwise with *Vertrauen*. The global address list isn't searched for certificates yet.
- **Hidden recipients (Bcc)**: an encrypted message lists the certificates it is encrypted for, so everybody who gets it could tell who else does. Each Bcc recipient therefore gets a copy of their own, and the message for the others doesn't contain them. With Microsoft 365 these copies also appear in *Sent Items*. An encrypted message with Bcc recipients that is to be sent later waits in the outbox of the computer.
- **Drafts** of messages that are to be encrypted are saved on the server encrypted for the author only. Other mail programs need the author's certificate to open them. Without a certificate of one's own, drafts are saved as they are. Microsoft 365 takes such drafts up to 4 MB.
- Encrypted messages are stored encrypted on disk and only decrypted for display. Pictures from the web are loaded in them only on request, also with the setting to always load pictures.

## Network requirements

Ondura follows a redirect only to another encrypted address: a server that is reached with `https://` can't send the program to an `http://` address. If your autoconfig file, mail or calendar server redirects, let it point to `https://`.

`http://` addresses of Exchange, Ondura, CalDAV/CardDAV, LanguageTool and LibreTranslate servers are used only for servers in your own network (private addresses, names without a dot, `.local`, `.lan`, `.internal` and similar, Tailscale). For servers on the internet Ondura uses `https://` instead.

A sync loads new messages up to 40 MB each and 100 MB in one go. Larger ones are downloaded when they are opened.

| Destination | Purpose |
| --- | --- |
| `login.microsoftonline.com`, `graph.microsoft.com` | Microsoft 365 sign-in and data |
| `*.sharepoint.com`, `*.1drv.com`, `*.files.1drv.com` | Downloading and uploading OneDrive/SharePoint documents |
| your Exchange server (HTTPS) | Exchange Server via EWS |
| your Ondura Server (HTTPS, WebSocket) | Ondura Server: client API `/api/v1` (mail, push) and EWS; `/.well-known/ondura-server` during setup |
| your IMAP/SMTP/ManageSieve server | IMAP accounts |
| your CalDAV/CardDAV server (HTTPS) | Calendars and contacts |
| `api.github.com`, `github.com`, `objects.githubusercontent.com` | Update check and download |
| `autoconfig.thunderbird.net`, `cloudflare-dns.com`, `autoconfig.<domain>`, `autodiscover.<domain>` | Automatic account setup (only the domain of the address is sent; MX/SRV lookups via DNS over HTTPS) |
| `api.open-meteo.com`, `geocoding-api.open-meteo.com` | Weather in the calendar (only when switched on; the place name is sent) |
| `api.languagetool.org` or your own LanguageTool server | Grammar check in Text (only when started; the document text is sent) |
| `libretranslate.com` or your own LibreTranslate server, `api.deepl.com` / `api-free.deepl.com` | Translation in Text (only when started; the text is sent) |
| any address users enter in *Daten abrufen › Web* | Data queries in Sheets |

Text recognition (OCR) in Ondura PDF runs entirely on the computer; the language data for German and English is part of the installation.

Ondura sends no telemetry. Grammar check, translation and weather contact their services only when a user starts them; the server addresses can be changed in the dialogs (an own LanguageTool or LibreTranslate server keeps texts inside the company).

Dictation uses the dictation of the operating system on Windows (Win+H) and the speech recognition of the web view elsewhere; read aloud uses the speech engine of the system. Live captions and Presenter Coach in Slides need the speech recognition of the web view, which is not available on every system.

## Data and credentials

| | Windows | Linux |
| --- | --- | --- |
| Mail, calendar and contact cache, settings, S/MIME certificates | `%APPDATA%\MirraNET\Ondura\data` | `~/.local/share/ondura` |
| Passwords, OAuth refresh tokens, S/MIME private keys | Windows Credential Manager | Secret Service (GNOME Keyring / KWallet) |
| Ondura Notes notebooks and Ondura Planner plans kept on the computer (`notes\`, `planner\`; JSON) | `%APPDATA%\MirraNET\Ondura\data` | `~/.local/share/ondura` |
| User interface profile (window state, macros) | `%LOCALAPPDATA%\de.mirranet.ondura` | `~/.local/share/de.mirranet.ondura` |
| Installed apps | `C:\Program Files\Ondura\components.ini` | – |

On Linux Ondura closes these folders to the other users of the computer (mode 0700), whatever the home folder allows, and keeps temporary files (attachments being opened or dragged, print jobs) in a folder of its own, `/tmp/ondura-<uid>`, instead of in the shared `/tmp`.

The cache can be deleted at any time; Ondura downloads everything again. The `notes` and `planner` folders are not a cache: they hold the user's local notebooks and plans and belong in the backup. Removing an account in Ondura deletes its cache and its stored credentials.

The Windows Credential Manager takes no more than 1,280 characters. Longer values (private keys of certificates, most Microsoft sign-ins) are in `secrets.json` in the data folder, sealed with AES-256-GCM; the key is the entry `__ondura_file_key__` in the Credential Manager. A backup of the folder alone is therefore not enough to use them elsewhere, and without the entry the user signs in and imports the certificate again. Without a credential store (Linux without a Secret Service) all passwords are in this file as they are, readable for the user only, and the settings of Ondura Mail say so. A damaged file is kept as `secrets.damaged`.

## Macros and security

- HTML mail is shown in a sandbox: scripts never run, and remote content is blocked until the user allows it. The quote in a reply or forward leaves out the same pictures; the message that is sent has them.
- Ondura macros are JavaScript scripts that users write or record themselves. They are stored in the user's profile, never in documents, so opening a file can't run code.
- Password-protected Office files carry a checksum made with the password. If it doesn't fit, somebody without the password can have changed the file: Ondura opens it and says so under *Datei › Informationen*.
- VBA macros in `.xlsm`, `.docm` or `.pptm` files are never run. Ondura warns when opening such a file; saving it with Ondura doesn't keep the VBA project.

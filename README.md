<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/ondura/branding/wordmark-dark.svg">
    <img src="apps/ondura/branding/wordmark.svg" alt="Ondura" width="340">
  </picture>
</h1>

<p align="center"><b>Mail · Text · Sheets · Slides · PDF · Notes · Planner · Diagrams · Forms</b> – the office suite for Windows, macOS and Linux</p>

<p align="center"><a href="https://ondura.mirranet.de">ondura.mirranet.de</a></p>

<p align="center">
  <img src="apps/ondura/public/mail.svg" alt="Ondura Mail" width="48">&nbsp;&nbsp;
  <img src="apps/ondura/public/text.svg" alt="Ondura Text" width="48">&nbsp;&nbsp;
  <img src="apps/ondura/public/sheets.svg" alt="Ondura Sheets" width="48">&nbsp;&nbsp;
  <img src="apps/ondura/public/slides.svg" alt="Ondura Slides" width="48">&nbsp;&nbsp;
  <img src="apps/ondura/public/pdf.svg" alt="Ondura PDF" width="48">&nbsp;&nbsp;
  <img src="apps/ondura/public/notes.svg" alt="Ondura Notes" width="48">&nbsp;&nbsp;
  <img src="apps/ondura/public/planner.svg" alt="Ondura Planner" width="48">&nbsp;&nbsp;
  <img src="apps/ondura/public/diagram.svg" alt="Ondura Diagrams" width="48">&nbsp;&nbsp;
  <img src="apps/ondura/public/forms.svg" alt="Ondura Forms" width="48">
</p>

**Ondura** is an office suite for **Windows, macOS and Linux**: e-mail with calendar, contacts and tasks, a word processor, spreadsheets, presentations, a PDF editor, notebooks, a task planner, diagrams and forms. It has its own familiar ribbon interface, opens and saves Office Open XML (`.docx`, `.xlsx`, `.pptx`) and OpenDocument files directly, and works with Microsoft 365, Exchange and any IMAP mail server.

![Ondura Mail](docs/screenshots/mail-light.png)

## Download

<a href="https://apps.microsoft.com/detail/9nzhmbcz0v85"><img src="https://get.microsoft.com/images/en-us%20dark.svg" alt="Get it from Microsoft" width="200"></a>

On Windows, the easiest way is the [Microsoft Store](https://apps.microsoft.com/detail/9nzhmbcz0v85): the Store installs Ondura and its updates, without a SmartScreen warning.

All versions are on [ondura.mirranet.de](https://ondura.mirranet.de) and the [releases page](https://github.com/Ondura-Suite/Ondura-Core/releases):

| System | File |
| --- | --- |
| Windows 10/11 (64-bit) | `Ondura_<version>_x64_Setup.exe` |
| Windows, silent installation (software distribution) | `Ondura_<version>_x64_SilentInstall.exe` |
| macOS 11 or later (Apple silicon and Intel) | `.dmg` |
| Debian, Ubuntu, Linux Mint | `.deb` |
| Fedora, openSUSE, RHEL | `.rpm` |
| Other Linux distributions | `.AppImage` |

On Debian and Ubuntu you can also install from the MirraNET APT repository (`apt.mirranet.de`), so new versions arrive with `sudo apt upgrade`:

```sh
sudo install -d /etc/apt/keyrings
sudo curl -fsSL https://apt.mirranet.de/mirranet.gpg -o /etc/apt/keyrings/mirranet.gpg
echo "deb [signed-by=/etc/apt/keyrings/mirranet.gpg] https://apt.mirranet.de stable main" \
    | sudo tee /etc/apt/sources.list.d/mirranet.list
sudo apt update && sudo apt install ondura
```

Development builds of `main` (not released, for testing) are in the `dev` suite instead of `stable`; see [packaging/apt/README.md](packaging/apt/README.md).

![Ondura Setup](docs/screenshots/setup.png)

Every app runs as its own program – Ondura Mail, Text, Sheets and the others show up separately in the Task Manager and keep running when you close another one – and they still work together as a suite: shared accounts, opening documents and mail across apps. On Windows, the setup asks which apps to install, in three groups that each work on their own: **Ondura Mail**, the **office apps** (Text, Sheets, Slides, PDF, Notes, Planner, Diagrams; no server needed) and the **apps for an Ondura Server** (Meet, Drive, Sites, Archive, Forms). Ondura is installed for all users of the PC and keeps itself up to date: new versions are downloaded in the background, and a *Restart* button in the title bar installs them – no setup window, no administrator prompt. This works the same way with the Linux packages.

On macOS, open the `.dmg` and drag Ondura into *Applications*. Ondura opens with its start page; Mail, Text, Sheets and Slides are in the *File* menu and on the start page, and documents open in the right app from Finder. Updates install the same way after a restart; if Ondura is in a folder you can't write to, macOS asks for an administrator password once.

> [!NOTE]
> **Warning on the first installation.** Ondura is not (yet) signed with a paid certificate from Microsoft or Apple, so the system warns about the unknown publisher the first time. This happens only once; updates install without it. The Microsoft Store version shows no warning.
>
> - **Windows (SmartScreen):** "Windows protected your PC" – click **More info**, then **Run anyway**.
> - **macOS (Gatekeeper):** "Apple could not verify 'Ondura' …" – click **Done**, open *System Settings › Privacy & Security*, scroll down to *Security* and click **Open Anyway** next to Ondura, then confirm with your password. On macOS 14 and older, right-clicking Ondura in *Applications* and choosing **Open** also works. If macOS says Ondura is "damaged", run `xattr -dr com.apple.quarantine /Applications/Ondura.app` in Terminal.

**Languages:** Ondura speaks **German, English, French, Spanish, Italian, Dutch, Portuguese, Polish, Czech, Russian, Ukrainian, Turkish, Swedish, Danish, Norwegian and Finnish**. It starts in the language of your system; change it under *Help › Language*.

The source code is public, but you don't need it to use Ondura – just install it.

## The apps

| App | What it does |
| --- | --- |
| **Ondura Mail** | E-mail, calendar, contacts and tasks in one window |
| **Ondura Text** | Word processor for `.docx` and `.odt` |
| **Ondura Sheets** | Spreadsheets for `.xlsx` and `.ods` |
| **Ondura Slides** | Presentations for `.pptx` and `.odp` |
| **Ondura PDF** | View, comment on, edit, organise, protect, sign, compare and convert PDF files, with text recognition (OCR) |
| **Ondura Notes** | Notebooks with sections and pages – on your computer, on your Ondura Server or in OneNote |
| **Ondura Planner** | Plans with buckets and task cards – on your computer, on your Ondura Server or in Microsoft Planner |
| **Ondura Diagrams** | Flowcharts, org charts and network plans; saved as `.drawio` |
| **Ondura Forms** | Surveys, registrations, polls and quizzes on the Ondura Server, answered through a link, with charts of the responses |
| **Ondura Meet** | Chats, audio and video calls and meetings with the people of your Ondura Server |
| **Ondura Sites** | The team sites of your Ondura Server: pages and news, lists, document libraries, a calendar and members |
| **Ondura Archive** | The document archive of your Ondura Server: letters, invoices and contracts with full-text search, correspondents, document types and tags |
| **Ondura Drive** | Keeps your files and your Desktop, Documents and Pictures folders in sync with your Ondura Server |

The user interface is available in German, English, French, Spanish, Italian, Dutch, Portuguese, Polish, Czech, Russian, Ukrainian, Turkish, Swedish, Danish, Norwegian and Finnish.

![The start page: every app, the recent documents on this computer and on your Ondura Server, and a search through the files of all your cloud accounts](docs/screenshots/launcher.png)

### Ondura Mail

| Calendar | Contacts | Tasks |
| --- | --- | --- |
| ![Calendar](docs/screenshots/calendar.png) | ![Contacts](docs/screenshots/contacts.png) | ![Tasks](docs/screenshots/tasks.png) |

**E-mail**
- All accounts in one window, with folders, conversation view and fast full-text search (also on the server).
- **Drag and drop**: select several messages (Ctrl/Shift+click, Ctrl+A) and drag them onto a folder – also of another account; Ctrl copies. Drop messages onto Calendar, Tasks or Contacts in the app bar to make an appointment, a task or a contact; drag attachments or a message (as `.eml`) onto the desktop, files into a new message, `.eml` files onto a folder. *Attach › Cloud files* adds a file of your Ondura Server, OneDrive or SharePoint as a copy or as a sharing link.
- **Export and import a mailbox**: *Postfach exportieren…* in an account's menu saves all its folders and messages as a ZIP archive (one folder per mail folder with the original `.eml` files, plus `ondura-mailbox.json` with arrival dates, read/flag state and categories), the same format as the Ondura web app's export. *Postfach importieren…* puts such an archive, `.mbox` files (Thunderbird, Apple Mail, Google Takeout) or `.eml` files into any account: missing folders are created, Inbox/Sent/Trash… go to the account's own folders, arrival dates and flags are kept (IMAP `APPEND` date, Exchange delivery time, Ondura `received`), and messages whose Message-ID is already in the folder are skipped, so a stopped import can just be run again. Works for every account type, so mail moves between any two servers.
- **Work with windows**: double-click a message (or *Open in new window*) to open it in its own window, with its own toolbar for replying, forwarding, deleting and printing – as many as you like, side by side.
- Works offline: everything you do is applied at once and sent to the server as soon as it is reachable. Messages that could not be sent wait in the outbox.
- New mail arrives within seconds and shows a desktop notification; Ondura Mail can keep running in the tray.
- Rules, categories, flags, signatures, delayed sending, **undo send**, drafts and attachments (very large files on Microsoft 365 are shared via OneDrive).
- **Focused inbox**, pinned messages, **snooze**, ignore conversation, **sweep**, block sender and **quick steps**.
- With an **Ondura Server** account: **recall** a sent message from colleagues who haven't read it yet, **sensitivity labels** when writing (internal only, encrypted), **My templates** (the server's message templates, shared with its web app), the **quick steps** made in its web app next to your own, **read receipts** (answer a request – or as set in the web app – and see who read your message), **snooze** on the server (the message comes back also while Ondura is closed, and the web app and phones see it snoozed) and the server's **quarantine** of held-back spam to look at, release or delete; messages sent **later** (more than two minutes ahead) wait on the server and go out even while Ondura is closed – the outbox lists them and takes them back into Drafts.
- Importance, read and delivery receipts, **@mentions**, voting buttons and sending as a shared mailbox; the **global address list** suggests colleagues while you type. Mailbox quota and the online archive (Exchange) are shown in the folder pane; *Print* prints a message.
- **Person card**: a click on a name in a message shows the person – picture, title, department, office, phone and manager from the Microsoft 365 or Ondura Server directory – with *Send e-mail* and *Copy address*.
- **Automatic replies** (out of office) for Microsoft 365, Exchange and IMAP servers with Sieve – they are stored on the server and work while your PC is off.
- **Shared mailboxes** of Microsoft 365 and Exchange, shown as their own account.
- **S/MIME**: sign and encrypt messages with your certificate, check signatures and read encrypted mail. Replies to encrypted messages and forwards of them start encrypted.
- Privacy: HTML mail never runs scripts, and remote images (tracking pixels) are blocked until you allow them.

**Calendar** – day, work week, week and month views; recurring events; reminders; meeting invitations (send, accept, decline, **propose a new time**); scheduling assistant with free/busy times; room finder; drag & drop; **Teams meetings**; **shared calendars** and permissions (Microsoft 365; on an Ondura Server: who may see when you are busy, all details or edit); **calendar subscriptions** of an Ondura Server account (published `.ics` calendars the server fetches every hour); a second time zone; categories; public holidays; the weather; scheduling polls; **room booking requests** on an Ondura Server (rooms that need approval, with the requests to approve for their managers); **booking pages** of the Ondura account (people book a free time through a link, with services, team members and weekly hours; upcoming bookings can be cancelled); export as `.ics`.

**Contacts** – address books with groups and photos, vCard import and export, address completion while writing, **merge duplicates**, the **organization chart** (Microsoft 365) and the **contact groups** of an Ondura Server (made and changed here or in its web app), which expand to their members when you address a message.

**Tasks** – task lists with subtasks, due dates, recurring tasks and reminders, **My Day**, flagged e-mail as tasks and **Planner** plans with assignees (Microsoft 365).

| Signed mail | Message in its own window | Dark mode |
| --- | --- | --- |
| ![Signed message](docs/screenshots/mail-security.png) | ![Message window](docs/screenshots/message-window.png) | ![Ondura Mail in dark mode](docs/screenshots/mail-dark.png) |

### Office apps

| Text | Sheets | Slides |
| --- | --- | --- |
| ![Text](docs/screenshots/text.png) | ![Sheets](docs/screenshots/sheets.png) | ![Slides](docs/screenshots/slides.png) |

![Start page with templates](docs/screenshots/start.png)

**Ondura Text** – page view, styles, headers and footers, sections with different page layouts, columns, tables, images, shapes and text boxes, equations, drop caps, watermarks, page colour and borders, comments, tracked changes, **compare documents**, restrict editing, footnotes and endnotes, table of contents, captions and cross-references, citations and bibliography, index, mail merge, envelopes and labels, content controls (forms), templates (`.dotx`), outline view and reading mode, spell checking for German, English and French, grammar check (LanguageTool), translation, read aloud and dictation.

**Ondura Sheets** – about 500 functions including dynamic arrays, LAMBDA, GROUPBY/PIVOTBY, financial, statistical, engineering and complex-number functions; formatted tables, charts (also treemap, sunburst, box & whisker, waterfall, histogram, funnel), pivot tables and **PivotCharts**, **slicers and timelines**, sparklines, conditional formatting, data validation, filters, **Get & Transform Data** (CSV, JSON, web, other workbooks; refreshable), consolidate, what-if analysis and solver, shapes, in-cell checkboxes, threaded comments and notes, sheet views, grouped sheets, find & replace, hyperlinks, sheet protection, page layout and printing.

**Ondura Slides** – slide master, **Designer**, sections, tables, charts, editable SmartArt, pictures, **icons**, audio and video, freehand drawing, animations and motion paths, transitions including Morph, slide zoom and links, comments, presenter view, pen and laser pointer, **live captions**, **Presenter Coach**, rehearsed timings, recorded narration, handouts and notes pages, export as video.

**In the office apps**
- A **start page**: when an app opens without a file, it greets you with templates (letter, report, CV; budget, task list, invoice; one per design in Slides) and your recent files. *Ctrl+N* opens an empty document directly.
- **OneDrive and SharePoint**: open and save documents directly in the cloud, with a personal Microsoft account as well as a work or school account (*File › Account*). Documents in OneDrive are saved automatically while you work (*Automatisch speichern*), and *Datei › Freigeben* creates a link to share them. *File › Info* shows the **version history** (open or restore an earlier version), and the title bar tells you when someone else saved the document.
- **Search the commands** (*Was möchten Sie tun?*, Alt+Q) and the **quick access toolbar** (right-click any ribbon button). **AutoRecover** brings back unsaved work after a crash, and documents can be **protected with a password**.
- Files are opened and saved in their own format – no conversion. Anything a file contains that Ondura can't show is listed under *File › Info*.
- Export to PDF (*File › Export as PDF*) and **printing with Ondura's own print view** (*File › Print*, Ctrl+P): printer, copies, pages, duplex, colour and pages per sheet next to a preview of the real print-out – no browser dialog, no date or URL in the margins.
- **Accessibility checker** (*Review › Check accessibility*): finds missing alternative texts and slide titles, tables without header rows, skipped heading levels and text that is hard to read, and fixes many of them with one click.
- **Macros** (*View › Macros* in Sheets, *Developer › Macros* in Text): automate recurring work with small scripts; Sheets can record them for you. Macros are never stored in documents, so opening a file can't run code.

| Accessibility checker | Macros |
| --- | --- |
| ![Accessibility checker](docs/screenshots/accessibility.png) | ![Macros in Sheets](docs/screenshots/macros.png) |

### Ondura PDF

![Ondura PDF](docs/screenshots/pdf.png)

- **View** with page thumbnails, search, zoom, single or two-page layout and printing; links and form fields work.
- **Comment and edit**: highlight text, text boxes, freehand drawing, images; fill in **forms** and flatten them. Everything is saved as real PDF annotations, readable in any PDF reader.
- **Organise pages**: rotate, delete, duplicate, reorder by drag and drop, insert blank pages or other PDFs and images, extract pages, split a PDF into parts, merge PDFs, make a PDF from images.
- **Page numbers and watermarks**, white-out areas, and real **redaction**: marked areas are blacked out with *Apply redactions*, and Ondura asks before a file with open marks is saved, printed, exported or signed; redacted pages are rebuilt as images, so the text underneath is gone from the file, not just hidden, and so are its form values and what the page repeats for screen readers. Bookmarks, attachments and the document properties stay as they are. Deleted pages leave nothing behind either.
- **Sign**: a handwritten signature (drawn, typed or remembered on the device), and **digital signatures** with a certificate (.p12/.pfx, the same as for signed e-mail) – visible or invisible, added as an incremental update so earlier signatures stay valid. Signatures in opened files are checked and listed with their signer and status: a green tick means that the file is unchanged *and* that a known authority confirms who signed.
- **Password protection** (AES-256) with permissions for printing, copying and editing; protected PDFs open after asking for the password.
- **Edit text** in place: click a line, type the new text; it is written in the closest standard font and colour.
- **Recognise text (OCR)** in scanned PDFs: the recognised words are placed invisibly over the scan, so the PDF can be searched and copied. Runs offline with German and English built in.
- **Convert to Word**: an editable `.docx` with paragraphs, headings, lists, tables and pictures, opened in Ondura Text.
- **Compare files**: both versions side by side with every removed, added and changed word marked, a list of all changes and pages whose graphics changed.

![Comparing two PDFs](docs/screenshots/pdf-compare.png)

### Ondura Notes

![Ondura Notes](docs/screenshots/notes.png)

- Notebooks with sections, pages and subpages; headings, lists, tables, pictures and links; **tags** (to-dos you can tick off, important, question, idea …) and search across the notebook.
- Notebooks are kept **on your computer** or in **OneNote**: every Microsoft account in Ondura (Ondura Mail or *File › Account*) lists its OneNote notebooks, sections and section groups. Changes are written back to OneNote block by block, so the rest of the page stays as it is.
- **Ondura Server** notebooks: shared with people (editors or readers, *Share notebook …*) or belonging to a site; **page templates** of your own or of the notebook (*Insert › From template*, *Save as page template* in a page's context menu), **comments** on a page and its **version history** (open or restore an earlier version). **My notes** are the account's own notes on the server – the ones its web app and Outlook show – filed by notebook and section; moving one into a shared notebook (*Move to another notebook*) makes it a page there, and *Share as a document* turns it into a shared document in My files.

### Ondura Planner

| Board | Timeline |
| --- | --- |
| ![Ondura Planner](docs/screenshots/planner.png) | ![Timeline in Ondura Planner](docs/screenshots/planner-timeline.png) |

- Plans with **buckets** and **task cards**: labels, priority, progress, start and due dates, assignees, notes and checklists (optionally shown on the card).
- **Board** with drag and drop, grouped by bucket, progress, priority, due date, assignee or label; **grid**, monthly **schedule**, **timeline** (drag bars to move them, their ends to change start or due; arrows show what a task waits for) and **charts**.
- **My tasks** lists what is assigned to you in every plan – on your computer, on the Ondura Server and in Microsoft Planner – by due date.
- Plans live **on your computer**, on your **Ondura Server** (in a library: dependencies between tasks, comments and attachments, plans from templates – project, event, onboarding or your own – and *Save as template*) or in **Microsoft Planner** (work or school accounts: the plans of your groups, with people search for assignments).

### Ondura Diagrams

![Ondura Diagrams](docs/screenshots/diagram.png)

- Shapes for general use, **flowcharts** and **network and IT** plans; drag them onto the canvas, connect them by pulling the blue arrows – connectors follow their shapes (angled, straight or curved, with arrow heads and labels).
- Formatting, aligning and distributing, layers, copy and paste between windows, several pages, grid and snapping, templates (flowchart, org chart, network).
- Saved as **draw.io** files, so diagrams open in diagrams.net and draw.io files open in Ondura. Export as PDF, PNG and SVG.

### Ondura Forms

| Questions | Answers |
| --- | --- |
| ![Ondura Forms: questions](docs/screenshots/forms.png) | ![Ondura Forms: answers as charts](docs/screenshots/forms-responses.png) |

- Forms live on your **Ondura Server**: share a link, people answer in the browser – everyone in your organisation signed in, or anyone with the link – and the answers arrive on the server straight away. The web app of the server edits the same forms.
- Questions with choice (also as a drop-down list, with an answer of one's own), multiple choice, text, number, date, **star rating**, **scale** (with net promoter score), **Likert scale**, **ranking** and **file upload**; sections with **branching** by answer, required answers, colours and templates.
- **Quizzes** with right answers, points and explanations; people see their result after sending.
- Settings: who may answer, one answer per person, a closing date, a notice for each answer.
- Answers as **charts per question**, one by one, in Ondura Sheets or as a CSV table; uploaded files download from the answers.
- Forms of earlier versions (`.ondform`) move to the server when you open them.

### Ondura Meet

![Ondura Meet: a site channel with a thread](docs/screenshots/meet.png)

- **People from your Ondura Server** are suggested after the first letter when you start a conversation, add people or choose webinar presenters.
- **Chats** one to one, in groups and in the channels of your sites, with files and pictures, reactions, replies, editing, @mentions, **polls**, "is typing" and read receipts. New messages arrive right away and as system notifications.
- **Audio and video calls** with the people of a conversation (up to 8): mute, camera with **background blur**, **screen sharing**, raise hand, a chat beside the call (kept with the conversation), **recording** (saved as a video file in your drive), **polls** in the call, **live captions** with a transcript to save, a shared **whiteboard**, **breakout rooms** (the host puts people into rooms, visits them and sends a message to all) and a small window while you keep working. Calls ring in Ondura and in the Ondura web app.
- **People from other organisations**: type the full address of someone whose organisation runs its own Ondura Server in the search to chat with them, like external access between tenants. The first message is a contact request that they accept or block; the server administrators decide whether this is allowed and which organisations connect without a request (Admin Center, *Federation*). Chats with other organisations are text only and carry an *External* badge.
- **Runs in the background** while you are signed in: Ondura Meet starts with the computer and stays in the tray when its window is closed, so new messages and calls still arrive as system notifications (*Run in the background* in the status menu or the tray turns it off).
- **Presence**: a dot on people's pictures shows whether they are *Available*, *Busy*, *Away* or *Offline*, also in the Ondura web app. Ondura reports you as away after five minutes without keyboard or mouse input and as busy during a call; the dot beside *Chats* or the tray icon picks *Busy*, *Away* or *Appear offline* yourself.
- **Meetings**: start one with a link to share, join from a link, see today's meetings with *Join*; guests wait in the lobby until someone lets them in.
- **Webinars**: plan one with a time, a description and presenters, let people outside register for a personal link, and take **questions** that everyone votes on; attendees watch and listen, presenters mark questions as answered or hide them.
- Needs an Ondura account (an [Ondura Server](https://github.com/Ondura-Suite/Ondura-Server)); calls connect the computers directly.

### Ondura Sites

| Site | Document library |
| --- | --- |
| ![Ondura Sites](docs/screenshots/sites.png) | ![A document library with its views](docs/screenshots/sites-library.png) |

- The **sites** of your Ondura Server: create one from a template (team, project, event) or empty, edit it and its members (owners, editors, readers).
- **Pages and news** with sections of one to three columns and web parts – text (Markdown), news, events, a list, files, a picture gallery, links, people, a notebook and a document – and an editor for all of them.
- **Lists** with text, number, date, choice, person and yes/no columns: search, filter, sort, group, saved and shared views, an item form with sections, hints and conditional fields, comments, attachments and the history of every item.
- **Document libraries** and *My files*: folders, upload, rename, delete, recycle bin, versions, sharing links, check-out and check-in, favorites, content approval, **metadata columns** (text, number, date, choice, yes/no), sorting by any column, a filter and the columns shown, kept as **saved views** (personal, or shown to everyone and the library's default by its owners), **sensitivity labels** and folders with their own permissions; *Sync* puts a library on the computer with Ondura Drive. *Libraries* lists every library you are a member of, also those outside sites; owners make new ones, add members (owners, editors, readers), rename and delete them. Office files open in Ondura Text, Tabellen and Präsentation and are saved back to the server. Writing `@address` in a comment of such a file (also one synced by Ondura Drive) tells that person when the file is saved – a notice and an e-mail with a link, as in the server's web app. The server's **shared documents** (Markdown, edited by several people at once) are edited right in Ondura Sites, with comments, history and export.
- *My files* also lists **recent** files, **favorites** and what others **shared with you**, and searches all your files.
- The site **calendar** with invitations by mail and a subscription link for other calendar apps; the site's **conversations** (channels) open in Ondura Meet.

### Ondura Archive

![Ondura Archive: the inbox with new documents, correspondents, document types and tags](docs/screenshots/archive.png)

- The **document archive** of your Ondura Server in its own window: new documents wait in the *Inbox* until you check them, the archive learns from what you file and assigns correspondent, document type and tags by itself next time.
- Full-text search through titles, text and notes, duplicates found on upload, recycle bin; documents come in by drag and drop, from Files or from a mail.

### Ondura Drive

<img src="docs/screenshots/drive.png" alt="The Ondura Drive panel above the tray icon" width="380" align="right">

- The **Ondura folder** (`OnduraDrive` in your user folder, can be moved) holds the files of your personal drive on the server. Changes on either side are synced both ways as soon as they happen – the file system reports local changes, the server reports changes in the drive (no polling); works offline and catches up later.
- **Windows:** the Ondura folder has its own entry in the navigation pane of the Explorer and every file shows its state (only in the cloud, on this device, always on this device). With **Files On-Demand** files are downloaded when you open them; pictures, videos, PDF and Office files that are only in the cloud still have a preview (a small picture from the server, the file itself stays there); *Always keep on this device* and *Free up space* in the Explorer's context menu work as in other sync clients. *Share* (the sharing dialog with people and links), *Copy Ondura link*, *View online* and *Version history* are in the context menu too. Ondura Drive lives in the tray: its icon shows the state, a click opens the panel with the recent activity.
- **Folder backup:** Desktop, Documents and Pictures (and Music, Videos and Downloads, if you like) are saved in your drive – the same on every computer you sign in on. On **Windows** they move into the Ondura folder and Windows uses them there, also on computers where the backup was on before; to another disk every file is copied and compared before the original goes, and nothing is written over. Folders that another cloud storage keeps are copied, the originals stay. The old place becomes a link to the new one, for programs that wrote it down, and what such a program put there meanwhile comes along. Pictures and Videos open with large previews, unless you choose another view. Turn the backup of a folder off and Windows uses its old place again, with a copy of the files on this device. In the network, in the Store version, and on Linux and macOS the folders stay where they are and are synced from there.
- Deleted files go to the recycle bin on both sides; a file changed on both sides is kept twice (the computer's copy with the computer's name added). Office lock and temp files are left out; big files (up to 4 GB) are sent in pieces.
- **Site libraries**: *Sync* in Ondura Sites puts a library into its own folder under `Ondura Sites` (on Windows with Files On-Demand and its own Explorer entry).
- **Shared folders**: *Add to My files* (Ondura Sites › *Shared with me*) puts a folder someone shared with you into the Ondura folder.
- **Nothing is deleted by mistake:** a synced folder that is missing, was made again or is on a disk that isn't connected never counts as deleted files, and neither does a changed setting, another account or another folder: both sides are then compared anew and merged. Deleting many files at once asks first, on the computer as well as in the drive, and until you decide everything stays. When a library or shared folder is no longer synced, files in it that hadn't reached the server yet go to the computer's recycle bin.
- Files and folders keep their **original dates**, on every computer. A file that is **newer** on the computer than in the drive when a folder is synced for the first time isn't replaced: you choose which one to keep, or both. A nearly full drive is reported.
- In the office apps, documents in the Ondura folder get **AutoSave**, *Share* (a link to the drive's copy), *Open in browser* (the web app's editor) and their **version history** (*File › Info*); the panel's activity list shares a file with one click.
- Renaming or moving a file or folder is done the same way on the other side, so its versions and sharing links stay. The panel lists **sync problems** (which file, and why), pauses for 2, 8 or 24 hours and – on Windows – on metered connections.
- Starts when you sign in to the computer (can be turned off). On Linux the Ondura folder is in the sidebar of the file manager, and *Share*, *Copy Ondura link*, *View online* and *Version history* are in the menus of GNOME Files (Scripts) and Dolphin.

<br clear="right">

## Getting started

**Sign in with your Ondura account** (start page, or the account button at the top right): address and password of your Ondura Server account, or *Sign in with the browser* for single sign-on and two-step sign-in (Ondura then gets an app password of its own). Ondura finds the server from your address. If the account has a mailbox, it is added to Ondura Mail by itself – also when you sign in from another app, and for accounts signed in before (a mailbox you removed from Mail stays removed until you sign in again) – the server's files and libraries appear under *Open* and *Save as* in the office apps, and Ondura Meet is ready. *Security and sign-in* in the account button manages the account's password, two-step sign-in with an authenticator app and app passwords, and lists the passkeys, which are added and removed in the browser (a new app password takes the account password, switching two-step sign-in off a code as well). The Ondura account counts for the whole suite, Ondura Mail included: its mailbox there signs in with the account and has no password of its own, so when the server refuses the sign-in, *Sign in again* in Mail signs the account in again for every app. Signing in again replaces the app password this device used before, so the account's list keeps one entry per device. Microsoft accounts are signed in per app instead (the account button or *File › Account* in that app): one for OneDrive in Ondura Text need not show up in Notes or Planner, and the Microsoft 365 accounts of Ondura Mail stay in Mail. *Sign out of this app* leaves the account signed in to the other apps; on the start page, signing out removes it everywhere. Without any account Ondura works on your computer alone.


1. Open **Ondura Mail**, choose *Add account* and enter your e-mail address. Ondura finds the right settings itself – from your provider, the Thunderbird database of mail providers or your domain's DNS records, otherwise by trying the usual server names – and checks the servers before it fills them in. Addresses hosted at Microsoft 365, on an Exchange server or on an [Ondura Server](https://github.com/Ondura-Suite/Ondura-Server) are recognised, and Ondura switches to the matching account type.
2. Or pick the account type yourself:
   - **Microsoft 365 / Outlook.com** – sign in with Microsoft in your browser. For Outlook.com, Hotmail or Live accounts tick *Personal Microsoft account*.
   - **Ondura Server** – your own Ondura Server: e-mail address, password and the server name (Ondura suggests `mail.<your domain>` and checks that it is an Ondura Server).
   - **Exchange Server** (on-premises) – e-mail address, password and the EWS address of your server (Ondura suggests `https://mail.<your domain>/EWS/Exchange.asmx`).
   - **IMAP** (any other provider, e.g. GMX, Web.de, Gmail or your own server) – usually only the password is left to enter; otherwise the server names from your provider.
   - **CalDAV / CardDAV** (Nextcloud, Radicale, mailbox.org, iCloud, …) – for calendars, contacts and tasks; the server address is enough.
3. Mail, calendars, contacts and tasks of the account appear automatically. Calendars, contacts and tasks also work without any account, on your computer only.

If your company's IT has to approve Ondura first, Microsoft shows a message during sign-in. Point them to the [admin guide](docs/admin.md).

**Using OneDrive:** in Text, Sheets or Slides open *File › Account › Add account* and sign in with your Microsoft account. OneDrive (and for work accounts your SharePoint sites) then appears under *Open* and *Save as*. Microsoft 365 accounts added in Ondura Mail show their OneDrive there automatically.

**Using S/MIME:** import your certificate (`.p12`/`.pfx`) under *Settings › S/MIME*. New messages are then signed, and *Encrypt* in the message window encrypts them. Ondura learns the certificates of other people from signed messages they send you.

**Automatic replies:** *View › Automatic replies*. While they are on, a bar above the message list reminds you.

## Supported accounts

| Account | E-mail | Calendar | Contacts | Tasks |
| --- | --- | --- | --- | --- |
| Microsoft 365, Exchange Online, Outlook.com | ✅ | ✅ | ✅ | ✅ Microsoft To Do |
| Exchange Server 2013 SP1 and newer | ✅ | ✅ | ✅ | – |
| Ondura Server | ✅ | ✅ | ✅ | ✅ |
| IMAP / SMTP (any provider) | ✅ | – | – | – |
| CalDAV / CardDAV | – | ✅ | ✅ | ✅ |
| On this computer | – | ✅ | ✅ | ✅ |

Documents: your Ondura Server's files and libraries (Ondura account), OneDrive (personal), OneDrive for Business and SharePoint (work or school accounts), and files on your computer. Notes: OneNote (personal and work or school accounts). Planner: Microsoft Planner (work or school accounts). Both also work without an account, on your computer.

## Your data

Ondura keeps a copy of your mail, calendars and contacts on your computer so it is fast and works offline. Passwords and sign-ins are stored in the credential store of your system (Windows Credential Manager, the macOS keychain, or GNOME Keyring / KWallet on Linux). Private keys of certificates and long Microsoft sign-ins don't fit into the Windows Credential Manager; they are in an encrypted file whose key lies there. Only on a Linux system without a credential store are they in a file as they are, which only you can read; the settings of Ondura Mail tell you so. Ondura doesn't send data anywhere except to your own mail, calendar and cloud storage services, and checks GitHub for updates.

## More information

- [ondura.mirranet.de](https://ondura.mirranet.de) – the Ondura website.
- [Admin guide](docs/admin.md) – rollout in companies, Microsoft 365 approval, silent installation, network requirements, data locations.
- [Developer guide](docs/development.md) – architecture, building from source, tests and releases.
- [Issues](https://github.com/Ondura-Suite/Ondura-Core/issues) – report bugs or suggest features.

## License

Copyright © 2026 Niklas Linz (MirraNET)

Ondura is free software: you can redistribute it and/or modify it under the terms of the [GNU General Public License](LICENSE) as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. Ondura is distributed in the hope that it will be useful, but **without any warranty**; without even the implied warranty of merchantability or fitness for a particular purpose.

Ondura includes open-source components under their own licenses (MIT, Apache-2.0, BSD, MPL-2.0 and others; the German spell-check dictionary igerman98 under GPL-2.0/GPL-3.0). Their notices are listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt) and in the app under *Hilfe › Über Ondura*.

Contributions are accepted under the same license (GPL-3.0-or-later).

### Trademarks

The name "Ondura" and the Ondura logo are not covered by the license. Modified versions you distribute must use a different name and logo. Microsoft, Microsoft 365, Outlook, Exchange, OneDrive, SharePoint, OneNote, Planner, To Do and Teams are trademarks of the Microsoft group of companies; Apple, macOS and Gatekeeper are trademarks of Apple Inc. They are named only to describe which services and file formats Ondura works with. Ondura is an independent product with its own design and is not affiliated with, endorsed or sponsored by Microsoft or Apple.

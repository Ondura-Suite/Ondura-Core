# Store listing images

Screenshots and logos for the four Microsoft Store products
(see [store.md](../store.md)). Upload them in Partner Center under
*Store listings › <language> › Screenshots* and *Store logos*.

| Folder | Contents | Made by |
| --- | --- | --- |
| `screenshots/de`, `en`, `fr` | 1920 × 1080 PNG per language of the listing (`launcher-office`: the start page with only the apps of Ondura Office, set through `ondura.demo.apps` in the demo) | `node scripts/store-screenshots.cjs <de\|en\|fr>` |
| `images/ondura`, `mail`, `pdf` | logos and hero art per product (no language; Ondura Office uses `ondura`) | `node scripts/store-images.cjs` |

Both scripts need Playwright. The screenshot script runs the frontend's browser
demo: start `npm run dev` in `apps/ondura` first (it uses the demo data of
`src/lib/mock.ts` and the apps' sample documents; another address with
`ONDURA_DEV_URL`). The images are drawn from the app logos in
`apps/ondura/public` (rendered by `scripts/logos.py`), so run
`store-images.cjs` again after a logo change. Compress the PNGs losslessly
afterwards (`oxipng -o 3 -s docs/store/**/*.png`), as the Store files are
large otherwise.

## Store logos and hero art (`images/<product>`)

| File | Partner Center field |
| --- | --- |
| `app-tile-icon-300x300.png` | 1:1 App tile icon (300 × 300). Recommended: without it the Store shows the package logo. |
| `box-art-2160x2160.png` | 1:1 Box art (2160 × 2160) |
| `poster-art-1440x2160.png` | 2:3 Poster art (1440 × 2160) |
| `super-hero-art-3840x2160.png` | 16:9 Super hero art (3840 × 2160, no text, as required) |

## Screenshots per product, in this order

The Store takes up to 10 desktop screenshots per listing. Use the files of
the listing's language; the captions (optional, at most 200 characters) are
below.

**Ondura** (suite): `launcher`, `mail`, `calendar`, `text`, `sheets`,
`slides`, `pdf`, `planner`, `diagram`, `notes`

**Ondura Office**: `launcher-office`, `text`, `sheets`, `slides`, `pdf`, `diagram`, `notes`

**Ondura Mail**: `mail`, `calendar`, `contacts`, `tasks`, `mail-dark`

**Ondura PDF**: `pdf`, `pdf-form`, `pdf-comment`, `pdf-dark`

## Captions

| File | Deutsch | English | Français |
| --- | --- | --- | --- |
| `launcher` | Alle Apps und die zuletzt verwendeten Dokumente auf einer Startseite | All apps and your recent documents on one start page | Toutes les applications et vos documents récents sur une seule page d'accueil |
| `launcher-office` | Text, Tabellen, Präsentation, PDF, Notizen und Diagramme auf einer Startseite, mit den zuletzt verwendeten Dokumenten | Text, Sheets, Slides, PDF, Notes and Diagrams on one start page, with your recent documents | Texte, Tableur, Présentation, PDF, Notes et Diagrammes sur une seule page d'accueil, avec vos documents récents |
| `mail` | E-Mail mit IMAP, Exchange und Microsoft 365 – mehrere Konten in einem Fenster | Mail with IMAP, Exchange and Microsoft 365 – several accounts in one window | Messagerie IMAP, Exchange et Microsoft 365 – plusieurs comptes dans une seule fenêtre |
| `mail-dark` | Ondura Mail im dunklen Design | Ondura Mail in dark mode | Ondura Mail en mode sombre |
| `calendar` | Kalender mit Tages-, Wochen- und Monatsansicht | Calendar with day, week and month views | Calendrier avec vues jour, semaine et mois |
| `contacts` | Kontakte und Kontaktgruppen aller Konten | Contacts and contact groups of all accounts | Contacts et groupes de contacts de tous les comptes |
| `tasks` | Aufgaben mit Fälligkeit, Wichtig und „Mein Tag“ | Tasks with due dates, Important and My Day | Tâches avec échéances, Important et Ma journée |
| `text` | Ondura Text: Textverarbeitung mit Seitenansicht, Kommentaren und .docx | Ondura Text: word processing with page view, comments and .docx | Ondura Texte : traitement de texte avec mise en page, commentaires et .docx |
| `sheets` | Ondura Tabellen: Formeln, Diagramme und bedingte Formatierung, .xlsx | Ondura Sheets: formulas, charts and conditional formatting, .xlsx | Ondura Tableur : formules, graphiques et mise en forme conditionnelle, .xlsx |
| `slides` | Ondura Präsentation: Folien mit Designs und Diagrammen, .pptx | Ondura Slides: slides with designs and charts, .pptx | Ondura Présentation : diapositives avec thèmes et graphiques, .pptx |
| `pdf` | Ondura PDF: PDFs anzeigen, kommentieren und bearbeiten | Ondura PDF: view, annotate and edit PDFs | Ondura PDF : afficher, annoter et modifier des PDF |
| `pdf-form` | PDF-Formulare ausfüllen und unterschreiben | Fill in and sign PDF forms | Remplir et signer des formulaires PDF |
| `pdf-comment` | Markieren, Textfelder, Zeichnen, Bilder und Unterschriften | Highlights, text boxes, drawing, pictures and signatures | Surlignage, zones de texte, dessin, images et signatures |
| `pdf-dark` | Ondura PDF im dunklen Design | Ondura PDF in dark mode | Ondura PDF en mode sombre |
| `planner` | Ondura Planer: Pläne mit Buckets, Raster, Zeitplan und Zeitachse | Ondura Planner: plans with buckets, grid, schedule and timeline | Ondura Planificateur : plans avec compartiments, grille, planning et chronologie |
| `diagram` | Ondura Diagramme: Flussdiagramme und Pläne im draw.io-Format | Ondura Diagrams: flowcharts and plans in draw.io format | Ondura Diagrammes : organigrammes et plans au format draw.io |
| `notes` | Ondura Notizen: Notizbücher lokal, auf dem Ondura Server oder in OneNote | Ondura Notes: notebooks stored locally, on Ondura Server or in OneNote | Ondura Notes : blocs-notes en local, sur Ondura Server ou dans OneNote |

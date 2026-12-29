// Ondura Sites: the team sites of the Ondura Server –
// pages and news, lists, document libraries with collaborative documents,
// a calendar and the members, for the signed-in Ondura account.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  Input,
  Menu,
  MenuDivider,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarBody,
  Option,
  Radio,
  RadioGroup,
  Spinner,
  Tab,
  TabList,
  Text,
  Textarea,
  Tooltip,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  Add20Regular,
  CalendarAdd20Regular,
  CalendarLtr20Regular,
  Delete20Regular,
  DocumentAdd20Regular,
  Edit20Regular,
  Library20Regular,
  MoreHorizontal20Regular,
  News20Regular,
  PersonAdd20Regular,
  TableAdd20Regular,
  Dismiss16Regular,
  Globe20Regular,
  Folder20Regular,
  ArrowLeft20Regular,
  Save20Regular,
  FolderAdd20Regular,
} from "@fluentui/react-icons";
import { invoke } from "@tauri-apps/api/core";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { splashDone } from "../../shell/splash";
import { OnduraRequired, useOnduraAccount } from "../../shell/onduraRequired";
import { errorMessage, isTauri } from "../../lib/api";
import { LANG, LOCALE, tl } from "../../lib/i18n";
import { OPEN_SITE_KEY, onduraApi, type OnduraAccount } from "../../lib/ondura";
import { canWrite, sitesApi, type SavedSiteTemplate, type DriveEntry, type Member, type Page, type Role, type SiteDetails, type SiteEvent, type SitesApi, type SiteSummary } from "./api";
import { installDemo } from "./demo";
import { OPEN_DOC_KEY } from "../../lib/cloud";
import { ChannelsView } from "./Channels";
import { DocEditor, LibraryPage, openEntry } from "./Library";
import { Libraries } from "./Libraries";
import { writeClipboardText } from "../../shell/contextMenu";
import { ListEditor, ListPage } from "./Lists";
import { EventList, PageBody, PageEditor, PageView } from "./Pages";
import { Confirm, fmtDate, fmtTime, openExternal, Person, SiteLogo, useSiteStyles } from "./ui";
import { RecipientInput } from "../mail/RecipientInput";
import { FileIcon } from "../../shell/fileIcon";
import { askUser } from "../../shell/confirm";

type View =
  | { kind: "home" }
  | { kind: "pages" }
  | { kind: "news" }
  | { kind: "page"; id: number }
  | { kind: "newPage"; news: boolean }
  | { kind: "list"; id: number }
  | { kind: "library"; id: number }
  | { kind: "doc"; entry: DriveEntry; back: View }
  | { kind: "calendar" }
  | { kind: "members" }
  | { kind: "channels" };

const LAST_KEY = "ondura.sites.last";

export function SitesApp() {
  const s = useSiteStyles();
  useEffect(() => {
    if (!isTauri) installDemo();
  }, []);
  const account = useOnduraAccount();
  useEffect(() => {
    if (account !== undefined) setTimeout(splashDone, 50);
  }, [account]);

  if (account === undefined) return <div className={s.root} />;
  if (!account)
    return (
      <div className={s.root}>
        <SuiteHeader appName={tl("Sites")} logo="/sites.svg" />
        <OnduraRequired app="sites" />
      </div>
    );
  return <Sites key={account.key} account={account} />;
}

function Sites({ account }: { account: OnduraAccount }) {
  const s = useSiteStyles();
  const api = useMemo(() => sitesApi(account.key), [account.key]);
  const [sites, setSites] = useState<SiteSummary[] | null>(null);
  const [current, setCurrent] = useState<number | null>(() => Number(localStorage.getItem(LAST_KEY)) || null);
  const [myFiles, setMyFiles] = useState<false | "files" | "libraries">(false);
  // A shared document opened in another app (Text's "Open").
  const [handed, setHanded] = useState<DriveEntry | null>(null);
  useEffect(() => {
    const take = () => {
      try {
        const raw = localStorage.getItem(OPEN_DOC_KEY);
        if (!raw) return;
        const d = JSON.parse(raw) as { key: string; drive: number; id: number; parent: number | null; doc: number; name: string; at: number };
        if (d.key !== account.key || Date.now() - d.at > 60_000) return;
        localStorage.removeItem(OPEN_DOC_KEY);
        setHanded({ id: d.id, drive: d.drive, parent: d.parent, kind: "doc", name: d.name, size: 0, doc: d.doc, updated: 0 });
      } catch {
        /* storage unavailable */
      }
    };
    take();
    // A site asked for by another app (a team's site from Meet).
    const site = () => {
      try {
        const raw = localStorage.getItem(OPEN_SITE_KEY);
        if (!raw) return;
        const d = JSON.parse(raw) as { site: number; at: number };
        localStorage.removeItem(OPEN_SITE_KEY);
        if (Date.now() - d.at < 60_000) (setMyFiles(false), setCurrent(d.site));
      } catch {
        /* storage unavailable */
      }
    };
    site();
    const onStorage = (e: StorageEvent) => (e.key === OPEN_DOC_KEY && take(), e.key === OPEN_SITE_KEY && site());
    window.addEventListener("storage", onStorage);
    const focus = () => (take(), site());
    window.addEventListener("focus", focus);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", focus);
    };
  }, [account.key]);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [newSite, setNewSite] = useState(false);
  const loadSites = useCallback(
    () =>
      api.sites().then(
        (l) => {
          setSites(l);
          setError(null);
          setCurrent((c) => (c && l.some((x) => x.id === c) ? c : (l[0]?.id ?? null)));
        },
        (e) => setError(errorMessage(e)),
      ),
    [api],
  );
  useEffect(() => void loadSites(), [loadSites]);
  useEffect(() => {
    if (current) localStorage.setItem(LAST_KEY, String(current));
  }, [current]);

  const shown = (sites ?? []).filter((x) => !filter || x.name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <div className={s.root}>
      <SuiteHeader appName={tl("Sites")} logo="/sites.svg" searchPlaceholder={tl("Websites suchen")} onSearch={setFilter} />
      <div className={s.main}>
        <nav className={s.rail} data-mark="::after">
          <div style={{ padding: "12px 12px 6px" }}>
            <Button appearance="primary" icon={<Add20Regular />} style={{ width: "100%" }} onClick={() => setNewSite(true)}>
              {tl("Website erstellen")}
            </Button>
          </div>
          <div className={s.railList} data-list="sites">
            {!sites && !error && <Spinner size="small" />}
            {shown.map((x) => (
              <button
                key={x.id}
                data-row={x.id}
                data-on={(x.id === current && !myFiles) || undefined}
                className={mergeClasses(s.railItem, x.id === current && !myFiles && s.railActive)}
                onClick={() => (setCurrent(x.id), setMyFiles(false))}
              >
                <SiteLogo name={x.name} size={32} />
                <span className={s.railText}>
                  <span className={s.ellipsis} style={{ fontWeight: 600 }}>
                    {x.name}
                  </span>
                  {x.description && <span className={`${s.ellipsis} ${s.muted} ${s.small}`}>{x.description}</span>}
                </span>
              </button>
            ))}
            {sites?.length === 0 && (
              <Text className={s.muted} size={200} style={{ padding: 8, display: "block" }}>
                {tl("Sie sind noch in keiner Website Mitglied.")}
              </Text>
            )}
          </div>
          <div style={{ padding: "6px 8px 10px", borderTop: "1px solid var(--colorNeutralStroke2)" }}>
            <button data-on={myFiles === "files" || undefined} className={mergeClasses(s.railItem, myFiles === "files" && s.railActive)} onClick={() => setMyFiles("files")}>
              <Folder20Regular />
              <span>{tl("Meine Dateien")}</span>
            </button>
            <button data-on={myFiles === "libraries" || undefined} className={mergeClasses(s.railItem, myFiles === "libraries" && s.railActive)} onClick={() => setMyFiles("libraries")}>
              <Library20Regular />
              <span>{tl("Bibliotheken")}</span>
            </button>
          </div>
        </nav>
        <div className={s.content} data-frame={handed ? `doc${handed.id}` : myFiles || (current ? `site${current}` : sites ? "none" : "")}>
          {error && (
            <MessageBar intent="error">
              <MessageBarBody>{error}</MessageBarBody>
            </MessageBar>
          )}
          {handed ? (
            <div className={s.scroll}>
              <DocEditor key={handed.id} api={api} account={account} entry={handed} onClose={() => setHanded(null)} />
            </div>
          ) : myFiles === "libraries" ? (
            <Libraries api={api} account={account} />
          ) : myFiles ? (
            <MyFiles api={api} account={account} />
          ) : current ? (
            <SiteView
              key={current}
              api={api}
              account={account}
              siteId={current}
              onSitesChanged={() => void loadSites()}
              onDeleted={() => {
                setCurrent(null);
                void loadSites();
              }}
            />
          ) : (
            sites && (
              <div className={s.empty}>
                <Globe20Regular style={{ fontSize: 48 }} />
                <Text>{tl("Erstellen Sie eine Website für Ihr Team oder Projekt.")}</Text>
              </div>
            )
          )}
        </div>
      </div>
      {newSite && (
        <SiteDialog
          api={api}
          site={null}
          onClose={(id) => {
            setNewSite(false);
            if (id) {
              setCurrent(id);
              void loadSites();
            }
          }}
        />
      )}
    </div>
  );
}

function SiteView({ api, account, siteId, onSitesChanged, onDeleted }: { api: SitesApi; account: OnduraAccount; siteId: number; onSitesChanged: () => void; onDeleted: () => void }) {
  const s = useSiteStyles();
  const [site, setSite] = useState<SiteDetails | null>(null);
  const [view, setView] = useState<View>({ kind: "home" });
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState(false);
  const [saveTemplate, setSaveTemplate] = useState(false);
  const [newList, setNewList] = useState(false);
  const [newLibrary, setNewLibrary] = useState(false);
  const [ask, setAsk] = useState<{ text: string; then: () => void } | null>(null);
  const load = useCallback(
    () =>
      api.site(siteId).then(
        (r) => (setSite(r), setError(null)),
        (e) => setError(errorMessage(e)),
      ),
    [api, siteId],
  );
  useEffect(() => void load(), [load]);

  if (!site)
    return (
      <div style={{ display: "contents" }} data-frame="">
        {error ? (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        ) : (
          <Spinner style={{ marginTop: 40 }} />
        )}
      </div>
    );

  const owner = site.role === "owner";
  const writable = canWrite(site.role);
  const ctx = { api, account, site, onOpenPage: (id: number) => setView({ kind: "page", id }), onOpenList: (id: number) => setView({ kind: "list", id }), onOpenDoc: (entry: DriveEntry) => setView((back) => ({ kind: "doc", entry, back })) };
  const tab =
    view.kind === "page"
      ? site.pages.find((p) => p.id === view.id)?.news
        ? "news"
        : "pages"
      : view.kind === "newPage"
        ? view.news
          ? "news"
          : "pages"
        : view.kind === "doc"
          ? view.back.kind === "library"
            ? `library:${view.back.id}`
            : view.back.kind
          : view.kind === "list" || view.kind === "library"
            ? `${view.kind}:${view.id}`
            : view.kind;
  const home = site.pages.filter((p) => !p.news).sort((a, b) => a.created - b.created)[0];

  return (
    <div style={{ display: "contents" }} data-frame={siteId}>
      <header className={s.siteHead}>
        <div className={s.siteTitleRow}>
          <SiteLogo name={site.site.name} />
          <div className={s.grow}>
            <Text size={600} weight="semibold" block className={s.ellipsis}>
              {site.site.name}
            </Text>
            {site.site.description && (
              <Text size={200} className={s.muted} block>
                {site.site.description}
              </Text>
            )}
          </div>
          {writable && (
            <Menu>
              <MenuTrigger>
                <Button appearance="primary" icon={<Add20Regular />}>
                  {tl("Neu")}
                </Button>
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  <MenuItem icon={<DocumentAdd20Regular />} onClick={() => setView({ kind: "newPage", news: false })}>
                    {tl("Seite")}
                  </MenuItem>
                  <MenuItem icon={<News20Regular />} onClick={() => setView({ kind: "newPage", news: true })}>
                    {tl("Neuigkeit")}
                  </MenuItem>
                  <MenuItem icon={<CalendarAdd20Regular />} onClick={() => setView({ kind: "calendar" })}>
                    {tl("Termin")}
                  </MenuItem>
                  {owner && (
                    <>
                      <MenuDivider />
                      <MenuItem icon={<TableAdd20Regular />} onClick={() => setNewList(true)}>
                        {tl("Liste")}
                      </MenuItem>
                      <MenuItem icon={<Library20Regular />} onClick={() => setNewLibrary(true)}>
                        {tl("Dokumentbibliothek")}
                      </MenuItem>
                    </>
                  )}
                </MenuList>
              </MenuPopover>
            </Menu>
          )}
          <Menu>
            <MenuTrigger>
              <Button icon={<MoreHorizontal20Regular />} aria-label={tl("Weitere Aktionen")} />
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem icon={<Globe20Regular />} onClick={() => void openExternal(`${account.server}/sites/site/${site.site.id}`)}>
                  {tl("Im Browser öffnen")}
                </MenuItem>
                {owner && (
                  <MenuItem icon={<Edit20Regular />} onClick={() => setEdit(true)}>
                    {tl("Website bearbeiten")}
                  </MenuItem>
                )}
                {owner && (
                  <MenuItem icon={<Save20Regular />} onClick={() => setSaveTemplate(true)}>
                    {tl("Als Vorlage speichern …")}
                  </MenuItem>
                )}
                {owner && (
                  <MenuItem icon={<Delete20Regular />} onClick={() => setAsk({ text: tl("Die Website „{0}“ mit allen Seiten und Listen löschen? Die Bibliotheken bleiben erhalten.", site.site.name), then: () => void api.deleteSite(site.site.id).then(onDeleted, (e) => setError(errorMessage(e))) })}>
                    {tl("Website löschen")}
                  </MenuItem>
                )}
              </MenuList>
            </MenuPopover>
          </Menu>
        </div>
        <TabList
          className={s.nav}
          selectedValue={tab}
          onTabSelect={(_, d) => {
            const v = String(d.value);
            const [k, id] = v.split(":");
            setView(id ? ({ kind: k, id: Number(id) } as View) : ({ kind: k } as View));
          }}
        >
          <Tab value="home">{tl("Startseite")}</Tab>
          <Tab value="news">{tl("Neuigkeiten")}</Tab>
          <Tab value="pages">{tl("Seiten")}</Tab>
          {site.libraries.map((l) => (
            <Tab key={`d${l.id}`} value={`library:${l.id}`}>
              {l.name}
            </Tab>
          ))}
          {site.lists.map((l) => (
            <Tab key={`l${l.id}`} value={`list:${l.id}`}>
              {l.name}
            </Tab>
          ))}
          <Tab value="channels">{tl("Unterhaltungen")}</Tab>
          <Tab value="calendar">{tl("Kalender")}</Tab>
          <Tab value="members">{tl("Mitglieder")}</Tab>
        </TabList>
      </header>
      <div className={s.scroll} data-frame={view.kind === "doc" ? `doc${view.entry.id}` : "id" in view ? `${view.kind}${view.id}` : view.kind}>
        {error && (
          <MessageBar intent="error" style={{ marginBottom: 12 }}>
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}
        {view.kind === "home" && (home ? <HomePage ctx={ctx} pageId={home.id} /> : <Overview ctx={ctx} />)}
        {(view.kind === "pages" || view.kind === "news") && <PageListView ctx={ctx} news={view.kind === "news"} writable={writable} onNew={() => setView({ kind: "newPage", news: view.kind === "news" })} />}
        {view.kind === "page" && <PageView ctx={ctx} pageId={view.id} onSaved={() => void load()} onDeleted={() => (setView({ kind: "pages" }), void load())} />}
        {view.kind === "newPage" && (
          <PageEditor
            ctx={ctx}
            page={{ id: 0, siteId: site.site.id, title: "", news: view.news, body: "", created: 0, createdBy: "", updated: 0, updatedBy: "" } satisfies Page}
            onClose={(saved, id) => {
              void load();
              setView(saved && id ? { kind: "page", id } : { kind: view.news ? "news" : "pages" });
            }}
          />
        )}
        {view.kind === "list" && <ListPage key={view.id} api={api} listId={view.id} onChanged={() => void load()} onDeleted={() => (setView({ kind: "home" }), void load())} />}
        {view.kind === "library" &&
          (() => {
            const lib = site.libraries.find((l) => l.id === view.id);
            return lib ? <LibraryPage api={api} account={account} drive={lib.id} name={lib.name} role={lib.role} onOpenDoc={ctx.onOpenDoc} syncName={`${site.site.name} - ${lib.name}`} /> : null;
          })()}
        {view.kind === "doc" && <DocEditor key={view.entry.id} api={api} account={account} entry={view.entry} onClose={() => setView(view.back)} />}
        {view.kind === "channels" && <ChannelsView api={api} site={site} />}
        {view.kind === "calendar" && <CalendarView api={api} site={site} server={account.server} writable={writable} onChanged={() => void load()} />}
        {view.kind === "members" && <MembersView api={api} site={site} onChanged={(members) => setSite({ ...site, members })} />}
      </div>
      {saveTemplate && <SaveSiteTemplateDialog api={api} site={site.site} onClose={() => setSaveTemplate(false)} />}
      {edit && <SiteDialog api={api} site={site.site} onClose={(id) => (setEdit(false), id && (void load(), onSitesChanged()))} />}
      {newList && <ListEditor api={api} site={site.site.id} list={null} onClose={(changed, id) => (setNewList(false), changed && (void load(), id && setView({ kind: "list", id })))} />}
      {newLibrary && <LibraryDialog api={api} site={site.site.id} onClose={(id) => (setNewLibrary(false), id && (void load(), setView({ kind: "library", id })))} />}
      <Confirm text={ask?.text ?? null} onAnswer={(yes) => (yes && ask?.then(), setAsk(null))} />
    </div>
  );
}

type Ctx = Parameters<typeof PageBody>[0]["ctx"];

function HomePage({ ctx, pageId }: { ctx: Ctx; pageId: number }) {
  return <PageView ctx={ctx} pageId={pageId} onSaved={() => {}} onDeleted={() => {}} />;
}

/** A site without pages: news, dates, lists and libraries at a glance. */
function Overview({ ctx }: { ctx: Ctx }) {
  const s = useSiteStyles();
  const news = ctx.site.pages.filter((p) => p.news).slice(0, 5);
  return (
    <div className={s.narrow}>
      <div className={s.sectionGrid} style={{ gridTemplateColumns: "2fr 1fr" }}>
        <section className={s.card}>
          <Text className={s.cardTitle}>{tl("Neuigkeiten")}</Text>
          {news.length === 0 && <Text className={s.muted}>{tl("Noch keine Neuigkeiten.")}</Text>}
          {news.map((p) => (
            <div key={p.id} className={s.rowLink} onClick={() => ctx.onOpenPage(p.id)}>
              <Text weight="semibold" block>
                {p.title}
              </Text>
              <Text size={200} className={s.muted} block>
                {fmtDate(p.created)} · {p.createdBy}
              </Text>
              <Text size={200}>{p.excerpt}</Text>
            </div>
          ))}
        </section>
        <section className={s.card}>
          <Text className={s.cardTitle}>{tl("Termine")}</Text>
          <EventList events={ctx.site.upcoming} />
        </section>
      </div>
    </div>
  );
}

function PageListView({ ctx, news, writable, onNew }: { ctx: Ctx; news: boolean; writable: boolean; onNew: () => void }) {
  const s = useSiteStyles();
  const pages = ctx.site.pages.filter((p) => p.news === news).sort((a, b) => (news ? b.created - a.created : a.title.localeCompare(b.title)));
  return (
    <div className={s.narrow} data-list={news ? "news" : "pages"}>
      <div className={s.row}>
        <Text size={600} weight="semibold" className={s.grow}>
          {news ? tl("Neuigkeiten") : tl("Seiten")}
        </Text>
        {writable && (
          <Button appearance="primary" icon={<Add20Regular />} onClick={onNew}>
            {news ? tl("Neuigkeit") : tl("Neue Seite")}
          </Button>
        )}
      </div>
      {pages.length === 0 && <Text className={s.muted}>{news ? tl("Noch keine Neuigkeiten.") : tl("Noch keine Seiten.")}</Text>}
      {pages.map((p) => (
        <section key={p.id} data-row={p.id} className={`${s.card} ${s.rowLink} nx-lift`} onClick={() => ctx.onOpenPage(p.id)}>
          <Text weight="semibold" size={400}>
            {p.title}
          </Text>
          <Text size={200} className={s.muted}>
            {tl("Geändert von {0} am {1}", p.updatedBy, fmtDate(p.updated))}
          </Text>
          {p.excerpt && <Text>{p.excerpt}</Text>}
        </section>
      ))}
    </div>
  );
}

/** One of the files of "Recent", "Favorites" or "Shared with me". */
interface FileRef {
  kind: "folder" | "file" | "doc";
  id: number;
  name: string;
  drive: number;
  doc?: number;
  updated: number;
  size: number;
  where: string;
  /** Search: the words around the match in the file's text. */
  snippet?: string;
}

/**
 * The personal drive: my files, recent files,
 * favorites and what others shared with me.
 */
function MyFiles({ api, account }: { api: SitesApi; account: OnduraAccount }) {
  const s = useSiteStyles();
  const [drive, setDrive] = useState<{ id: number; name: string } | null>(null);
  const [doc, setDoc] = useState<DriveEntry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"files" | "recent" | "favorites" | "shared" | "search">("files");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setSearch(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);
  useEffect(() => {
    if (search.length >= 2) setTab("search");
    else setTab((t) => (t === "search" ? "files" : t));
  }, [search]);
  const [list, setList] = useState<FileRef[] | null>(null);
  const [folder, setFolder] = useState<FileRef | null>(null);
  useEffect(() => {
    void onduraApi<{ drives: { id: number; kind: string; name: string }[] }>(api.key, "GET", "/cloud/drives").then(
      (r) => {
        const d = r.drives.find((x) => x.kind === "personal");
        if (d) setDrive({ id: d.id, name: tl("Meine Dateien") });
        else setError(tl("Das Ondura-Konto hat keinen persönlichen Speicher."));
      },
      (e) => setError(errorMessage(e)),
    );
  }, [api.key]);
  useEffect(() => {
    setList(null);
    setFolder(null);
    if (tab === "files") return;
    type Raw = { kind: string; id?: number; item?: number; name: string; drive?: number; driveId?: number; doc?: number | null; updated: number; size?: number; driveName?: string; driveKind?: string; owner?: string; snippet?: string };
    const path = tab === "recent" ? "/cloud/recent" : tab === "favorites" ? "/cloud/favorites" : tab === "search" ? "/cloud/search" : "/cloud/shared-with-me";
    onduraApi<{ items: Raw[] }>(api.key, "GET", path, tab === "search" ? { q: search } : "").then(
      (r) =>
        setList(
          r.items.map((x) => ({
            kind: (x.kind === "folder" || x.kind === "doc" ? x.kind : "file") as FileRef["kind"],
            id: x.item ?? x.id ?? 0,
            name: x.name,
            drive: x.driveId ?? x.drive ?? 0,
            doc: x.doc ?? undefined,
            updated: x.updated,
            size: x.size ?? 0,
            where: x.owner ?? (x.driveKind === "personal" ? tl("Meine Dateien") : (x.driveName ?? "")),
            snippet: x.snippet,
          })),
        ),
      (e) => setError(errorMessage(e)),
    );
  }, [api.key, tab, search]);
  const open = (f: FileRef) => {
    const entry: DriveEntry = { id: f.id, drive: f.drive, parent: null, kind: f.kind, name: f.name, size: f.size, doc: f.doc, updated: f.updated };
    if (f.kind === "folder") setFolder(f);
    else if (f.kind === "doc") setDoc(entry);
    else void openEntry(api, entry).catch((e) => setError(errorMessage(e)));
  };
  if (doc)
    return (
      <div className={s.scroll} data-frame={`doc${doc.id}`}>
        <DocEditor key={doc.id} api={api} account={account} entry={doc} onClose={() => setDoc(null)} />
      </div>
    );
  return (
    <div className={s.scroll} data-frame="files">
      <div className={s.narrow} data-frame={tab === "files" ? (drive ? tab : "") : folder ? `folder${folder.id}` : list ? tab : ""}>
        <div className={s.row}>
          <TabList selectedValue={tab} onTabSelect={(_, d) => (setTab(d.value as typeof tab), setQuery(""))} className={s.grow}>
            <Tab value="files">{tl("Meine Dateien")}</Tab>
            <Tab value="recent">{tl("Zuletzt verwendet")}</Tab>
            <Tab value="favorites">{tl("Favoriten")}</Tab>
            <Tab value="shared">{tl("Für mich freigegeben")}</Tab>
            {tab === "search" && <Tab value="search">{tl("Suchergebnisse")}</Tab>}
          </TabList>
          <Input value={query} onChange={(_, d) => setQuery(d.value)} placeholder={tl("In allen Dateien suchen")} style={{ width: 260 }} />
        </div>
        {error && (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}
        {tab === "files" && drive && (
          <div style={{ width: "100%" }} data-part>
            <LibraryPage api={api} account={account} drive={drive.id} name={drive.name} role="owner" onOpenDoc={setDoc} />
          </div>
        )}
        {tab !== "files" && folder && (
          <>
            <div data-part>
              <Button appearance="subtle" icon={<ArrowLeft20Regular />} onClick={() => setFolder(null)}>
                {tl("Zurück")}
              </Button>
            </div>
            <div style={{ width: "100%" }} data-part>
              <LibraryPage api={api} account={account} drive={folder.drive} name={folder.name} role="editor" folder={folder.id} onOpenDoc={setDoc} />
            </div>
          </>
        )}
        {tab !== "files" && !folder && !list && !error && <Spinner size="small" />}
        {tab !== "files" && !folder && list?.length === 0 && (
          <Text className={s.muted} data-part="">{tab === "search" ? tl("Nichts gefunden.") : tab === "recent" ? tl("Noch keine Dateien.") : tab === "favorites" ? tl("Noch keine Favoriten. Markieren Sie Dateien über ihr Menü „⋯“ als Favorit.") : tl("Noch hat niemand etwas mit Ihnen geteilt.")}</Text>
        )}
        {tab !== "files" && !folder && !!list?.length && (
          <section className={s.card} style={{ padding: 0, overflowX: "auto" }} data-part>
            <table className={s.table} data-list={tab}>
              <thead>
                <tr>
                  <th style={{ cursor: "default" }}>{tl("Name")}</th>
                  <th style={{ cursor: "default" }}>{tab === "shared" ? tl("Geteilt von") : tl("Ort")}</th>
                  <th style={{ cursor: "default" }}>{tl("Geändert")}</th>
                  {tab === "shared" && isTauri && <th style={{ cursor: "default", width: 40 }} />}
                </tr>
              </thead>
              <tbody>
                {list.map((f) => (
                  <tr key={`${f.kind}-${f.id}`} data-row={`${f.kind}-${f.id}`} className={s.rowLink} onClick={() => open(f)}>
                    <td>
                      <span className={s.row} style={{ flexWrap: "nowrap" }}>
                        <FileIcon name={f.name} folder={f.kind === "folder"} doc={f.kind === "doc"} />
                        <span className={s.railText}>
                          <span className={s.ellipsis}>{f.name}</span>
                          {f.snippet && (
                            <span className={`${s.ellipsis} ${s.muted} ${s.small}`} title={f.snippet}>
                              … {f.snippet} …
                            </span>
                          )}
                        </span>
                      </span>
                    </td>
                    <td className={s.muted}>{f.where}</td>
                    <td className={s.muted} style={{ whiteSpace: "nowrap" }}>
                      {f.updated ? fmtDate(f.updated) : ""}
                    </td>
                    {tab === "shared" && isTauri && (
                      <td>
                        {f.kind === "folder" && (
                          <Tooltip content={tl("Zu „Meine Dateien“ hinzufügen: der Ordner erscheint im Ondura-Ordner und wird mit Ondura Drive synchronisiert")} relationship="label">
                            <Button
                              size="small"
                              appearance="subtle"
                              icon={<FolderAdd20Regular />}
                              onClick={(e) => {
                                e.stopPropagation();
                                void invoke("drive_add_shortcut", { key: api.key, drive: f.drive, folder: f.id, name: f.name }).catch((err) => setError(errorMessage(err)));
                              }}
                            />
                          </Tooltip>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
      </div>
    </div>
  );
}

// -------------------------------------------------------------- calendar --

const day = 86_400;

function CalendarView({ api, site, server, writable, onChanged }: { api: SitesApi; site: SiteDetails; server: string; writable: boolean; onChanged: () => void }) {
  const s = useSiteStyles();
  const [from, setFrom] = useState(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
  });
  const [events, setEvents] = useState<SiteEvent[] | null>(null);
  /** The first day of the events on the page. */
  const [shown, setShown] = useState(from);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<SiteEvent | "new" | null>(null);
  const [copied, setCopied] = useState(false);
  // A link for Outlook, phones and other calendar apps (read-only, per person).
  const subscribe = async () => {
    try {
      const path = await api.feed(site.site.id);
      await writeClipboardText(server.replace(/\/+$/, "") + path);
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const load = useCallback(
    () =>
      api.events(site.site.id, from, from + 60 * day).then(
        (r) => (setEvents(r.events.sort((a, b) => a.start - b.start)), setShown(from)),
        (e) => setError(errorMessage(e)),
      ),
    [api, site.site.id, from],
  );
  useEffect(() => void load(), [load]);
  const byDay = new Map<string, SiteEvent[]>();
  for (const e of events ?? []) {
    const k = new Date(e.start * 1000).toDateString();
    byDay.set(k, [...(byDay.get(k) ?? []), e]);
  }
  return (
    <div className={s.narrow} style={{ maxWidth: 800 }}>
      <div className={s.row}>
        <Text size={600} weight="semibold" className={s.grow}>
          {tl("Kalender")}
        </Text>
        <Button onClick={() => setFrom((f) => f - 60 * day)}>{tl("Früher")}</Button>
        <Button onClick={() => setFrom((f) => f + 60 * day)}>{tl("Später")}</Button>
        <Tooltip content={tl("Kopiert einen Link, mit dem Kalender-Apps (Outlook, Telefon) diesen Kalender abonnieren.")} relationship="description">
          <Button icon={<CalendarLtr20Regular />} onClick={() => void subscribe()}>
            {copied ? tl("Link kopiert") : tl("Abonnieren")}
          </Button>
        </Tooltip>
        {writable && (
          <Button appearance="primary" icon={<CalendarAdd20Regular />} onClick={() => setOpen("new")}>
            {tl("Neuer Termin")}
          </Button>
        )}
      </div>
      <Text className={s.muted}>
        {fmtDate(from)} – {fmtDate(from + 60 * day - 1)}
      </Text>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {!events && <Spinner />}
      <div style={{ display: "contents" }} data-frame={events ? `days|${shown}` : ""} data-way="x" data-step={20}>
        {events?.length === 0 && <Text className={s.muted}>{tl("Keine Termine in diesem Zeitraum.")}</Text>}
        {[...byDay.entries()].map(([k, list]) => (
          <section key={k} className={s.card}>
            <Text weight="semibold">{new Date(list[0].start * 1000).toLocaleDateString(LOCALE, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</Text>
            {list.map((e) => (
              <div key={`${e.id}-${e.start}`} className={`${s.row} ${s.rowLink}`} style={{ flexWrap: "nowrap", padding: "4px 0" }} onClick={() => setOpen(e)}>
                <Text className={s.muted} style={{ width: 110, flexShrink: 0 }}>
                  {e.allDay ? tl("Ganztägig") : `${fmtTime(e.start)}–${fmtTime(e.end)}`}
                </Text>
                <div className={s.railText}>
                  <Text weight="semibold">
                    {e.title}
                    {e.recurrence || e.seriesStart ? " ↻" : ""}
                  </Text>
                  {e.location && (
                    <Text size={200} className={s.muted}>
                      {e.location}
                    </Text>
                  )}
                </div>
              </div>
            ))}
          </section>
        ))}
      </div>
      {open && (
        <EventDialog
          api={api}
          site={site.site.id}
          event={open === "new" ? null : open}
          writable={writable}
          onClose={(changed) => {
            setOpen(null);
            if (changed) {
              void load();
              onChanged();
            }
          }}
        />
      )}
    </div>
  );
}

const toLocal = (t: number) => {
  const d = new Date(t * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` };
};
const fromLocal = (date: string, time: string) => Math.floor(new Date(`${date}T${time || "00:00"}`).getTime() / 1000);

function EventDialog({ api, site, event, writable, onClose }: { api: SitesApi; site: number; event: SiteEvent | null; writable: boolean; onClose: (changed: boolean) => void }) {
  const s = useSiteStyles();
  const series = !!(event?.recurrence || event?.seriesStart);
  // A series opened at one of its occurrences: that one or the whole series.
  const occurrence = series ? event?.occurrenceStart : undefined;
  const [scope, setScope] = useState<"one" | "series">(occurrence ? "one" : "series");
  const timesFor = (sc: "one" | "series") =>
    !event ? { s: Math.ceil(Date.now() / 1000 / 3600) * 3600, e: Math.ceil(Date.now() / 1000 / 3600) * 3600 + 3600 } : sc === "one" ? { s: event.start, e: event.end } : { s: event.seriesStart ?? event.start, e: event.seriesEnd ?? event.end };
  const start0 = timesFor(scope).s;
  const end0 = timesFor(scope).e;
  const [title, setTitle] = useState(event?.title ?? "");
  const [location, setLocation] = useState(event?.location ?? "");
  const [notes, setNotes] = useState(event?.notes ?? "");
  const [allDay, setAllDay] = useState(event?.allDay ?? false);
  const [date, setDate] = useState(toLocal(start0).date);
  const [startTime, setStartTime] = useState(toLocal(start0).time);
  const [endDate, setEndDate] = useState(toLocal(end0).date);
  const [endTime, setEndTime] = useState(toLocal(end0).time);
  const [attendees, setAttendees] = useState((event?.attendees ?? []).map((a) => a.email).join(", "));
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState(false);
  const save = async () => {
    try {
      const base = event ? await api.event(event.id) : null;
      const start = allDay ? fromLocal(date, "00:00") : fromLocal(date, startTime);
      const end = allDay ? fromLocal(endDate, "00:00") + day : fromLocal(endDate, endTime);
      if (end <= start) {
        setError(tl("Das Ende liegt vor dem Beginn."));
        return;
      }
      if (event && occurrence && scope === "one") {
        await api.saveOccurrence(event.id, occurrence, { title: title.trim(), location, notes, start, end });
        onClose(true);
        return;
      }
      const emails = attendees.split(/[,;\s]+/).filter(Boolean);
      const prev = base?.attendees ?? [];
      await api.saveEvent(site, { ...(base ?? {}), id: event?.id ?? 0, title: title.trim(), location, notes, allDay, start, end, attendees: emails.map((e) => prev.find((a) => a.email.toLowerCase() === e.toLowerCase()) ?? { email: e }) } as SiteEvent);
      onClose(true);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const ro = !writable;
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose(false)}>
      <DialogSurface style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>{event ? (writable ? tl("Termin bearbeiten") : event.title) : tl("Neuer Termin")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {series && writable && occurrence ? (
              <RadioGroup
                layout="horizontal"
                value={scope}
                onChange={(_, d) => {
                  const sc = d.value as "one" | "series";
                  const t = timesFor(sc);
                  setScope(sc);
                  setDate(toLocal(t.s).date);
                  setStartTime(toLocal(t.s).time);
                  setEndDate(toLocal(t.e).date);
                  setEndTime(toLocal(t.e).time);
                }}
              >
                <Radio value="one" label={tl("Nur dieser Termin")} />
                <Radio value="series" label={tl("Ganze Serie")} />
              </RadioGroup>
            ) : (
              series && (
                <Text size={200} className={s.muted}>
                  {tl("Ein Serientermin: Änderungen gelten für die ganze Serie.")}
                </Text>
              )
            )}
            <Field label={tl("Titel")} required>
              <Input value={title} readOnly={ro} onChange={(_, d) => setTitle(d.value)} autoFocus={!event} />
            </Field>
            <Checkbox checked={allDay} disabled={ro} label={tl("Ganztägig")} onChange={(_, d) => setAllDay(!!d.checked)} />
            <div className={s.row}>
              <Field label={tl("Beginn")}>
                <Input type="date" value={date} readOnly={ro} onChange={(_, d) => (setDate(d.value), d.value > endDate && setEndDate(d.value))} />
              </Field>
              {!allDay && (
                <Field label=" ">
                  <Input type="time" value={startTime} readOnly={ro} onChange={(_, d) => setStartTime(d.value)} />
                </Field>
              )}
              <Field label={tl("Ende")}>
                <Input type="date" value={endDate} readOnly={ro} onChange={(_, d) => setEndDate(d.value)} />
              </Field>
              {!allDay && (
                <Field label=" ">
                  <Input type="time" value={endTime} readOnly={ro} onChange={(_, d) => setEndTime(d.value)} />
                </Field>
              )}
            </div>
            <Field label={tl("Ort")}>
              <Input value={location} readOnly={ro} onChange={(_, d) => setLocation(d.value)} />
            </Field>
            <Field label={tl("Teilnehmer")} hint={tl("E-Mail-Adressen; sie erhalten eine Einladung.")}>
              <Input value={attendees} readOnly={ro} onChange={(_, d) => setAttendees(d.value)} />
            </Field>
            <Field label={tl("Beschreibung")}>
              <Textarea value={notes} readOnly={ro} onChange={(_, d) => setNotes(d.value)} resize="vertical" />
            </Field>
          </DialogContent>
          <DialogActions>
            {event && writable && (
              <Button style={{ marginRight: "auto" }} icon={<Delete20Regular />} onClick={() => setAsk(true)}>
                {series && scope === "series" ? tl("Serie löschen") : tl("Löschen")}
              </Button>
            )}
            {writable && (
              <Button appearance="primary" disabled={!title.trim()} onClick={() => void save()}>
                {tl("Speichern")}
              </Button>
            )}
            <Button onClick={() => onClose(false)}>{writable ? tl("Abbrechen") : tl("Schließen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
      <Confirm
        text={ask && event ? tl("„{0}“ löschen?", event.title) : null}
        onAnswer={(yes) => (
          setAsk(false),
          yes &&
            event &&
            void (occurrence && scope === "one" ? api.saveOccurrence(event.id, occurrence, { delete: true }) : api.deleteEvent(event.id)).then(
              () => onClose(true),
              (e) => setError(errorMessage(e)),
            )
        )}
      />
    </Dialog>
  );
}

// --------------------------------------------------------------- members --

const ROLE_LABEL: Record<Role, () => string> = { owner: () => tl("Besitzer"), editor: () => tl("Bearbeiter"), viewer: () => tl("Leser") };

export function MembersView({ api, site, onChanged }: { api: SitesApi; site: SiteDetails; onChanged: (m: Member[]) => void }) {
  const s = useSiteStyles();
  const owner = site.role === "owner";
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("editor");
  const [error, setError] = useState<string | null>(null);
  const run = (p: Promise<Member[]>) =>
    p.then(
      (m) => (onChanged(m), setError(null)),
      (e) => setError(errorMessage(e)),
    );
  return (
    <div className={s.narrow} style={{ maxWidth: 720 }}>
      <Text size={600} weight="semibold">
        {tl("Mitglieder")}
      </Text>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {owner && (
        <section className={s.card}>
          <div className={s.row}>
            <RecipientInput single appearance="outline" value={email} placeholder={tl("Name oder E-Mail-Adresse")} onChange={setEmail} style={{ flex: 1, minWidth: 220 }} />
            <Dropdown value={ROLE_LABEL[role]()} selectedOptions={[role]} onOptionSelect={(_, d) => setRole(d.optionValue as Role)} style={{ minWidth: 140 }}>
              {(["owner", "editor", "viewer"] as Role[]).map((r) => (
                <Option key={r} value={r}>
                  {ROLE_LABEL[r]()}
                </Option>
              ))}
            </Dropdown>
            <Button appearance="primary" icon={<PersonAdd20Regular />} disabled={!email.includes("@")} onClick={() => void run(api.setMember(site.site.id, email.trim(), role)).then(() => setEmail(""))}>
              {tl("Hinzufügen")}
            </Button>
          </div>
        </section>
      )}
      <section className={s.card} data-list="members">
        {site.members.map((m) => (
          <div key={m.userId} data-row={m.userId} className={s.row} style={{ flexWrap: "nowrap" }}>
            <div className={s.grow}>
              <Person name={m.name} email={m.email} size={32} />
            </div>
            {owner ? (
              <Dropdown value={ROLE_LABEL[m.role]()} selectedOptions={[m.role]} onOptionSelect={(_, d) => void run(api.setMember(site.site.id, m.email, d.optionValue as Role))} style={{ minWidth: 130 }}>
                {(["owner", "editor", "viewer"] as Role[]).map((r) => (
                  <Option key={r} value={r}>
                    {ROLE_LABEL[r]()}
                  </Option>
                ))}
              </Dropdown>
            ) : (
              <Text className={s.muted}>{ROLE_LABEL[m.role]()}</Text>
            )}
            {owner && <Button appearance="subtle" icon={<Dismiss16Regular />} aria-label={tl("Entfernen")} onClick={() => void run(api.removeMember(site.site.id, m.userId))} />}
          </div>
        ))}
      </section>
    </div>
  );
}

// --------------------------------------------------------------- dialogs --

/** "Save as template": the site's structure for new sites (owners). */
function SaveSiteTemplateDialog({ api, site, onClose }: { api: SitesApi; site: SiteDetails["site"]; onClose: () => void }) {
  const [name, setName] = useState(site.name);
  const [description, setDescription] = useState(site.description);
  const [pages, setPages] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.saveSiteTemplate(site.id, name.trim(), description.trim(), pages);
      setDone(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <DialogBody>
          <DialogTitle>{tl("Als Vorlage speichern")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {done ? (
              <MessageBar intent="success">
                <MessageBarBody>{tl("Die Vorlage „{0}“ steht jetzt allen beim Erstellen einer Website zur Auswahl.", name.trim())}</MessageBarBody>
              </MessageBar>
            ) : (
              <>
                <Text>{tl("Bibliotheken mit ihren Ordnern, Listen mit Spalten und geteilten Ansichten, Notizbücher und Seiten werden übernommen – Dateien, Einträge, Neuigkeiten und Mitglieder nicht.")}</Text>
                <Field label={tl("Name der Vorlage")} required>
                  <Input value={name} autoFocus onChange={(_, d) => setName(d.value)} />
                </Field>
                <Field label={tl("Beschreibung")}>
                  <Input value={description} onChange={(_, d) => setDescription(d.value)} />
                </Field>
                <Checkbox checked={pages} onChange={(_, d) => setPages(!!d.checked)} label={tl("Text der Notizbuchseiten übernehmen")} />
              </>
            )}
          </DialogContent>
          <DialogActions>
            {!done && (
              <Button appearance="primary" disabled={!name.trim() || busy} onClick={() => void save()}>
                {tl("Speichern")}
              </Button>
            )}
            <Button onClick={onClose}>{done ? tl("Schließen") : tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

const TEMPLATES: [string, () => string, () => string][] = [
  ["team", () => tl("Team"), () => tl("Dokumente, Aufgabenliste, Teamnotizen und eine Startseite")],
  ["project", () => tl("Projekt"), () => tl("Projektdokumente, Meilensteine, Risiken, Notizen und eine Übersicht")],
  ["event", () => tl("Veranstaltung"), () => tl("Material, Anmeldungen, Aufgaben und eine Seite mit Bildern und Terminen")],
  ["blank", () => tl("Leere Website"), () => tl("Bibliotheken, Listen und Seiten selbst hinzufügen")],
];

function SiteDialog({ api, site, onClose }: { api: SitesApi; site: SiteDetails["site"] | null; onClose: (id?: number) => void }) {
  const [name, setName] = useState(site?.name ?? "");
  const [description, setDescription] = useState(site?.description ?? "");
  const [template, setTemplate] = useState("team");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<SavedSiteTemplate[]>([]);
  useEffect(() => {
    if (!site) void api.siteTemplates().then(setSaved, () => {});
  }, [api, site]);
  const removeTemplate = async (t: SavedSiteTemplate) => {
    if (!(await askUser(tl("Vorlage „{0}“ löschen?", t.name)))) return;
    try {
      await api.deleteSiteTemplate(t.id);
      setSaved((l) => l.filter((x) => x.id !== t.id));
      if (template === `saved:${t.id}`) setTemplate("team");
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const save = async () => {
    setBusy(true);
    try {
      const id = site ? await api.saveSite({ id: site.id, name: name.trim(), description }) : template === "blank" ? await api.saveSite({ name: name.trim(), description }) : await api.fromTemplate(template, name.trim(), description, LANG === "de" ? "de" : "en");
      onClose(id);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 520 }}>
        <DialogBody>
          <DialogTitle>{site ? tl("Website bearbeiten") : tl("Website erstellen")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <Field label={tl("Name")} required>
              <Input value={name} autoFocus onChange={(_, d) => setName(d.value)} />
            </Field>
            <Field label={tl("Beschreibung")}>
              <Input value={description} onChange={(_, d) => setDescription(d.value)} />
            </Field>
            {!site && (
              <Field label={tl("Vorlage")}>
                <RadioGroup value={template} onChange={(_, d) => setTemplate(d.value)}>
                  {TEMPLATES.map(([id, label, hint]) => (
                    <Radio
                      key={id}
                      value={id}
                      label={
                        <span>
                          <b>{label()}</b> – {hint()}
                        </span>
                      }
                    />
                  ))}
                  {saved.map((t) => (
                    <Radio
                      key={`saved:${t.id}`}
                      value={`saved:${t.id}`}
                      label={
                        <span>
                          <b>{t.name}</b> – {t.description || tl("{0} Bibliotheken, {1} Listen, {2} Seiten", t.counts[0], t.counts[1], t.counts[3])}
                          <span style={{ color: tokens.colorNeutralForeground3 }}> · {tl("von {0}", t.createdByName)}</span>
                          {t.canDelete && <Button size="small" appearance="transparent" icon={<Dismiss16Regular />} aria-label={tl("Vorlage löschen")} title={tl("Vorlage löschen")} onClick={(e) => (e.preventDefault(), void removeTemplate(t))} />}
                        </span>
                      }
                    />
                  ))}
                </RadioGroup>
              </Field>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={!name.trim() || busy} onClick={() => void save()}>
              {site ? tl("Speichern") : tl("Erstellen")}
            </Button>
            <Button onClick={() => onClose()}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function LibraryDialog({ api, site, onClose }: { api: SitesApi; site: number; onClose: (id?: number) => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 420 }}>
        <DialogBody>
          <DialogTitle>{tl("Neue Dokumentbibliothek")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <Field label={tl("Name")} required>
              <Input value={name} autoFocus onChange={(_, d) => setName(d.value)} />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button
              appearance="primary"
              disabled={!name.trim()}
              onClick={() =>
                void api.addLibrary(site, name.trim()).then(
                  (id) => onClose(id),
                  (e) => setError(errorMessage(e)),
                )
              }
            >
              {tl("Erstellen")}
            </Button>
            <Button onClick={() => onClose()}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

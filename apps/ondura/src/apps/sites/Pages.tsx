// Pages and news of a site: shown with their web parts (text, list, news,
// events, files, pictures, links, people, notebook, document), and the page
// editor (title, news flag, sections of one to three columns with parts).

import { useEffect, useState, type ReactNode } from "react";
import { Button, Checkbox, Dropdown, Field, Input, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, MessageBar, MessageBarBody, Option, Spinner, Switch, Text, Textarea } from "@fluentui/react-components";
import { Add20Regular, ArrowDown16Regular, ArrowUp16Regular, Delete16Regular, Delete20Regular, Edit20Regular, Link20Regular, Notebook20Regular, Save20Regular } from "@fluentui/react-icons";
import { api as host, errorMessage } from "../../lib/api";
import { LOCALE, tl } from "../../lib/i18n";
import { onduraApi, onduraImageUrl, type OnduraAccount } from "../../lib/ondura";
import { applyView, emptyPart, type DriveEntry, type ListItem, type Page, type PageSection, type SiteDetails, type SiteList, type SitesApi, type WebPart } from "./api";
import { openEntry } from "./Library";
import { showValue } from "./Lists";
import { Confirm, fmtDate, fmtDateTime, fmtTime, Markdown, openExternal, Person, useSiteStyles } from "./ui";
import { RecipientInput } from "../mail/RecipientInput";
import { addressesIn } from "../../lib/onduraPeople";
import { FileIcon } from "../../shell/fileIcon";
import { useRowIds } from "../../shell/motion";
import { table } from "../../lib/table";

const GRID: Record<PageSection["kind"], string> = table({ one: "1fr", two: "1fr 1fr", three: "1fr 1fr 1fr", left: "2fr 1fr", right: "1fr 2fr" });
const COLUMNS: Record<PageSection["kind"], number> = { one: 1, two: 2, three: 3, left: 2, right: 2 };

const PART_KINDS: [WebPart["kind"], () => string][] = [
  ["text", () => tl("Text")],
  ["news", () => tl("Neuigkeiten")],
  ["events", () => tl("Termine")],
  ["list", () => tl("Liste")],
  ["files", () => tl("Dateien")],
  ["gallery", () => tl("Bildergalerie")],
  ["links", () => tl("Links")],
  ["people", () => tl("Personen")],
  ["notebook", () => tl("Notizbuch")],
  ["document", () => tl("Dokument oder Datei")],
];
const partName = (k: string) => PART_KINDS.find(([x]) => x === k)?.[1]() ?? k;

interface Ctx {
  api: SitesApi;
  account: OnduraAccount;
  site: SiteDetails;
  onOpenPage: (id: number) => void;
  onOpenList: (id: number) => void;
  onOpenDoc: (e: DriveEntry) => void;
}

/** A page, read; editors get "Edit". */
export function PageView({ ctx, pageId, onDeleted, onSaved }: { ctx: Ctx; pageId: number; onDeleted: () => void; onSaved: () => void }) {
  const s = useSiteStyles();
  const [page, setPage] = useState<Page | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState(false);
  const load = () =>
    ctx.api.page(pageId).then(
      (r) => (setPage(r.page), setCanEdit(r.canEdit), setError(null)),
      (e) => setError(errorMessage(e)),
    );
  useEffect(() => {
    setPage(null);
    setEditing(false);
    void load();
  }, [pageId]);
  if (!page)
    return (
      <div data-frame="">
        {error ? (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        ) : (
          <Spinner />
        )}
      </div>
    );
  if (editing)
    return (
      <div data-frame="edit">
        <PageEditor
          ctx={ctx}
          page={page}
          onClose={(saved) => {
            setEditing(false);
            if (saved) void load().then(onSaved);
          }}
        />
      </div>
    );
  return (
    <div className={s.narrow} data-frame={page.id} data-step={30}>
      <div className={s.row}>
        <div className={s.grow}>
          <Text size={700} weight="semibold" block>
            {page.title}
          </Text>
          <Text size={200} className={s.muted}>
            {page.news ? `${tl("Neuigkeit")} · ` : ""}
            {tl("Von {0} am {1} · geändert von {2} am {3}", page.createdBy, fmtDate(page.created), page.updatedBy, fmtDate(page.updated))}
          </Text>
        </div>
        {canEdit && (
          <>
            <Button icon={<Edit20Regular />} onClick={() => setEditing(true)}>
              {tl("Bearbeiten")}
            </Button>
            <Button icon={<Delete20Regular />} aria-label={tl("Seite löschen")} onClick={() => setAsk(true)} />
          </>
        )}
      </div>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <PageBody ctx={ctx} page={page} />
      <Confirm text={ask ? tl("Die Seite „{0}“ löschen?", page.title) : null} onAnswer={(yes) => (setAsk(false), yes && void ctx.api.deletePage(page.id).then(onDeleted, (e) => setError(errorMessage(e))))} />
    </div>
  );
}

export function PageBody({ ctx, page }: { ctx: Ctx; page: Page }) {
  const s = useSiteStyles();
  if (!page.layout?.sections.length)
    return (
      <div className={s.card}>
        <Markdown text={page.body} account={ctx.account.key} server={ctx.account.server} />
      </div>
    );
  return (
    <>
      {page.layout.sections.map((sec, i) => (
        <div key={i} className={`${s.sectionGrid} ${sec.emphasis ? s.emphasis : ""}`} style={{ gridTemplateColumns: GRID[sec.kind] ?? "1fr" }}>
          {sec.columns.map((col, j) => (
            <div key={j} style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
              {col.map((p, k) => (
                <WebPartView key={k} ctx={ctx} part={p} />
              ))}
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

function Card({ title, children, action }: { title?: string; children: ReactNode; action?: ReactNode }) {
  const s = useSiteStyles();
  return (
    <section className={s.card}>
      {(title || action) && (
        <div className={s.cardTitle}>
          <span className={s.grow}>{title}</span>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

function WebPartView({ ctx, part }: { ctx: Ctx; part: WebPart }) {
  const s = useSiteStyles();
  const limit = part.limit > 0 ? part.limit : 5;
  switch (part.kind) {
    case "text":
      return (
        <Card title={part.title}>
          <Markdown text={part.text} account={ctx.account.key} server={ctx.account.server} />
        </Card>
      );
    case "news": {
      const news = ctx.site.pages.filter((p) => p.news).slice(0, limit);
      return (
        <Card title={part.title || tl("Neuigkeiten")}>
          {news.length === 0 && <Text className={s.muted}>{tl("Noch keine Neuigkeiten.")}</Text>}
          {news.map((p) => (
            <div key={p.id} className={s.rowLink} style={{ padding: "4px 0" }} onClick={() => ctx.onOpenPage(p.id)}>
              <Text weight="semibold" block>
                {p.title}
              </Text>
              <Text size={200} className={s.muted} block>
                {fmtDate(p.created)} · {p.createdBy}
              </Text>
              {p.excerpt && <Text size={200}>{p.excerpt}</Text>}
            </div>
          ))}
        </Card>
      );
    }
    case "events":
      return (
        <Card title={part.title || tl("Termine")}>
          <EventList events={ctx.site.upcoming.slice(0, limit)} />
        </Card>
      );
    case "list":
      return <ListPart ctx={ctx} part={part} limit={limit} />;
    case "files":
      return <FilesPart ctx={ctx} part={part} limit={limit} />;
    case "gallery":
      return <GalleryPart ctx={ctx} part={part} limit={part.limit > 0 ? part.limit : 12} />;
    case "links":
      return (
        <Card title={part.title || tl("Links")}>
          {part.links.map((l, i) => (
            <div key={i} className={s.row} style={{ flexWrap: "nowrap" }}>
              <Link20Regular />
              <a href={l.url} onClick={(e) => (e.preventDefault(), void openExternal(l.url.startsWith("/") ? `${ctx.account.server}${l.url}` : l.url))}>
                {l.title || l.url}
              </a>
            </div>
          ))}
        </Card>
      );
    case "people": {
      const people = part.people.length ? part.people.map((p) => ctx.site.members.find((m) => m.email === p) ?? { email: p, name: "", userId: 0, role: "viewer" as const }) : ctx.site.members;
      return (
        <Card title={part.title || tl("Personen")}>
          {people.slice(0, part.limit > 0 ? part.limit : 50).map((m) => (
            <Person key={m.email} name={m.name} email={m.email} />
          ))}
        </Card>
      );
    }
    case "notebook":
      return (
        <Card title={part.title || tl("Notizbuch")}>
          <div>
            <Button icon={<Notebook20Regular />} onClick={() => void host.openApp("notes")}>
              {tl("In Ondura Notizen öffnen")}
            </Button>
          </div>
        </Card>
      );
    case "document":
      return <DocumentPart ctx={ctx} part={part} />;
    default:
      return null;
  }
}

export function EventList({ events, onOpen }: { events: SiteDetails["upcoming"]; onOpen?: (e: SiteDetails["upcoming"][number]) => void }) {
  const s = useSiteStyles();
  if (!events.length) return <Text className={s.muted}>{tl("Keine anstehenden Termine.")}</Text>;
  return (
    <>
      {events.map((e) => (
        <div key={`${e.id}-${e.start}`} className={`${s.row} ${onOpen ? s.rowLink : ""}`} style={{ flexWrap: "nowrap", alignItems: "flex-start", padding: "4px 0" }} onClick={() => onOpen?.(e)}>
          <div style={{ width: 44, textAlign: "center", flexShrink: 0, borderRadius: 6, background: "var(--colorBrandBackground2)", padding: "2px 0" }}>
            <Text size={200} block>
              {new Date(e.start * 1000).toLocaleDateString(LOCALE, { month: "short" })}
            </Text>
            <Text weight="semibold" size={400} block>
              {new Date(e.start * 1000).getDate()}
            </Text>
          </div>
          <div className={s.railText}>
            <Text weight="semibold">{e.title}</Text>
            <Text size={200} className={s.muted}>
              {e.allDay ? tl("Ganztägig") : `${fmtTime(e.start)}–${fmtTime(e.end)}`}
              {e.location ? ` · ${e.location}` : ""}
            </Text>
          </div>
        </div>
      ))}
    </>
  );
}

function ListPart({ ctx, part, limit }: { ctx: Ctx; part: WebPart; limit: number }) {
  const s = useSiteStyles();
  const [data, setData] = useState<{ list: SiteList; items: ListItem[] } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    void ctx.api.list(part.list).then(
      (r) => {
        const view = part.view > 0 ? r.views.find((v) => v.id === part.view) : part.view === 0 ? r.views.find((v) => v.isDefault) : undefined;
        setData({ list: r.list, items: applyView(r.items, r.list.columns, view?.spec ?? null) });
      },
      () => setError(true),
    );
  }, [ctx.api, part.list, part.view]);
  const cols = data?.list.columns.filter((c) => c.kind !== "note").slice(0, 3) ?? [];
  return (
    <Card
      title={part.title || data?.list.name}
      action={
        data && (
          <Button size="small" appearance="transparent" onClick={() => ctx.onOpenList(part.list)}>
            {tl("Alle anzeigen")}
          </Button>
        )
      }
    >
      {error && <Text className={s.muted}>{tl("Die Liste ist nicht verfügbar.")}</Text>}
      {!data && !error && <Spinner size="tiny" />}
      {data && (
        <table className={s.table}>
          <tbody>
            {data.items.slice(0, limit).map((it) => (
              <tr key={it.id} className={s.rowLink} onClick={() => ctx.onOpenList(part.list)}>
                <td style={{ fontWeight: 600 }}>{it.title}</td>
                {cols.map((c) => (
                  <td key={c.id}>{showValue(c, it.values[c.id])}</td>
                ))}
              </tr>
            ))}
            {data.items.length === 0 && (
              <tr>
                <td className={s.muted}>{tl("Die Liste ist noch leer.")}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function FilesPart({ ctx, part, limit }: { ctx: Ctx; part: WebPart; limit: number }) {
  const s = useSiteStyles();
  const [items, setItems] = useState<DriveEntry[] | null>(null);
  useEffect(() => {
    void ctx.api.items(part.drive, part.folder || null).then(setItems, () => setItems([]));
  }, [ctx.api, part.drive, part.folder]);
  const lib = ctx.site.libraries.find((l) => l.id === part.drive);
  return (
    <Card title={part.title || lib?.name || tl("Dateien")}>
      {!items && <Spinner size="tiny" />}
      {items?.length === 0 && <Text className={s.muted}>{tl("Dieser Ordner ist leer.")}</Text>}
      {items?.slice(0, limit).map((e) => (
        <div key={e.id} className={`${s.row} ${s.rowLink}`} style={{ flexWrap: "nowrap", padding: "3px 0" }} onClick={() => (e.kind === "doc" ? ctx.onOpenDoc(e) : e.kind === "file" ? void openEntry(ctx.api, e) : undefined)}>
          <FileIcon name={e.name} folder={e.kind === "folder"} doc={e.kind === "doc"} />
          <span className={`${s.grow} ${s.ellipsis}`}>{e.name}</span>
          <Text size={200} className={s.muted}>
            {fmtDateTime(e.updated)}
          </Text>
        </div>
      ))}
    </Card>
  );
}

function Thumb({ ctx, e }: { ctx: Ctx; e: DriveEntry }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    void onduraImageUrl(ctx.account.key, `/cloud/thumb/${e.id}`).then(setUrl);
  }, [ctx.account.key, e.id]);
  return <div className="nx-lift" style={{ aspectRatio: "1", borderRadius: 8, background: url ? `center / cover no-repeat url(${url})` : "var(--colorNeutralBackground3)", cursor: "pointer" }} title={e.name} onClick={() => void openEntry(ctx.api, e)} />;
}

function GalleryPart({ ctx, part, limit }: { ctx: Ctx; part: WebPart; limit: number }) {
  const s = useSiteStyles();
  const [items, setItems] = useState<DriveEntry[] | null>(null);
  useEffect(() => {
    void ctx.api.items(part.drive, part.folder || null).then(
      (l) => setItems(l.filter((e) => e.kind === "file" && /^image\//.test(e.contentType ?? ""))),
      () => setItems([]),
    );
  }, [ctx.api, part.drive, part.folder]);
  return (
    <Card title={part.title || tl("Bilder")}>
      {!items && <Spinner size="tiny" />}
      {items?.length === 0 && <Text className={s.muted}>{tl("Hier gibt es noch keine Bilder.")}</Text>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))", gap: 8 }}>
        {items?.slice(0, limit).map((e) => (
          <Thumb key={e.id} ctx={ctx} e={e} />
        ))}
      </div>
    </Card>
  );
}

function DocumentPart({ ctx, part }: { ctx: Ctx; part: WebPart }) {
  const s = useSiteStyles();
  const [doc, setDoc] = useState<(DriveEntry & { content?: string }) | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    void onduraApi<DriveEntry & { content?: string }>(ctx.api.key, "GET", "/site/document", { site: ctx.site.site.id, item: part.item }).then(setDoc, () => setError(true));
  }, [ctx.api.key, ctx.site.site.id, part.item]);
  return (
    <Card
      title={part.title || doc?.name}
      action={
        doc && (
          <Button size="small" appearance="transparent" onClick={() => (doc.kind === "doc" ? ctx.onOpenDoc(doc) : void openEntry(ctx.api, doc))}>
            {tl("Öffnen")}
          </Button>
        )
      }
    >
      {error && <Text className={s.muted}>{tl("Das Dokument ist nicht verfügbar.")}</Text>}
      {!doc && !error && <Spinner size="tiny" />}
      {doc?.kind === "doc" && (doc.content?.trim() ? <Markdown text={doc.content} account={ctx.account.key} server={ctx.account.server} /> : <Text className={s.muted}>{tl("Dieses Dokument ist leer.")}</Text>)}
      {doc && doc.kind !== "doc" && (
        <div className={s.row}>
          <FileIcon name={doc.name} /> {doc.name}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- editor --

/** New page (`page.id === 0`) or a change of one. */
export function PageEditor({ ctx, page, onClose }: { ctx: Ctx; page: Page; onClose: (saved: boolean, id?: number) => void }) {
  const s = useSiteStyles();
  const [title, setTitle] = useState(page.title);
  const [news, setNews] = useState(page.news);
  const [body, setBody] = useState(page.body);
  const [sections, setSections] = useState<PageSection[] | null>(() => (page.layout?.sections.length ? structuredClone(page.layout.sections) : null));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Sections and parts have no ids: names for their movement (shell/motion.ts).
  const sectionIds = useRowIds(sections ?? []);
  const parts = (sections ?? []).flatMap((sec) => sec.columns.flat());
  const partIds = useRowIds(parts);

  const save = async () => {
    setBusy(true);
    try {
      const id = await ctx.api.savePage({ site: ctx.site.site.id, id: page.id || undefined, title: title.trim(), body: sections ? "" : body, news, layout: sections ? { sections } : null });
      onClose(true, id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const setSection = (i: number, f: (sec: PageSection) => PageSection) => setSections((ss) => ss && ss.map((x, j) => (j === i ? f(x) : x)));
  const setPart = (i: number, c: number, k: number, patch: Partial<WebPart>) => setSection(i, (sec) => ({ ...sec, columns: sec.columns.map((col, j) => (j === c ? col.map((p, l) => (l === k ? { ...p, ...patch } : p)) : col)) }));
  const moveSection = (i: number, d: number) =>
    setSections((ss) => {
      if (!ss || i + d < 0 || i + d >= ss.length) return ss;
      const out = [...ss];
      [out[i], out[i + d]] = [out[i + d], out[i]];
      return out;
    });

  return (
    <div className={s.narrow} data-list="sections">
      <div className={s.row}>
        <Text size={600} weight="semibold" className={s.grow}>
          {page.id ? tl("Seite bearbeiten") : news ? tl("Neue Neuigkeit") : tl("Neue Seite")}
        </Text>
        <Button appearance="primary" icon={<Save20Regular />} disabled={busy || !title.trim()} onClick={() => void save()}>
          {tl("Veröffentlichen")}
        </Button>
        <Button onClick={() => onClose(false)}>{tl("Abbrechen")}</Button>
      </div>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <div className={s.card}>
        <Field label={tl("Titel")} required>
          <Input value={title} onChange={(_, d) => setTitle(d.value)} autoFocus={!page.id} size="large" />
        </Field>
        <div className={s.row}>
          <Switch checked={news} onChange={(_, d) => setNews(d.checked)} label={tl("Als Neuigkeit zeigen")} />
          <Switch checked={!!sections} onChange={(_, d) => setSections(d.checked ? [{ kind: "one", emphasis: false, columns: [[{ ...emptyPart("text"), text: body }]] }] : null)} label={tl("Abschnitte und Webparts")} />
        </div>
      </div>
      {!sections && (
        <div className={s.card} data-row="text">
          <Field label={tl("Inhalt")} hint={tl("In Markdown schreiben: # Überschrift, **fett**, - Liste, [Link](https://…).")}>
            <Textarea className={s.textarea} value={body} onChange={(_, d) => setBody(d.value)} resize="vertical" rows={16} />
          </Field>
        </div>
      )}
      {sections?.map((sec, i) => (
        <div key={i} data-row={`s${sectionIds[i]}`} className={s.card} style={{ border: "1px dashed var(--colorNeutralStroke1)" }}>
          <div className={s.row}>
            <Text weight="semibold" className={s.grow}>
              {tl("Abschnitt {0}", i + 1)}
            </Text>
            <Dropdown
              value={{ one: tl("Eine Spalte"), two: tl("Zwei Spalten"), three: tl("Drei Spalten"), left: tl("Breit links"), right: tl("Breit rechts") }[sec.kind]}
              selectedOptions={[sec.kind]}
              onOptionSelect={(_, d) =>
                setSection(i, (x) => {
                  const kind = d.optionValue as PageSection["kind"];
                  const n = COLUMNS[kind];
                  const cols = x.columns.slice(0, n);
                  while (cols.length < n) cols.push([]);
                  if (x.columns.length > n) cols[n - 1] = [...cols[n - 1], ...x.columns.slice(n).flat()];
                  return { ...x, kind, columns: cols };
                })
              }
              style={{ minWidth: 150 }}
            >
              <Option value="one">{tl("Eine Spalte")}</Option>
              <Option value="two">{tl("Zwei Spalten")}</Option>
              <Option value="three">{tl("Drei Spalten")}</Option>
              <Option value="left">{tl("Breit links")}</Option>
              <Option value="right">{tl("Breit rechts")}</Option>
            </Dropdown>
            <Checkbox checked={sec.emphasis} label={tl("Hervorheben")} onChange={(_, d) => setSection(i, (x) => ({ ...x, emphasis: !!d.checked }))} />
            <Button size="small" appearance="subtle" icon={<ArrowUp16Regular />} aria-label={tl("Nach oben")} disabled={i === 0} onClick={() => moveSection(i, -1)} />
            <Button size="small" appearance="subtle" icon={<ArrowDown16Regular />} aria-label={tl("Nach unten")} disabled={i === sections.length - 1} onClick={() => moveSection(i, 1)} />
            <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Abschnitt entfernen")} disabled={sections.length === 1} onClick={() => setSections((ss) => ss && ss.filter((_, j) => j !== i))} />
          </div>
          <div className={s.sectionGrid} style={{ gridTemplateColumns: GRID[sec.kind] }}>
            {sec.columns.map((col, c) => (
              <div key={c} style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
                {col.map((p, k) => (
                  <PartEditor
                    key={k}
                    row={`p${partIds[parts.indexOf(p)]}`}
                    ctx={ctx}
                    part={p}
                    onChange={(patch) => setPart(i, c, k, patch)}
                    onRemove={() => setSection(i, (x) => ({ ...x, columns: x.columns.map((cc, j) => (j === c ? cc.filter((_, l) => l !== k) : cc)) }))}
                    onMove={(d) =>
                      setSection(i, (x) => ({
                        ...x,
                        columns: x.columns.map((cc, j) => {
                          if (j !== c || k + d < 0 || k + d >= cc.length) return cc;
                          const out = [...cc];
                          [out[k], out[k + d]] = [out[k + d], out[k]];
                          return out;
                        }),
                      }))
                    }
                  />
                ))}
                <Menu>
                  <MenuTrigger>
                    <Button size="small" icon={<Add20Regular />}>
                      {tl("Webpart hinzufügen")}
                    </Button>
                  </MenuTrigger>
                  <MenuPopover>
                    <MenuList>
                      {PART_KINDS.map(([k, label]) => (
                        <MenuItem key={k} onClick={() => setSection(i, (x) => ({ ...x, columns: x.columns.map((cc, j) => (j === c ? [...cc, { ...emptyPart(k), list: ctx.site.lists[0]?.id ?? 0, drive: ctx.site.libraries[0]?.id ?? 0 }] : cc)) }))}>
                          {label()}
                        </MenuItem>
                      ))}
                    </MenuList>
                  </MenuPopover>
                </Menu>
              </div>
            ))}
          </div>
        </div>
      ))}
      {sections && (
        <div data-row="add">
          <Button icon={<Add20Regular />} onClick={() => setSections((ss) => [...(ss ?? []), { kind: "one", emphasis: false, columns: [[]] }])}>
            {tl("Abschnitt hinzufügen")}
          </Button>
        </div>
      )}
    </div>
  );
}

function PartEditor({ row, ctx, part, onChange, onRemove, onMove }: { row: string; ctx: Ctx; part: WebPart; onChange: (p: Partial<WebPart>) => void; onRemove: () => void; onMove: (d: number) => void }) {
  const s = useSiteStyles();
  const [docs, setDocs] = useState<(DriveEntry & { path?: string })[] | null>(null);
  const [notebooks, setNotebooks] = useState<{ id: number; name: string; siteId: number }[] | null>(null);
  useEffect(() => {
    if (part.kind === "notebook" && !notebooks)
      void onduraApi<{ notebooks: { id: number; name: string; siteId: number }[] }>(ctx.api.key, "GET", "/notebooks").then(
        (r) => {
          const own = r.notebooks.filter((n) => n.siteId === ctx.site.site.id);
          setNotebooks(own);
          if (!part.notebook && own[0]) onChange({ notebook: own[0].id });
        },
        () => setNotebooks([]),
      );
  }, [part.kind, notebooks]);
  useEffect(() => {
    if (part.kind === "document" && !docs)
      void onduraApi<{ items: (DriveEntry & { path?: string })[] }>(ctx.api.key, "GET", "/site/documents", { site: ctx.site.site.id }).then(
        (r) => setDocs(r.items),
        () => setDocs([]),
      );
  }, [part.kind, docs, ctx.api.key, ctx.site.site.id]);
  const limitField = (
    <Field label={tl("Anzahl")} style={{ maxWidth: 110 }}>
      <Input type="number" min={0} value={String(part.limit || "")} placeholder={tl("Standard")} onChange={(_, d) => onChange({ limit: Math.max(0, Number(d.value) || 0) })} />
    </Field>
  );
  return (
    <div data-row={row} className={s.card} style={{ boxShadow: "none", border: "1px solid var(--colorNeutralStroke2)", gap: 8, padding: "10px 12px" }}>
      <div className={s.row} style={{ flexWrap: "nowrap" }}>
        <Text weight="semibold" className={s.grow}>
          {partName(part.kind)}
        </Text>
        <Button size="small" appearance="subtle" icon={<ArrowUp16Regular />} aria-label={tl("Nach oben")} onClick={() => onMove(-1)} />
        <Button size="small" appearance="subtle" icon={<ArrowDown16Regular />} aria-label={tl("Nach unten")} onClick={() => onMove(1)} />
        <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Webpart entfernen")} onClick={onRemove} />
      </div>
      <Input value={part.title} placeholder={tl("Überschrift (optional)")} onChange={(_, d) => onChange({ title: d.value })} />
      {part.kind === "text" && <Textarea className={s.textarea} value={part.text} onChange={(_, d) => onChange({ text: d.value })} resize="vertical" rows={8} placeholder={tl("Text in Markdown")} />}
      {(part.kind === "news" || part.kind === "events" || part.kind === "people") && limitField}
      {part.kind === "people" && <PeopleField people={part.people} onChange={(people) => onChange({ people })} />}
      {part.kind === "list" && (
        <div className={s.row}>
          <Dropdown value={ctx.site.lists.find((l) => l.id === part.list)?.name ?? ""} selectedOptions={[String(part.list)]} onOptionSelect={(_, d) => onChange({ list: Number(d.optionValue) })} placeholder={tl("Liste wählen")}>
            {ctx.site.lists.map((l) => (
              <Option key={l.id} value={String(l.id)}>
                {l.name}
              </Option>
            ))}
          </Dropdown>
          {limitField}
        </div>
      )}
      {(part.kind === "files" || part.kind === "gallery") && (
        <div className={s.row}>
          <Dropdown value={ctx.site.libraries.find((l) => l.id === part.drive)?.name ?? ""} selectedOptions={[String(part.drive)]} onOptionSelect={(_, d) => onChange({ drive: Number(d.optionValue), folder: 0 })} placeholder={tl("Bibliothek wählen")}>
            {ctx.site.libraries.map((l) => (
              <Option key={l.id} value={String(l.id)}>
                {l.name}
              </Option>
            ))}
          </Dropdown>
          {limitField}
        </div>
      )}
      {part.kind === "links" && (
        <>
          {part.links.map((l, i) => (
            <div key={i} className={s.row} style={{ flexWrap: "nowrap" }}>
              <Input value={l.title} placeholder={tl("Text")} onChange={(_, d) => onChange({ links: part.links.map((x, j) => (j === i ? { ...x, title: d.value } : x)) })} style={{ flex: 1 }} />
              <Input value={l.url} placeholder="https://…" onChange={(_, d) => onChange({ links: part.links.map((x, j) => (j === i ? { ...x, url: d.value } : x)) })} style={{ flex: 2 }} />
              <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Link entfernen")} onClick={() => onChange({ links: part.links.filter((_, j) => j !== i) })} />
            </div>
          ))}
          <div>
            <Button size="small" icon={<Add20Regular />} onClick={() => onChange({ links: [...part.links, { title: "", url: "" }] })}>
              {tl("Link hinzufügen")}
            </Button>
          </div>
        </>
      )}
      {part.kind === "document" && (
        <Dropdown
          value={docs?.find((d) => d.id === part.item)?.name ?? ""}
          selectedOptions={[String(part.item)]}
          placeholder={tl("Dokument auswählen …")}
          onOptionSelect={(_, d) => {
            const it = docs?.find((x) => String(x.id) === d.optionValue);
            if (it) onChange({ item: it.id, drive: it.drive });
          }}
        >
          {(docs ?? []).map((d) => (
            <Option key={d.id} value={String(d.id)} text={d.name}>
              {d.path ? `${d.path}/${d.name}` : d.name}
            </Option>
          ))}
        </Dropdown>
      )}
      {part.kind === "notebook" &&
        (notebooks?.length === 0 ? (
          <Text size={200} className={s.muted}>
            {tl("Die Website hat noch kein Notizbuch.")}
          </Text>
        ) : (
          <Dropdown value={notebooks?.find((n) => n.id === part.notebook)?.name ?? ""} selectedOptions={[String(part.notebook)]} placeholder={tl("Notizbuch wählen")} onOptionSelect={(_, d) => onChange({ notebook: Number(d.optionValue) })}>
            {(notebooks ?? []).map((n) => (
              <Option key={n.id} value={String(n.id)}>
                {n.name}
              </Option>
            ))}
          </Dropdown>
        ))}
    </div>
  );
}

/** The people a "people" part shows: names or addresses, with suggestions. */
function PeopleField({ people, onChange }: { people: string[]; onChange: (people: string[]) => void }) {
  const [text, setText] = useState(() => people.join(", "));
  return (
    <RecipientInput
      appearance="outline"
      value={text}
      placeholder={tl("Personen; leer zeigt die Mitglieder")}
      onChange={(v) => {
        setText(v);
        onChange(addressesIn(v));
      }}
    />
  );
}

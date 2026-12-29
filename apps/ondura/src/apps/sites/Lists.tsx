// Lists of a site: items in a table with views, search and sorting, an
// item form (with conditional fields), comments, attachments and history,
// and the column editor for the site's owners.

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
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
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarBody,
  Option,
  SearchBox,
  Spinner,
  Tab,
  TabList,
  Text,
  Textarea,
  mergeClasses,
} from "@fluentui/react-components";
import { Add20Regular, ArrowDown12Regular, ArrowUp12Regular, Attach16Regular, Comment16Regular, Delete16Regular, Delete20Regular, Edit20Regular, MoreHorizontal20Regular, Save20Regular, Dismiss16Regular, ArrowDownload16Regular } from "@fluentui/react-icons";
import { errorMessage, isTauri } from "../../lib/api";
import { tl, LOCALE } from "../../lib/i18n";
import { formatSize } from "../../lib/cloud";
import { applyView, canWrite, fieldShown, newColumnId, valueText, type ColumnKind, type ItemComment, type ItemFile, type ItemHistory, type ListColumn, type ListItem, type ListViewDef, type Role, type SiteList, type SitesApi, type ViewSpec } from "./api";
import { Confirm, fmtDate, fmtDateTime, useSiteStyles } from "./ui";

const KINDS: [ColumnKind, () => string][] = [
  ["text", () => tl("Text")],
  ["note", () => tl("Mehrzeiliger Text")],
  ["number", () => tl("Zahl")],
  ["date", () => tl("Datum")],
  ["choice", () => tl("Auswahl")],
  ["person", () => tl("Person")],
  ["yesno", () => tl("Ja/Nein")],
];

const EMPTY_SPEC: ViewSpec = { sort: "", descending: false, q: "", filter: "", columns: [], group: "" };

/** A value as shown in the table. */
export function showValue(c: ListColumn, v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  if (c.kind === "yesno") return v === true ? tl("Ja") : tl("Nein");
  if (c.kind === "date" && typeof v === "string") {
    const d = new Date(`${v}T00:00:00`);
    return Number.isNaN(d.getTime()) ? v : fmtDate(d.getTime() / 1000);
  }
  if (c.kind === "number" && typeof v === "number") return v.toLocaleString(LOCALE);
  return String(v);
}

export function ListPage({ api, listId, onChanged, onDeleted }: { api: SitesApi; listId: number; onChanged: () => void; onDeleted: () => void }) {
  const s = useSiteStyles();
  const [data, setData] = useState<{ list: SiteList; items: ListItem[]; role: Role; views: ListViewDef[]; me: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewId, setViewId] = useState<number | null>(null);
  const [spec, setSpec] = useState<ViewSpec>(EMPTY_SPEC);
  const [open, setOpen] = useState<ListItem | "new" | null>(null);
  const [editColumns, setEditColumns] = useState(false);
  const [saveView, setSaveView] = useState(false);
  const [ask, setAsk] = useState<{ text: string; then: () => void } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.list(listId);
      setData(r);
      setError(null);
      return r;
    } catch (e) {
      setError(errorMessage(e));
      return null;
    }
  }, [api, listId]);
  useEffect(() => {
    setData(null);
    setViewId(null);
    setSpec(EMPTY_SPEC);
    void load().then((r) => {
      const def = r?.views.find((v) => v.isDefault);
      if (def) {
        setViewId(def.id);
        setSpec(def.spec);
      }
    });
  }, [load]);

  const rows = useMemo(() => (data ? applyView(data.items, data.list.columns, spec) : []), [data, spec]);
  if (!data)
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
  const { list, role } = data;
  const cols = list.columns.filter((c) => (spec.columns.length ? spec.columns.includes(c.id) : c.kind !== "note"));
  const writable = canWrite(role);
  const sortBy = (id: string) => setSpec((sp) => ({ ...sp, sort: id, descending: sp.sort === id ? !sp.descending : false }));
  const arrow = (id: string) => (spec.sort === id ? spec.descending ? <ArrowDown12Regular /> : <ArrowUp12Regular /> : null);
  const groupCol = list.columns.find((c) => c.id === spec.group);
  const groups: [string, ListItem[]][] = groupCol ? Object.entries(rows.reduce<Record<string, ListItem[]>>((g, it) => ((g[showValue(groupCol, it.values[groupCol.id]) || tl("(leer)")] ??= []).push(it), g), {})) : [["", rows]];
  const choiceCols = list.columns.filter((c) => c.kind === "choice" || c.kind === "yesno");

  return (
    <div className={s.narrow} data-frame={listId}>
      <div className={s.row}>
        <Text size={600} weight="semibold" className={s.grow}>
          {list.name}
        </Text>
        {writable && (
          <Button appearance="primary" icon={<Add20Regular />} onClick={() => setOpen("new")}>
            {tl("Neues Element")}
          </Button>
        )}
        {role === "owner" && (
          <Menu>
            <MenuTrigger>
              <Button icon={<MoreHorizontal20Regular />} aria-label={tl("Weitere Aktionen")} />
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem icon={<Edit20Regular />} onClick={() => setEditColumns(true)}>
                  {tl("Liste bearbeiten")}
                </MenuItem>
                <MenuItem icon={<Delete20Regular />} onClick={() => setAsk({ text: tl("Die Liste „{0}“ mit allen Elementen löschen?", list.name), then: () => void api.deleteList(list.id).then(onDeleted, (e) => setError(errorMessage(e))) })}>
                  {tl("Liste löschen")}
                </MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
        )}
      </div>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <div className={s.toolbar}>
        <Dropdown
          value={data.views.find((v) => v.id === viewId)?.name ?? tl("Alle Elemente")}
          selectedOptions={[String(viewId ?? 0)]}
          onOptionSelect={(_, d) => {
            const v = data.views.find((x) => String(x.id) === d.optionValue);
            setViewId(v?.id ?? null);
            setSpec(v?.spec ?? EMPTY_SPEC);
          }}
          style={{ minWidth: 180 }}
        >
          <Option value="0">{tl("Alle Elemente")}</Option>
          {data.views.map((v) => (
            <Option key={v.id} value={String(v.id)}>
              {v.name}
            </Option>
          ))}
        </Dropdown>
        <SearchBox placeholder={tl("Liste durchsuchen")} value={spec.q} onChange={(_, d) => setSpec((sp) => ({ ...sp, q: d.value }))} />
        {choiceCols.length > 0 && (
          <Dropdown
            placeholder={tl("Filter")}
            value={
              spec.filter
                ? (() => {
                    const [c, v] = [spec.filter.slice(0, spec.filter.indexOf(":")), spec.filter.slice(spec.filter.indexOf(":") + 1)];
                    const col = list.columns.find((x) => x.id === c);
                    return col ? `${col.name}: ${showValue(col, col.kind === "yesno" ? v === "true" : v)}` : "";
                  })()
                : ""
            }
            selectedOptions={[spec.filter]}
            onOptionSelect={(_, d) => setSpec((sp) => ({ ...sp, filter: d.optionValue ?? "" }))}
            style={{ minWidth: 160 }}
          >
            <Option value="">{tl("Kein Filter")}</Option>
            {choiceCols.flatMap((c) =>
              (c.kind === "yesno" ? ["true", "false"] : c.choices).map((v) => (
                <Option key={`${c.id}:${v}`} value={`${c.id}:${v}`} text={`${c.name}: ${v}`}>
                  {c.name}: {c.kind === "yesno" ? (v === "true" ? tl("Ja") : tl("Nein")) : v}
                </Option>
              )),
            )}
          </Dropdown>
        )}
        <Dropdown placeholder={tl("Gruppieren")} value={groupCol ? tl("Nach {0}", groupCol.name) : ""} selectedOptions={[spec.group]} onOptionSelect={(_, d) => setSpec((sp) => ({ ...sp, group: d.optionValue ?? "" }))} style={{ minWidth: 150 }}>
          <Option value="">{tl("Nicht gruppieren")}</Option>
          {list.columns
            .filter((c) => c.kind !== "note")
            .map((c) => (
              <Option key={c.id} value={c.id} text={tl("Nach {0}", c.name)}>
                {tl("Nach {0}", c.name)}
              </Option>
            ))}
        </Dropdown>
        <Button icon={<Save20Regular />} onClick={() => setSaveView(true)}>
          {tl("Ansicht speichern")}
        </Button>
      </div>
      <div className={s.card} style={{ padding: 0, overflowX: "auto" }}>
        <table className={s.table} data-list={viewId ?? 0}>
          <thead>
            <tr>
              <th onClick={() => sortBy("title")}>
                {tl("Titel")} {arrow("title")}
              </th>
              {cols.map((c) => (
                <th key={c.id} onClick={() => sortBy(c.id)}>
                  {c.name} {arrow(c.id)}
                </th>
              ))}
              <th onClick={() => sortBy("updated")}>
                {tl("Geändert")} {arrow("updated")}
              </th>
            </tr>
          </thead>
          <tbody>
            {groups.map(([g, its]) => (
              <Fragment key={g}>
                {groupCol && (
                  <tr data-row={`group ${g}`}>
                    <td colSpan={cols.length + 2} style={{ fontWeight: 600, background: "var(--colorNeutralBackground3)" }}>
                      {g} ({its.length})
                    </td>
                  </tr>
                )}
                {its.map((it) => (
                  <tr key={it.id} data-row={it.id} className={s.rowLink} onClick={() => setOpen(it)}>
                    <td>
                      <span style={{ fontWeight: 600 }}>{it.title}</span>
                      {(it.comments > 0 || it.files > 0) && (
                        <span className={s.muted} style={{ marginLeft: 8, whiteSpace: "nowrap" }}>
                          {it.comments > 0 && (
                            <>
                              <Comment16Regular /> {it.comments}{" "}
                            </>
                          )}
                          {it.files > 0 && (
                            <>
                              <Attach16Regular /> {it.files}
                            </>
                          )}
                        </span>
                      )}
                    </td>
                    {cols.map((c) => (
                      <td key={c.id}>{c.kind === "choice" && it.values[c.id] ? <span className={s.pill}>{showValue(c, it.values[c.id])}</span> : showValue(c, it.values[c.id])}</td>
                    ))}
                    <td className={s.muted} style={{ whiteSpace: "nowrap" }}>
                      {fmtDate(it.updated)} · {it.updatedBy}
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={cols.length + 2} className={s.muted}>
                  {data.items.length ? tl("Keine Treffer.") : tl("Die Liste ist noch leer.")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {open && (
        <ItemDialog
          api={api}
          list={list}
          item={open === "new" ? null : open}
          writable={writable}
          onClose={(changed) => {
            setOpen(null);
            if (changed) void load().then(onChanged);
          }}
        />
      )}
      {editColumns && (
        <ListEditor
          api={api}
          site={list.siteId}
          list={list}
          onClose={(changed) => {
            setEditColumns(false);
            if (changed) void load().then(onChanged);
          }}
        />
      )}
      {saveView && (
        <SaveViewDialog
          api={api}
          list={list.id}
          owner={role === "owner"}
          current={data.views.find((v) => v.id === viewId && (v.ownerId === data.me || (v.shared && role === "owner"))) ?? null}
          spec={spec}
          onClose={(views, id) => {
            setSaveView(false);
            if (views) {
              setData({ ...data, views });
              setViewId(id ?? null);
            }
          }}
          onDelete={(id) =>
            void api.deleteView(id).then(
              (views) => (setData({ ...data, views }), setViewId(null), setSpec(EMPTY_SPEC)),
              (e) => setError(errorMessage(e)),
            )
          }
        />
      )}
      <Confirm text={ask?.text ?? null} onAnswer={(yes) => (yes && ask?.then(), setAsk(null))} />
    </div>
  );
}

function SaveViewDialog({ api, list, owner, current, spec, onClose, onDelete }: { api: SitesApi; list: number; owner: boolean; current: ListViewDef | null; spec: ViewSpec; onClose: (views?: ListViewDef[], id?: number) => void; onDelete: (id: number) => void }) {
  const [name, setName] = useState(current?.name ?? "");
  const [shared, setShared] = useState(current?.shared ?? false);
  const [isDefault, setDefault] = useState(current?.isDefault ?? false);
  const [replace, setReplace] = useState(!!current);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 460 }}>
        <DialogBody>
          <DialogTitle>{tl("Ansicht speichern")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <Text size={200}>{tl("Speichert Suche, Filter, Sortierung und Gruppierung, wie sie gerade eingestellt sind.")}</Text>
            {current && <Checkbox checked={replace} onChange={(_, d) => setReplace(!!d.checked)} label={tl("Ansicht „{0}“ ersetzen", current.name)} />}
            <Field label={tl("Name")} required>
              <Input value={name} onChange={(_, d) => setName(d.value)} autoFocus />
            </Field>
            {owner && <Checkbox checked={shared} onChange={(_, d) => setShared(!!d.checked)} label={tl("Für alle Mitglieder der Website")} />}
            {owner && <Checkbox checked={isDefault} disabled={!shared} onChange={(_, d) => setDefault(!!d.checked)} label={tl("Standardansicht der Liste")} />}
          </DialogContent>
          <DialogActions>
            {current && (
              <Button style={{ marginRight: "auto" }} onClick={() => (onDelete(current.id), onClose())}>
                {tl("Ansicht löschen")}
              </Button>
            )}
            <Button
              appearance="primary"
              disabled={!name.trim()}
              onClick={() =>
                void api.saveView({ list, id: replace && current ? current.id : undefined, name: name.trim(), shared, isDefault: shared && isDefault, spec }).then(
                  (r) => onClose(r.views, r.id),
                  (e) => setError(errorMessage(e)),
                )
              }
            >
              {tl("Speichern")}
            </Button>
            <Button onClick={() => onClose()}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function initialValues(cols: ListColumn[], item: ListItem | null): Record<string, unknown> {
  if (item) return { ...item.values };
  const v: Record<string, unknown> = {};
  for (const c of cols) if (c.default !== undefined && c.default !== null) v[c.id] = c.default;
  return v;
}

function ItemDialog({ api, list, item, writable, onClose }: { api: SitesApi; list: SiteList; item: ListItem | null; writable: boolean; onClose: (changed: boolean) => void }) {
  const s = useSiteStyles();
  const [title, setTitle] = useState(item?.title ?? "");
  const [values, setValues] = useState<Record<string, unknown>>(() => initialValues(list.columns, item));
  const [tab, setTab] = useState<"fields" | "comments" | "files" | "history">("fields");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [extra, setExtra] = useState<{ comments: ItemComment[]; files: ItemFile[]; history: ItemHistory[]; me: number; canModerate: boolean } | null>(null);
  const [comment, setComment] = useState("");
  const [changed, setChanged] = useState(false);
  const [ask, setAsk] = useState(false);
  useEffect(() => {
    if (item)
      void api.item(item.id).then(
        (r) => setExtra(r),
        () => {},
      );
  }, [api, item]);

  const set = (id: string, v: unknown) => setValues((x) => ({ ...x, [id]: v }));
  const save = async () => {
    if (!title.trim()) {
      setError(tl("Bitte einen Titel eingeben."));
      return;
    }
    setBusy(true);
    try {
      const shown = Object.fromEntries(
        Object.entries(values).filter(([k]) => {
          const c = list.columns.find((x) => x.id === k);
          return c && fieldShown(list.columns, c, values);
        }),
      );
      await api.saveItem({ list: list.id, id: item?.id, title: title.trim(), values: shown });
      onClose(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const download = async (f: ItemFile) => {
    try {
      const blob = await api.fileBlob(f);
      if (isTauri) {
        const { save } = await import("@tauri-apps/plugin-dialog");
        const target = await save({ defaultPath: f.name });
        if (!target) return;
        const { onduraDownloadTo } = await import("../../lib/ondura");
        await onduraDownloadTo(api.key, `/site/list/file/${f.id}`, target);
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = f.name;
        a.click();
      }
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  let lastSection = "";
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose(changed)}>
      <DialogSurface style={{ maxWidth: 640, width: "100%" }}>
        <DialogBody>
          <DialogTitle>{item ? item.title : tl("Neues Element in „{0}“", list.name)}</DialogTitle>
          <DialogContent data-list={tab} style={{ display: "flex", flexDirection: "column", gap: 10, maxHeight: "65vh", overflowY: "auto" }}>
            {item && (
              <TabList selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as typeof tab)} size="small">
                <Tab value="fields">{tl("Felder")}</Tab>
                <Tab value="comments">
                  {tl("Kommentare")} {extra?.comments.length ? `(${extra.comments.length})` : ""}
                </Tab>
                <Tab value="files">
                  {tl("Anlagen")} {extra?.files.length ? `(${extra.files.length})` : ""}
                </Tab>
                <Tab value="history">{tl("Verlauf")}</Tab>
              </TabList>
            )}
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <div style={{ display: "contents" }} data-frame={`|${["fields", "comments", "files", "history"].indexOf(tab)}`} data-way="x">
              {tab === "fields" && (
                <>
                  <Field label={tl("Titel")} required>
                    <Input value={title} readOnly={!writable} onChange={(_, d) => setTitle(d.value)} autoFocus={!item} />
                  </Field>
                  {list.columns.map((c) => {
                    if (!fieldShown(list.columns, c, values)) return null;
                    const head = c.section && c.section !== lastSection ? c.section : null;
                    if (c.section) lastSection = c.section;
                    return (
                      <Fragment key={c.id}>
                        {head && (
                          <Text weight="semibold" style={{ marginTop: 6 }}>
                            {head}
                          </Text>
                        )}
                        <ColumnField column={c} value={values[c.id]} readOnly={!writable} onChange={(v) => set(c.id, v)} />
                      </Fragment>
                    );
                  })}
                  {item && (
                    <Text size={200} className={s.muted}>
                      {tl("Erstellt am {0} von {1} · geändert am {2} von {3}", fmtDateTime(item.created), item.createdBy, fmtDateTime(item.updated), item.updatedBy)}
                    </Text>
                  )}
                </>
              )}
              {tab === "comments" && extra && (
                <>
                  {extra.comments.length === 0 && <Text className={s.muted}>{tl("Noch keine Kommentare.")}</Text>}
                  {extra.comments.map((c) => (
                    <div key={c.id} data-row={c.id} className={s.card} style={{ boxShadow: "none", background: "var(--colorNeutralBackground3)", padding: "8px 12px" }}>
                      <div className={s.row}>
                        <Text weight="semibold">{c.author}</Text>
                        <Text size={200} className={mergeClasses(s.muted, s.grow)}>
                          {fmtDateTime(c.created)}
                        </Text>
                        {(c.authorId === extra.me || extra.canModerate) && (
                          <Button
                            size="small"
                            appearance="subtle"
                            icon={<Dismiss16Regular />}
                            aria-label={tl("Löschen")}
                            onClick={() =>
                              void api.deleteComment(c.id).then(
                                (comments) => (setExtra({ ...extra, comments }), setChanged(true)),
                                (e) => setError(errorMessage(e)),
                              )
                            }
                          />
                        )}
                      </div>
                      <Text style={{ whiteSpace: "pre-wrap" }}>{c.body}</Text>
                    </div>
                  ))}
                  <Textarea value={comment} onChange={(_, d) => setComment(d.value)} placeholder={tl("Kommentar schreiben …")} resize="vertical" />
                  <div>
                    <Button
                      appearance="primary"
                      disabled={!comment.trim()}
                      onClick={() =>
                        item &&
                        void api.comment(item.id, comment.trim()).then(
                          (comments) => (setExtra({ ...extra, comments }), setComment(""), setChanged(true)),
                          (e) => setError(errorMessage(e)),
                        )
                      }
                    >
                      {tl("Kommentieren")}
                    </Button>
                  </div>
                </>
              )}
              {tab === "files" && extra && (
                <>
                  {extra.files.length === 0 && <Text className={s.muted}>{tl("Keine Anlagen.")}</Text>}
                  {extra.files.map((f) => (
                    <div key={f.id} data-row={f.id} className={s.row} style={{ flexWrap: "nowrap" }}>
                      <Attach16Regular />
                      <span className={`${s.grow} ${s.ellipsis}`}>{f.name}</span>
                      <Text size={200} className={s.muted}>
                        {formatSize(f.size)}
                      </Text>
                      <Button size="small" appearance="subtle" icon={<ArrowDownload16Regular />} aria-label={tl("Herunterladen")} onClick={() => void download(f)} />
                      {writable && (
                        <Button
                          size="small"
                          appearance="subtle"
                          icon={<Delete16Regular />}
                          aria-label={tl("Löschen")}
                          onClick={() =>
                            void api.deleteFile(f.id).then(
                              (files) => (setExtra({ ...extra, files }), setChanged(true)),
                              (e) => setError(errorMessage(e)),
                            )
                          }
                        />
                      )}
                    </div>
                  ))}
                  {writable && item && (
                    <div>
                      <Button
                        icon={<Attach16Regular />}
                        onClick={() => {
                          const input = document.createElement("input");
                          input.type = "file";
                          input.multiple = true;
                          input.onchange = async () => {
                            for (const file of Array.from(input.files ?? [])) {
                              try {
                                const files = await api.attach(item.id, file);
                                setExtra((x) => (x ? { ...x, files } : x));
                                setChanged(true);
                              } catch (e) {
                                setError(errorMessage(e));
                              }
                            }
                          };
                          input.click();
                        }}
                      >
                        {tl("Datei anhängen …")}
                      </Button>
                    </div>
                  )}
                </>
              )}
              {tab === "history" && extra && (
                <>
                  {extra.history.map((h, i) => (
                    <div key={i}>
                      <Text weight="semibold">
                        {h.by} · {fmtDateTime(h.at)}
                      </Text>
                      {h.created && <div className={s.muted}>{tl("Element erstellt")}</div>}
                      {h.changes.map((c, j) => {
                        const col = list.columns.find((x) => x.id === c.field);
                        const name = col?.name ?? (c.field === "title" ? tl("Titel") : c.field);
                        const show = (v: unknown) => (col ? showValue(col, v) : valueText(undefined, v)) || "–";
                        return (
                          <div key={j} className={s.small}>
                            {name}: <s className={s.muted}>{show(c.from)}</s> → {show(c.to)}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </>
              )}
              {item && !extra && tab !== "fields" && <Spinner size="small" />}
            </div>
          </DialogContent>
          <DialogActions>
            {item && writable && (
              <Button style={{ marginRight: "auto" }} icon={<Delete20Regular />} onClick={() => setAsk(true)}>
                {tl("Löschen")}
              </Button>
            )}
            {writable && tab === "fields" && (
              <Button appearance="primary" disabled={busy} onClick={() => void save()}>
                {tl("Speichern")}
              </Button>
            )}
            <Button onClick={() => onClose(changed)}>{writable && tab === "fields" ? tl("Abbrechen") : tl("Schließen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
      <Confirm
        text={ask && item ? tl("„{0}“ löschen?", item.title) : null}
        onAnswer={(yes) => (
          setAsk(false),
          yes &&
            item &&
            void api.deleteItem(item.id).then(
              () => onClose(true),
              (e) => setError(errorMessage(e)),
            )
        )}
      />
    </Dialog>
  );
}

function ColumnField({ column: c, value, readOnly, onChange }: { column: ListColumn; value: unknown; readOnly: boolean; onChange: (v: unknown) => void }) {
  const str = value === null || value === undefined ? "" : String(value);
  const hint = c.help || undefined;
  if (c.kind === "yesno") return <Checkbox checked={value === true} disabled={readOnly} label={c.name} onChange={(_, d) => onChange(!!d.checked)} />;
  return (
    <Field label={c.name} required={c.required} hint={hint}>
      {c.kind === "note" ? (
        <Textarea value={str} readOnly={readOnly} resize="vertical" onChange={(_, d) => onChange(d.value)} />
      ) : c.kind === "choice" ? (
        <Dropdown value={str} selectedOptions={[str]} disabled={readOnly} onOptionSelect={(_, d) => onChange(d.optionValue || null)}>
          {!c.required && <Option value="">{tl("(keine Auswahl)")}</Option>}
          {c.choices.map((ch) => (
            <Option key={ch} value={ch}>
              {ch}
            </Option>
          ))}
        </Dropdown>
      ) : c.kind === "number" ? (
        <Input type="number" value={str} readOnly={readOnly} onChange={(_, d) => onChange(d.value === "" ? null : Number(d.value))} />
      ) : c.kind === "date" ? (
        <Input type="date" value={str} readOnly={readOnly} onChange={(_, d) => onChange(d.value || null)} />
      ) : (
        <Input type={c.kind === "person" ? "email" : "text"} placeholder={c.kind === "person" ? tl("E-Mail-Adresse") : undefined} value={str} readOnly={readOnly} onChange={(_, d) => onChange(d.value)} />
      )}
    </Field>
  );
}

/** New list or a list's name and columns (owners). */
export function ListEditor({ api, site, list, onClose }: { api: SitesApi; site: number; list: SiteList | null; onClose: (changed: boolean, id?: number) => void }) {
  const s = useSiteStyles();
  const [name, setName] = useState(list?.name ?? "");
  const [cols, setCols] = useState<ListColumn[]>(() => list?.columns.map((c) => ({ ...c })) ?? []);
  const [error, setError] = useState<string | null>(null);
  const update = (i: number, patch: Partial<ListColumn>) => setCols((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const move = (i: number, d: number) =>
    setCols((cs) => {
      const j = i + d;
      if (j < 0 || j >= cs.length) return cs;
      const out = [...cs];
      [out[i], out[j]] = [out[j], out[i]];
      return out;
    });
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose(false)}>
      <DialogSurface style={{ maxWidth: 760, width: "100%" }}>
        <DialogBody>
          <DialogTitle>{list ? tl("Liste bearbeiten") : tl("Neue Liste")}</DialogTitle>
          <DialogContent data-list="columns" style={{ display: "flex", flexDirection: "column", gap: 10, maxHeight: "65vh", overflowY: "auto" }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <Field label={tl("Name")} required>
              <Input value={name} onChange={(_, d) => setName(d.value)} autoFocus />
            </Field>
            <Text weight="semibold">{tl("Spalten")}</Text>
            <Text size={200} className={s.muted}>
              {tl("Jedes Element hat einen Titel; dazu kommen diese Spalten.")}
            </Text>
            {cols.map((c, i) => (
              <div key={c.id} data-row={c.id} className={s.card} style={{ boxShadow: "none", border: "1px solid var(--colorNeutralStroke2)", padding: "10px 12px", gap: 8 }}>
                <div className={s.row}>
                  <Input value={c.name} placeholder={tl("Spaltenname")} onChange={(_, d) => update(i, { name: d.value })} style={{ flex: 1, minWidth: 160 }} />
                  <Dropdown value={KINDS.find(([k]) => k === c.kind)?.[1]() ?? ""} selectedOptions={[c.kind]} onOptionSelect={(_, d) => update(i, { kind: d.optionValue as ColumnKind })} style={{ minWidth: 150 }}>
                    {KINDS.map(([k, label]) => (
                      <Option key={k} value={k}>
                        {label()}
                      </Option>
                    ))}
                  </Dropdown>
                  <Checkbox checked={c.required} label={tl("Pflichtfeld")} onChange={(_, d) => update(i, { required: !!d.checked })} />
                  <Button size="small" appearance="subtle" icon={<ArrowUp12Regular />} aria-label={tl("Nach oben")} disabled={i === 0} onClick={() => move(i, -1)} />
                  <Button size="small" appearance="subtle" icon={<ArrowDown12Regular />} aria-label={tl("Nach unten")} disabled={i === cols.length - 1} onClick={() => move(i, 1)} />
                  <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Spalte entfernen")} onClick={() => setCols((cs) => cs.filter((_, j) => j !== i))} />
                </div>
                {c.kind === "choice" && (
                  <Field label={tl("Auswahlmöglichkeiten (eine pro Zeile)")} data-surface="bar">
                    <Textarea value={c.choices.join("\n")} onChange={(_, d) => update(i, { choices: d.value.split("\n") })} resize="vertical" />
                  </Field>
                )}
                <div className={s.row}>
                  <Input value={c.help ?? ""} placeholder={tl("Hinweis im Formular (optional)")} onChange={(_, d) => update(i, { help: d.value })} style={{ flex: 1, minWidth: 200 }} />
                  <Input value={c.section ?? ""} placeholder={tl("Abschnitt im Formular (optional)")} onChange={(_, d) => update(i, { section: d.value })} style={{ flex: 1, minWidth: 200 }} />
                </div>
              </div>
            ))}
            <div data-row="add">
              <Button icon={<Add20Regular />} onClick={() => setCols((cs) => [...cs, { id: newColumnId(cs), name: "", kind: "text", choices: [], required: false }])}>
                {tl("Spalte hinzufügen")}
              </Button>
            </div>
          </DialogContent>
          <DialogActions>
            <Button
              appearance="primary"
              disabled={!name.trim() || cols.some((c) => !c.name.trim())}
              onClick={() => {
                const columns = cols.map((c) => ({ ...c, name: c.name.trim(), choices: c.choices.map((x) => x.trim()).filter(Boolean) }));
                void api.saveList({ site, id: list?.id, name: name.trim(), columns }).then(
                  (r) => onClose(true, r.id),
                  (e) => setError(errorMessage(e)),
                );
              }}
            >
              {tl("Speichern")}
            </Button>
            <Button onClick={() => onClose(false)}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

// Document libraries of a site (and the personal drive): folders, files
// opened in the office apps, and the server's collaborative documents,
// edited right here (Markdown, saved while typing and merged with what
// others write at the same time).

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Breadcrumb,
  BreadcrumbButton,
  BreadcrumbDivider,
  BreadcrumbItem,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Menu,
  MenuDivider,
  MenuGroup,
  MenuGroupHeader,
  MenuItem,
  MenuItemCheckbox,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarBody,
  Spinner,
  Text,
  ToggleButton,
  Tooltip,
  tokens,
  mergeClasses,
} from "@fluentui/react-components";
import {
  Add20Regular,
  ArrowClockwise20Regular,
  ArrowLeft20Regular,
  ArrowUpload20Regular,
  Delete20Regular,
  DocumentText20Regular,
  FolderAdd20Regular,
  MoreHorizontal20Regular,
  Rename20Regular,
  TextBold20Regular,
  TextItalic20Regular,
  TextHeader120Regular,
  TextBulletListLtr20Regular,
  TextNumberListLtr20Regular,
  TaskListLtr20Regular,
  Link20Regular,
  TextQuote20Regular,
  Code20Regular,
  Eye20Regular,
  ArrowDownload20Regular,
  Comment20Regular,
  History20Regular,
  Share20Regular,
  Star16Filled,
  Star20Regular,
  StarOff20Regular,
  LockClosed16Regular,
  LockClosed20Regular,
  ArrowExportUp16Regular,
  ArrowExportUp20Regular,
  ArrowImport20Regular,
  CheckmarkCircle20Regular,
  ArrowSync20Regular,
  Settings20Regular,
  TextBulletListSquareEdit20Regular,
  ColumnTriple20Regular,
  Filter20Regular,
  Save20Regular,
} from "@fluentui/react-icons";
import { invoke } from "@tauri-apps/api/core";
import { CommentsPane, HistoryPane } from "./DocPanels";
import { LibrarySettingsDialog, PermissionsDialog, PropertiesDialog, ReviewDialog, SaveViewDialog, ShareDialog, TrashDialog, VersionsDialog, fieldText } from "./LibraryDialogs";
import { BLANK_VIEW, applyView, filterOf, filterValues, sameSpec, shownColumns, sortBy, type LibraryView, type ViewSpec } from "./libraryView";
import { errorMessage, isTauri } from "../../lib/api";
import { tl } from "../../lib/i18n";
import { formatSize } from "../../lib/cloud";
import { openDocumentWindow } from "../../lib/office";
import type { OnduraAccount } from "../../lib/ondura";
import { canWrite, cloudPath, officeAppFor, type DriveEntry, type LibraryColumn, type Role, type SitesApi } from "./api";
import { Confirm, fmtDateTime, Markdown, useSiteStyles } from "./ui";
import { FileIcon } from "../../shell/fileIcon";

/** Opens a library entry: an office file in its app, other files are saved. */
export async function openEntry(api: SitesApi, e: DriveEntry) {
  const app = officeAppFor(e.name);
  if (app) {
    await openDocumentWindow(app, cloudPath(api.key, e));
    return;
  }
  if (isTauri) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const target = await save({ defaultPath: e.name });
    if (!target) return;
    const { onduraDownloadTo } = await import("../../lib/ondura");
    await onduraDownloadTo(api.key, `/cloud/download/${e.id}`, target);
  } else {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await api.blob(e));
    a.download = e.name;
    a.click();
  }
}

export function LibraryPage({ api, account, drive, name, role, onOpenDoc, syncName, folder: startFolder }: { api: SitesApi; account: OnduraAccount; drive: number; name: string; role: Role; onOpenDoc: (e: DriveEntry) => void; syncName?: string; /** A folder to start in (shared with the caller). */ folder?: number }) {
  const s = useSiteStyles();
  const [path, setPath] = useState<{ id: number | null; name: string }[]>([{ id: startFolder ?? null, name }]);
  const [items, setItems] = useState<DriveEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ title: string; label: string; value: string; then: (v: string) => Promise<unknown> } | null>(null);
  const [dialog, setDialog] = useState<{ kind: "trash" } | { kind: "versions" | "share" | "permissions" | "review"; entry: DriveEntry } | null>(null);
  const [rights, setRights] = useState({ canManage: false, libraryOwner: false, requireApproval: false });
  const [columns, setColumns] = useState<LibraryColumn[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [props, setProps] = useState<DriveEntry | null>(null);
  const [confirm, setConfirm] = useState<{ text: string; then: () => void } | null>(null);
  const [busy, setBusy] = useState(false);
  // Saved views: the one open (null: none) and what is shown now.
  const [views, setViews] = useState<{ list: LibraryView[]; canShare: boolean }>({ list: [], canShare: false });
  const [viewId, setViewId] = useState<number | null>(null);
  const [spec, setSpec] = useState<ViewSpec>(BLANK_VIEW);
  const [savingView, setSavingView] = useState(false);
  const folder = path[path.length - 1].id;
  const writable = canWrite(role);

  const load = useCallback(async () => {
    try {
      const r = await api.listing(drive, folder);
      const list = r.items;
      setRights({ canManage: r.canManage, libraryOwner: r.libraryOwner, requireApproval: r.requireApproval });
      setColumns(r.columns ?? []);
      list.sort((a, b) => ((a.kind === "folder") !== (b.kind === "folder") ? (a.kind === "folder" ? -1 : 1) : a.name.localeCompare(b.name)));
      setItems(list);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [api, drive, folder]);
  useEffect(() => {
    setItems(null);
    void load();
  }, [load]);
  useEffect(() => setPath([{ id: startFolder ?? null, name }]), [drive, name, startFolder]);
  useEffect(() => {
    let live = true;
    setViews({ list: [], canShare: false });
    setViewId(null);
    setSpec(BLANK_VIEW);
    void api.libraryViews(drive).then(
      (r) => {
        if (!live) return;
        setViews({ list: r.views, canShare: r.canShare });
        const start = r.views.find((v) => v.isDefault);
        if (start) (setViewId(start.id), setSpec(start.spec));
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, drive]);
  const view = views.list.find((v) => v.id === viewId) ?? null;
  const viewChanged = view ? !sameSpec(view.spec, spec) : !sameSpec(BLANK_VIEW, spec);
  /** Own views, and shared ones for the library's owners. */
  const canChange = (v: LibraryView) => (v.shared ? views.canShare : v.ownerId === account.userId);
  const shown = items ? applyView(items, columns, spec) : null;
  const listColumns = shownColumns(columns, spec);
  const filter = filterOf(spec);
  const sortMark = (key: string) => ((spec.sort || "name") === key ? (spec.descending ? " ↓" : " ↑") : "");
  const deleteView = (v: LibraryView) =>
    setConfirm({
      text: tl("Die Ansicht „{0}“ löschen?", v.name),
      then: () =>
        void api.deleteLibraryView(v.id).then(
          () => (setViews((x) => ({ ...x, list: x.list.filter((y) => y.id !== v.id) })), setViewId(null)),
          (e) => setError(errorMessage(e)),
        ),
    });

  const run = async (f: () => Promise<unknown>) => {
    try {
      await f();
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const upload = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.onchange = async () => {
      setBusy(true);
      for (const file of Array.from(input.files ?? [])) await run(() => api.upload(drive, folder, file));
      setBusy(false);
    };
    input.click();
  };
  const open = (e: DriveEntry) => {
    if (e.kind === "folder") setPath((p) => [...p, { id: e.id, name: e.name }]);
    else if (e.kind === "doc") onOpenDoc(e);
    else void openEntry(api, e).catch((err) => setError(errorMessage(err)));
  };

  return (
    <div className={s.narrow}>
      <div className={s.row}>
        <Breadcrumb className={s.grow}>
          {path.map((p, i) => (
            <span key={`${p.id}`} style={{ display: "contents" }}>
              {i > 0 && <BreadcrumbDivider />}
              <BreadcrumbItem>
                <BreadcrumbButton current={i === path.length - 1} onClick={() => setPath((x) => x.slice(0, i + 1))}>
                  {p.name}
                </BreadcrumbButton>
              </BreadcrumbItem>
            </span>
          ))}
        </Breadcrumb>
        {busy && <Spinner size="tiny" label={tl("Lädt hoch …")} />}
      </div>
      <div className={s.toolbar}>
        {writable && (
          <Menu>
            <MenuTrigger>
              <Button appearance="primary" icon={<Add20Regular />}>
                {tl("Neu")}
              </Button>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem icon={<FolderAdd20Regular />} onClick={() => setAsk({ title: tl("Neuer Ordner"), label: tl("Ordnername"), value: "", then: (v) => api.createFolder(drive, folder, v) })}>
                  {tl("Ordner")}
                </MenuItem>
                <MenuItem
                  icon={<DocumentText20Regular />}
                  onClick={() =>
                    setAsk({
                      title: tl("Neues Dokument"),
                      label: tl("Name"),
                      value: "",
                      then: async (v) => {
                        const r = await api.createDoc(drive, folder, v);
                        onOpenDoc({ id: r.id, drive, parent: folder, kind: "doc", name: v, size: 0, doc: r.doc, updated: Math.floor(Date.now() / 1000) });
                      },
                    })
                  }
                >
                  {tl("Gemeinsames Dokument")}
                </MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
        )}
        {writable && (
          <Button icon={<ArrowUpload20Regular />} onClick={upload}>
            {tl("Hochladen")}
          </Button>
        )}
        <Button icon={<ArrowClockwise20Regular />} aria-label={tl("Aktualisieren")} onClick={() => void load()} />
        <span className={s.grow} />
        <Menu>
          <MenuTrigger>
            <Button appearance="subtle" icon={<Eye20Regular />}>
              {(view?.name ?? tl("Alle Dokumente")) + (viewChanged ? " *" : "")}
            </Button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem onClick={() => (setViewId(null), setSpec(BLANK_VIEW))}>{tl("Alle Dokumente")}</MenuItem>
              {views.list.map((v) => (
                <MenuItem key={v.id} secondaryContent={[v.shared && "👥", v.isDefault && "★"].filter(Boolean).join(" ")} onClick={() => (setViewId(v.id), setSpec(v.spec))}>
                  {v.name}
                </MenuItem>
              ))}
              <MenuDivider />
              <MenuItem icon={<Save20Regular />} onClick={() => setSavingView(true)}>
                {tl("Ansicht speichern …")}
              </MenuItem>
              {view && canChange(view) && (
                <MenuItem icon={<Delete20Regular />} onClick={() => deleteView(view)}>
                  {tl("Diese Ansicht löschen")}
                </MenuItem>
              )}
            </MenuList>
          </MenuPopover>
        </Menu>
        {columns.length > 0 && (
          <Menu checkedValues={{ filter: [spec.filter] }} onCheckedValueChange={(_, d) => setSpec((x) => ({ ...x, filter: d.checkedItems[0] ?? "" }))}>
            <MenuTrigger>
              <Button appearance={filter ? "primary" : "subtle"} icon={<Filter20Regular />}>
                {filter ? `${columns.find((c) => c.id === filter.column)?.name ?? "?"}: ${fieldText(columns.find((c) => c.id === filter.column) ?? columns[0], filter.value)}` : tl("Filter")}
              </Button>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItemRadio name="filter" value="">
                  {tl("Alle anzeigen")}
                </MenuItemRadio>
                {columns.map((c) => {
                  const values = filterValues(c, items ?? []);
                  return values.length ? (
                    <MenuGroup key={c.id}>
                      <MenuGroupHeader>{c.name}</MenuGroupHeader>
                      {values.map((v) => (
                        <MenuItemRadio key={v} name="filter" value={`${c.id}:${v}`}>
                          {fieldText(c, v)}
                        </MenuItemRadio>
                      ))}
                    </MenuGroup>
                  ) : null;
                })}
              </MenuList>
            </MenuPopover>
          </Menu>
        )}
        {columns.length > 0 && (
          <Menu
            checkedValues={{ cols: listColumns.map((c) => String(c.id)) }}
            onCheckedValueChange={(_, d) => {
              const on = columns.filter((c) => d.checkedItems.includes(String(c.id))).map((c) => c.id);
              setSpec((x) => ({ ...x, columns: on.length === columns.length ? [] : on }));
            }}
          >
            <MenuTrigger>
              <Button appearance="subtle" icon={<ColumnTriple20Regular />} aria-label={tl("Spalten")} />
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuGroupHeader>{tl("Spalten")}</MenuGroupHeader>
                {columns.map((c) => (
                  <MenuItemCheckbox key={c.id} name="cols" value={String(c.id)}>
                    {c.name}
                  </MenuItemCheckbox>
                ))}
              </MenuList>
            </MenuPopover>
          </Menu>
        )}
        {isTauri && writable && syncName && (
          <Tooltip content={tl("Diese Bibliothek mit Ondura Drive auf diesem Computer synchronisieren")} relationship="description">
            <Button appearance="subtle" icon={<ArrowSync20Regular />} onClick={() => void invoke("drive_sync_library", { key: account.key, drive, name: syncName }).catch((e) => setError(errorMessage(e)))}>
              {tl("Synchronisieren")}
            </Button>
          </Tooltip>
        )}
        <Button appearance="subtle" icon={<Delete20Regular />} onClick={() => setDialog({ kind: "trash" })}>
          {tl("Papierkorb")}
        </Button>
        {rights.libraryOwner && (
          <Tooltip content={tl("Bibliothekseinstellungen")} relationship="label">
            <Button appearance="subtle" icon={<Settings20Regular />} onClick={() => setSettingsOpen(true)} />
          </Tooltip>
        )}
      </div>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <div className={s.card} style={{ padding: 0, overflowX: "auto" }}>
        {!items ? (
          <div style={{ padding: 16 }}>
            <Spinner size="small" />
          </div>
        ) : (
          <table className={s.table} data-list={`${drive}/${folder ?? ""}/${viewId ?? ""}`}>
            <thead>
              <tr>
                <th onClick={() => setSpec((x) => sortBy(x, "name"))}>{tl("Name") + sortMark("name")}</th>
                <th onClick={() => setSpec((x) => sortBy(x, "modified"))}>{tl("Geändert") + sortMark("modified")}</th>
                <th onClick={() => setSpec((x) => sortBy(x, "size"))}>{tl("Größe") + sortMark("size")}</th>
                {listColumns.map((c) => (
                  <th key={c.id} onClick={() => setSpec((x) => sortBy(x, `c${c.id}`))}>
                    {c.name + sortMark(`c${c.id}`)}
                  </th>
                ))}
                <th style={{ cursor: "default", width: 40 }} />
              </tr>
            </thead>
            <tbody>
              {(shown ?? []).map((e) => (
                <tr key={e.id} data-row={e.id} className={s.rowLink} onDoubleClick={() => open(e)}>
                  <td onClick={() => open(e)}>
                    <span className={s.row} style={{ flexWrap: "nowrap" }}>
                      <FileIcon name={e.name} folder={e.kind === "folder"} doc={e.kind === "doc"} />
                      <span className={s.ellipsis}>{e.name}</span>
                      {e.favorite && <Star16Filled style={{ color: "#c19c00", flexShrink: 0 }} />}
                      {e.label && (
                        <Tooltip content={e.label.description || e.label.name} relationship="label">
                          <span className={s.pill} style={{ background: `color-mix(in srgb, ${e.label.color || "#888"} 18%, transparent)`, color: tokens.colorNeutralForeground1 }}>
                            {e.label.name}
                          </span>
                        </Tooltip>
                      )}
                      {e.restricted && (
                        <Tooltip content={tl("Eigene Berechtigungen")} relationship="label">
                          <LockClosed16Regular style={{ flexShrink: 0 }} />
                        </Tooltip>
                      )}
                      {e.checkedOut && (
                        <Tooltip content={e.checkedOut.mine ? tl("Von Ihnen ausgecheckt") : tl("Ausgecheckt von {0}", e.checkedOut.name || e.checkedOut.email)} relationship="label">
                          <ArrowExportUp16Regular style={{ color: tokens.colorPaletteRedForeground1, flexShrink: 0 }} />
                        </Tooltip>
                      )}
                      {e.approval && e.approval.status !== "approved" && (
                        <Tooltip content={e.approval.note || (e.approval.status === "pending" ? tl("Wartet auf Genehmigung durch die Besitzer der Bibliothek") : tl("Abgelehnt"))} relationship="label">
                          <span className={s.pill} style={e.approval.status === "rejected" ? { background: tokens.colorPaletteRedBackground2, color: tokens.colorPaletteRedForeground2 } : undefined}>
                            {e.approval.status === "pending" ? tl("Ausstehend") : tl("Abgelehnt")}
                          </span>
                        </Tooltip>
                      )}
                    </span>
                  </td>
                  <td className={s.muted} style={{ whiteSpace: "nowrap" }}>
                    {e.updated ? fmtDateTime(e.updated) : ""}
                  </td>
                  <td className={s.muted} style={{ whiteSpace: "nowrap" }}>
                    {e.kind === "file" ? formatSize(e.size) : ""}
                  </td>
                  {listColumns.map((c) => (
                    <td key={c.id} style={{ whiteSpace: "nowrap" }}>
                      {fieldText(c, e.fields?.[String(c.id)])}
                    </td>
                  ))}
                  <td>
                    {
                      <Menu>
                        <MenuTrigger>
                          <Button size="small" appearance="subtle" icon={<MoreHorizontal20Regular />} aria-label={tl("Weitere Aktionen")} />
                        </MenuTrigger>
                        <MenuPopover>
                          <MenuList>
                            {e.kind === "file" && (
                              <MenuItem icon={<ArrowDownload20Regular />} onClick={() => void openEntry(api, { ...e, name: e.name }).catch((err) => setError(errorMessage(err)))}>
                                {officeAppFor(e.name) ? tl("Öffnen") : tl("Herunterladen")}
                              </MenuItem>
                            )}
                            <MenuItem icon={e.favorite ? <StarOff20Regular /> : <Star20Regular />} onClick={() => void run(() => api.setFavorite(e.id, !e.favorite))}>
                              {e.favorite ? tl("Aus Favoriten entfernen") : tl("Zu Favoriten hinzufügen")}
                            </MenuItem>
                            {writable && e.kind === "file" && !e.checkedOut && (
                              <MenuItem icon={<ArrowExportUp20Regular />} onClick={() => void run(() => api.checkOut(e.id))}>
                                {tl("Auschecken")}
                              </MenuItem>
                            )}
                            {e.checkedOut?.mine && (
                              <MenuItem icon={<ArrowImport20Regular />} onClick={() => void run(() => api.checkIn(e.id))}>
                                {tl("Einchecken")}
                              </MenuItem>
                            )}
                            {e.checkedOut && !e.checkedOut.mine && rights.canManage && (
                              <MenuItem icon={<ArrowImport20Regular />} onClick={() => setConfirm({ text: tl("Das Auschecken durch {0} verwerfen? Die Datei kann danach wieder von allen bearbeitet werden.", e.checkedOut!.name || e.checkedOut!.email), then: () => void run(() => api.checkIn(e.id)) })}>
                                {tl("Auschecken verwerfen")}
                              </MenuItem>
                            )}
                            {e.approval?.status === "pending" && rights.libraryOwner && (
                              <MenuItem icon={<CheckmarkCircle20Regular />} onClick={() => setDialog({ kind: "review", entry: e })}>
                                {tl("Genehmigen oder ablehnen")}
                              </MenuItem>
                            )}
                            {e.kind === "folder" && (rights.canManage || e.restricted) && (
                              <MenuItem icon={<LockClosed20Regular />} onClick={() => setDialog({ kind: "permissions", entry: e })}>
                                {tl("Berechtigungen verwalten")}
                              </MenuItem>
                            )}
                            {writable && e.kind !== "doc" && (
                              <MenuItem icon={<Share20Regular />} onClick={() => setDialog({ kind: "share", entry: e })}>
                                {tl("Freigeben")}
                              </MenuItem>
                            )}
                            {e.kind === "file" && (
                              <MenuItem icon={<History20Regular />} onClick={() => setDialog({ kind: "versions", entry: e })}>
                                {tl("Versionsverlauf")}
                              </MenuItem>
                            )}
                            {writable && (
                              <MenuItem icon={<TextBulletListSquareEdit20Regular />} onClick={() => setProps(e)}>
                                {tl("Eigenschaften")}
                              </MenuItem>
                            )}
                            {writable && (
                              <MenuItem icon={<Rename20Regular />} onClick={() => setAsk({ title: tl("Umbenennen"), label: tl("Name"), value: e.name, then: (v) => api.rename(e.id, v) })}>
                                {tl("Umbenennen")}
                              </MenuItem>
                            )}
                            {writable && (
                              <MenuItem icon={<Delete20Regular />} onClick={() => setConfirm({ text: tl("„{0}“ in den Papierkorb verschieben?", e.name), then: () => void run(() => api.deleteEntry(e.id)) })}>
                                {tl("Löschen")}
                              </MenuItem>
                            )}
                          </MenuList>
                        </MenuPopover>
                      </Menu>
                    }
                  </td>
                </tr>
              ))}
              {shown?.length === 0 && (
                <tr>
                  <td colSpan={4 + listColumns.length} className={s.muted}>
                    {items.length ? tl("Nichts passt zum Filter.") : tl("Dieser Ordner ist leer.")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
      {ask && <AskName {...ask} onClose={() => setAsk(null)} onDone={() => void load()} />}
      {dialog?.kind === "trash" && <TrashDialog api={api} drive={drive} writable={writable} onClose={() => setDialog(null)} onChanged={() => void load()} />}
      {dialog?.kind === "versions" && <VersionsDialog api={api} entry={dialog.entry} writable={writable} onClose={() => setDialog(null)} onChanged={() => void load()} />}
      {dialog?.kind === "permissions" && <PermissionsDialog api={api} entry={dialog.entry} onClose={() => setDialog(null)} onChanged={() => void load()} />}
      {dialog?.kind === "review" && <ReviewDialog api={api} entry={dialog.entry} onClose={() => setDialog(null)} onChanged={() => void load()} />}
      {dialog?.kind === "share" && <ShareDialog api={api} account={account} entry={dialog.entry} onClose={() => setDialog(null)} />}
      {settingsOpen && <LibrarySettingsDialog api={api} drive={drive} columns={columns} requireApproval={rights.requireApproval} onClose={() => setSettingsOpen(false)} onChanged={() => void load()} />}
      {savingView && (
        <SaveViewDialog
          current={view && canChange(view) ? view : null}
          canShare={views.canShare}
          onClose={() => setSavingView(false)}
          onSave={async (o) => {
            const r = await api.saveLibraryView({ ...o, drive, spec });
            setViews((x) => ({ ...x, list: r.views }));
            setViewId(r.id);
            setSavingView(false);
          }}
        />
      )}
      {props && <PropertiesDialog api={api} entry={props} columns={columns} onClose={() => setProps(null)} onChanged={() => void load()} />}
      <Confirm text={confirm?.text ?? null} onAnswer={(yes) => (yes && confirm?.then(), setConfirm(null))} />
    </div>
  );
}

function AskName({ title, label, value, then, onClose, onDone }: { title: string; label: string; value: string; then: (v: string) => Promise<unknown>; onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const ok = async () => {
    try {
      await then(v.trim());
      onClose();
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 420 }}>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <Field label={label}>
              <Input value={v} autoFocus onChange={(_, d) => setV(d.value)} onKeyDown={(e) => e.key === "Enter" && v.trim() && void ok()} />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={!v.trim()} onClick={() => void ok()}>
              {tl("OK")}
            </Button>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** Markdown around the selection of a textarea. */
function wrap(el: HTMLTextAreaElement, before: string, after = before, line = false): string {
  const { selectionStart: a, selectionEnd: b, value } = el;
  if (line) {
    const start = value.lastIndexOf("\n", a - 1) + 1;
    const out = value.slice(0, start) + before + value.slice(start);
    requestAnimationFrame(() => el.setSelectionRange(a + before.length, b + before.length));
    return out;
  }
  const out = value.slice(0, a) + before + value.slice(a, b) + after + value.slice(b);
  requestAnimationFrame(() => el.setSelectionRange(a + before.length, b + before.length));
  return out;
}

/**
 * A collaborative document of the server. Text is saved a moment after
 * typing stops; changes of others are picked up while nothing is pending.
 */
export function DocEditor({ api, account, entry, onClose }: { api: SitesApi; account: OnduraAccount; entry: DriveEntry; onClose: () => void }) {
  const s = useSiteStyles();
  const [text, setText] = useState<string | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [state, setState] = useState<"saved" | "saving" | "pending" | "error">("saved");
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState(true);
  const [side, setSide] = useState<"comments" | "history" | null>(null);
  const [revTick, setRevTick] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<string | null>(null);
  const revision = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const id = entry.doc ?? 0;

  const flush = useCallback(async () => {
    const content = pending.current;
    if (content === null) return;
    pending.current = null;
    setState("saving");
    try {
      revision.current = await api.setDoc(id, content);
      setRevTick((t) => t + 1);
      setState(pending.current === null ? "saved" : "pending");
    } catch (e) {
      pending.current ??= content;
      setState("error");
      setError(errorMessage(e));
    }
  }, [api, id]);

  useEffect(() => {
    let live = true;
    void api.doc(id).then(
      (d) => {
        if (!live) return;
        setText(d.content);
        setCanEdit(d.canWrite);
        revision.current = d.revision;
      },
      (e) => setError(errorMessage(e)),
    );
    // Changes of others, while nothing of ours waits.
    const poll = window.setInterval(() => {
      if (pending.current !== null) return;
      void api.doc(id).then(
        (d) => {
          if (pending.current !== null || d.revision === revision.current) return;
          revision.current = d.revision;
          setText(d.content);
          setRevTick((t) => t + 1);
        },
        () => {},
      );
    }, 4000);
    return () => {
      live = false;
      window.clearInterval(poll);
      window.clearTimeout(timer.current);
      void flush();
    };
  }, [api, id, flush]);

  const change = (v: string) => {
    setText(v);
    pending.current = v;
    setState("pending");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 1200);
  };
  const fmt = (before: string, after?: string, line = false) => {
    if (!area.current) return;
    change(wrap(area.current, before, after, line));
    area.current.focus();
  };
  const exportAs = async (format: "docx" | "md" | "html" | "txt") => {
    if (text === null) return;
    const { pickSaveFile, saveFile } = await import("../../lib/files");
    const base = entry.name.replace(/[\\/:*?"<>|]/g, "_");
    const names = { docx: "Word", md: "Markdown", html: "HTML", txt: tl("Text") };
    if (!isTauri) {
      await saveFile(null, base, { name: names.md, extensions: ["md"] }, text, "text/markdown");
      return;
    }
    await flush();
    const target = await pickSaveFile(base, { name: names[format], extensions: [format] });
    if (target) await api.exportDoc(id, format, target);
  };

  const status = { saved: tl("Gespeichert"), saving: tl("Wird gespeichert …"), pending: tl("Änderungen …"), error: tl("Nicht gespeichert") }[state];
  return (
    <div className={s.narrow} style={{ maxWidth: 1300, height: "100%" }}>
      <div className={s.row}>
        <Button appearance="subtle" icon={<ArrowLeft20Regular />} onClick={() => (void flush(), onClose())} aria-label={tl("Zurück")} />
        <FileIcon name={entry.name} doc />
        <Text size={500} weight="semibold" className={mergeClasses(s.grow, s.ellipsis)}>
          {entry.name}
        </Text>
        <Text size={200} className={s.muted}>
          {canEdit ? status : tl("Nur lesen")}
        </Text>
        <ToggleButton appearance="subtle" icon={<Comment20Regular />} checked={side === "comments"} onClick={() => setSide((x) => (x === "comments" ? null : "comments"))}>
          {tl("Kommentare")}
        </ToggleButton>
        <ToggleButton appearance="subtle" icon={<History20Regular />} checked={side === "history"} onClick={() => setSide((x) => (x === "history" ? null : "history"))}>
          {tl("Verlauf")}
        </ToggleButton>
        <Menu>
          <MenuTrigger>
            <Button appearance="subtle" icon={<ArrowDownload20Regular />} aria-label={tl("Herunterladen")} />
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem onClick={() => void exportAs("docx").catch((e) => setError(errorMessage(e)))}>{tl("Word-Dokument (.docx)")}</MenuItem>
              <MenuItem onClick={() => void exportAs("md").catch((e) => setError(errorMessage(e)))}>{tl("Markdown (.md)")}</MenuItem>
              <MenuItem onClick={() => void exportAs("html").catch((e) => setError(errorMessage(e)))}>{tl("Webseite (.html)")}</MenuItem>
              <MenuItem onClick={() => void exportAs("txt").catch((e) => setError(errorMessage(e)))}>{tl("Nur Text (.txt)")}</MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      </div>
      {error && (
        <MessageBar intent={state === "error" ? "error" : "warning"}>
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <div style={{ display: "contents" }} data-frame={text === null ? "" : "text"}>
        {text === null ? (
          <Spinner />
        ) : (
          <>
            {canEdit && (
              <div className={s.toolbar}>
                <Tooltip content={tl("Fett")} relationship="label">
                  <Button appearance="subtle" icon={<TextBold20Regular />} onClick={() => fmt("**")} />
                </Tooltip>
                <Tooltip content={tl("Kursiv")} relationship="label">
                  <Button appearance="subtle" icon={<TextItalic20Regular />} onClick={() => fmt("*")} />
                </Tooltip>
                <Tooltip content={tl("Überschrift")} relationship="label">
                  <Button appearance="subtle" icon={<TextHeader120Regular />} onClick={() => fmt("## ", "", true)} />
                </Tooltip>
                <Tooltip content={tl("Aufzählung")} relationship="label">
                  <Button appearance="subtle" icon={<TextBulletListLtr20Regular />} onClick={() => fmt("- ", "", true)} />
                </Tooltip>
                <Tooltip content={tl("Nummerierung")} relationship="label">
                  <Button appearance="subtle" icon={<TextNumberListLtr20Regular />} onClick={() => fmt("1. ", "", true)} />
                </Tooltip>
                <Tooltip content={tl("Aufgabe")} relationship="label">
                  <Button appearance="subtle" icon={<TaskListLtr20Regular />} onClick={() => fmt("- [ ] ", "", true)} />
                </Tooltip>
                <Tooltip content={tl("Zitat")} relationship="label">
                  <Button appearance="subtle" icon={<TextQuote20Regular />} onClick={() => fmt("> ", "", true)} />
                </Tooltip>
                <Tooltip content={tl("Code")} relationship="label">
                  <Button appearance="subtle" icon={<Code20Regular />} onClick={() => fmt("`")} />
                </Tooltip>
                <Tooltip content={tl("Link")} relationship="label">
                  <Button appearance="subtle" icon={<Link20Regular />} onClick={() => fmt("[", "](https://)")} />
                </Tooltip>
                <span className={s.grow} />
                <ToggleButton appearance="subtle" icon={<Eye20Regular />} checked={preview} onClick={() => setPreview((p) => !p)}>
                  {tl("Vorschau")}
                </ToggleButton>
              </div>
            )}
            <div style={{ display: "grid", gridTemplateColumns: [canEdit ? "1fr" : "", !canEdit || preview ? "1fr" : "", side ? "320px" : ""].filter(Boolean).join(" "), gap: 16, flex: 1, minHeight: 0 }}>
              {canEdit && (
                <textarea
                  ref={area}
                  className={s.textarea}
                  style={{ height: "100%", minHeight: 400, resize: "none", padding: 12, borderRadius: 8, border: "1px solid var(--colorNeutralStroke1)", background: "var(--colorNeutralBackground1)", color: "var(--colorNeutralForeground1)" }}
                  value={text}
                  onChange={(e) => change(e.target.value)}
                  spellCheck
                />
              )}
              {(!canEdit || preview) && (
                <div className={s.card} data-surface="card" style={{ overflowY: "auto", minHeight: 400 }}>
                  {text.trim() ? <Markdown text={text} account={account.key} server={account.server} /> : <Text className={s.muted}>{tl("Dieses Dokument ist leer.")}</Text>}
                </div>
              )}
              {side && (
                <div data-surface="side" data-frame={side} style={{ display: "grid", minWidth: 0, minHeight: 0 }}>
                  {side === "comments" && (
                    <CommentsPane
                      api={api}
                      docId={id}
                      me={account.email}
                      canEdit={canEdit}
                      revision={revTick}
                      account={account.key}
                      selection={() => {
                        const el = area.current;
                        if (!el || text === null) return null;
                        return { start: el.selectionStart, end: el.selectionEnd, quote: text.slice(el.selectionStart, el.selectionEnd) };
                      }}
                      onShow={(start, end) => {
                        const el = area.current;
                        if (!el) return;
                        el.focus();
                        el.setSelectionRange(start, end);
                      }}
                    />
                  )}
                  {side === "history" && (
                    <HistoryPane
                      api={api}
                      docId={id}
                      canEdit={canEdit}
                      revision={revTick}
                      account={account.key}
                      server={account.server}
                      onRestore={(content) => {
                        change(content);
                        void flush();
                      }}
                    />
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

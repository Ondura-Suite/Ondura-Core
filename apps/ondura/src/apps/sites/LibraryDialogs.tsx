// Dialogs of a document library: the recycle bin, the versions of a file
// and its sharing links.

import { useCallback, useEffect, useState } from "react";
import { Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Field, Input, Menu, MenuDivider, MenuItem, MenuList, MenuPopover, MenuTrigger, MessageBar, MessageBarBody, Option, Spinner, Text, Textarea } from "@fluentui/react-components";
import { ArrowDownload16Regular, ArrowUndo16Regular, Copy16Regular, Delete16Regular, Edit16Regular } from "@fluentui/react-icons";
import { errorMessage, isTauri } from "../../lib/api";
import { LOCALE, tl } from "../../lib/i18n";
import { formatSize } from "../../lib/cloud";
import { onduraBlob, type OnduraAccount } from "../../lib/ondura";
import type { DriveEntry, FileLabel, FolderPermissions, LibraryColumn, Role, SitesApi } from "./api";
import type { LibraryView } from "./libraryView";
import { Confirm, fmtDateTime, useSiteStyles } from "./ui";
import { RecipientInput } from "../mail/RecipientInput";
import { FileIcon } from "../../shell/fileIcon";
import { table } from "../../lib/table";
import { askUser } from "../../shell/confirm";

function Shell({ title, onClose, children, actions, wide }: { title: string; onClose: () => void; children: React.ReactNode; actions?: React.ReactNode; wide?: boolean }) {
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: wide ? 640 : 520, width: "100%" }}>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent data-list="rows" style={{ display: "flex", flexDirection: "column", gap: 10, maxHeight: "65vh", overflowY: "auto" }}>
            {children}
          </DialogContent>
          <DialogActions>
            {actions}
            <Button onClick={onClose}>{tl("Schließen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

const icon = (e: DriveEntry) => <FileIcon name={e.name} folder={e.kind === "folder"} doc={e.kind === "doc"} />;

/** The library's recycle bin: restore or delete for good. */
export function TrashDialog({ api, drive, writable, onClose, onChanged }: { api: SitesApi; drive: number; writable: boolean; onClose: () => void; onChanged: () => void }) {
  const s = useSiteStyles();
  const [items, setItems] = useState<DriveEntry[] | null>(null);
  const [days, setDays] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ text: string; then: () => void } | null>(null);
  const load = useCallback(
    () =>
      api.trash(drive).then(
        (r) => (setItems(r.items), setDays(r.binDays)),
        (e) => setError(errorMessage(e)),
      ),
    [api, drive],
  );
  useEffect(() => void load(), [load]);
  const run = (f: () => Promise<unknown>) =>
    f().then(
      () => (void load(), onChanged()),
      (e) => setError(errorMessage(e)),
    );
  return (
    <Shell
      title={tl("Papierkorb")}
      onClose={onClose}
      wide
      actions={
        writable &&
        !!items?.length && (
          <Button icon={<Delete16Regular />} onClick={() => setAsk({ text: tl("Alles im Papierkorb endgültig löschen?"), then: () => void run(() => api.emptyTrash(drive)) })}>
            {tl("Papierkorb leeren")}
          </Button>
        )
      }
    >
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {days > 0 && (
        <Text size={200} className={s.muted}>
          {tl("Gelöschte Elemente bleiben {0} Tage im Papierkorb.", days)}
        </Text>
      )}
      {!items && <Spinner size="small" />}
      {items?.length === 0 && <Text className={s.muted}>{tl("Der Papierkorb ist leer.")}</Text>}
      {items?.map((e) => (
        <div key={e.id} data-row={e.id} className={s.row} style={{ flexWrap: "nowrap" }}>
          {icon(e)}
          <span className={`${s.grow} ${s.ellipsis}`}>{e.name}</span>
          <Text size={200} className={s.muted}>
            {fmtDateTime(e.updated)}
          </Text>
          {writable && (
            <>
              <Button size="small" icon={<ArrowUndo16Regular />} onClick={() => void run(() => api.restore(e.id))}>
                {tl("Wiederherstellen")}
              </Button>
              <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Endgültig löschen")} onClick={() => setAsk({ text: tl("„{0}“ endgültig löschen? Das kann nicht rückgängig gemacht werden.", e.name), then: () => void run(() => api.purge(e.id)) })} />
            </>
          )}
        </div>
      ))}
      <Confirm text={ask?.text ?? null} onAnswer={(yes) => (yes && ask?.then(), setAsk(null))} />
    </Shell>
  );
}

/** Earlier versions of a file: download or restore. */
export function VersionsDialog({ api, entry, writable, onClose, onChanged }: { api: SitesApi; entry: DriveEntry; writable: boolean; onClose: () => void; onChanged: () => void }) {
  const s = useSiteStyles();
  const [list, setList] = useState<{ id: number; size: number; created: number; by: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api.versions(entry.id).then(setList, (e) => setError(errorMessage(e))), [api, entry.id]);
  useEffect(() => void load(), [load]);
  const download = async (v: { id: number }) => {
    const dot = entry.name.lastIndexOf(".");
    const name = dot > 0 ? `${entry.name.slice(0, dot)} (${tl("Version")} ${v.id})${entry.name.slice(dot)}` : entry.name;
    if (isTauri) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const target = await save({ defaultPath: name });
      if (!target) return;
      const { onduraDownloadTo } = await import("../../lib/ondura");
      await onduraDownloadTo(api.key, "/cloud/version/download", target, `version=${v.id}`);
    } else {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(await onduraBlob(api.key, "/cloud/version/download"));
      a.download = name;
      a.click();
    }
  };
  return (
    <Shell title={tl("Versionsverlauf von „{0}“", entry.name)} onClose={onClose} wide>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <div className={s.row}>
        <Text weight="semibold" className={s.grow}>
          {tl("Aktuelle Version")}
        </Text>
        <Text size={200} className={s.muted}>
          {fmtDateTime(entry.updated)} · {formatSize(entry.size)}
        </Text>
      </div>
      {!list && <Spinner size="small" />}
      {list?.length === 0 && <Text className={s.muted}>{tl("Keine früheren Versionen.")}</Text>}
      {list?.map((v) => (
        <div key={v.id} data-row={v.id} className={s.row} style={{ flexWrap: "nowrap" }}>
          <div className={s.grow}>
            <Text block>{fmtDateTime(v.created)}</Text>
            <Text size={200} className={s.muted}>
              {v.by} · {formatSize(v.size)}
            </Text>
          </div>
          <Button size="small" appearance="subtle" icon={<ArrowDownload16Regular />} aria-label={tl("Herunterladen")} onClick={() => void download(v).catch((e) => setError(errorMessage(e)))} />
          {writable && (
            <Button
              size="small"
              icon={<ArrowUndo16Regular />}
              onClick={() =>
                void api.restoreVersion(entry.id, v.id).then(
                  () => (void load(), onChanged()),
                  (e) => setError(errorMessage(e)),
                )
              }
            >
              {tl("Wiederherstellen")}
            </Button>
          )}
        </div>
      ))}
    </Shell>
  );
}

/** Sharing links of a file or folder (view or edit, expiry, password). */
export function ShareDialog({ api, account, entry, onClose }: { api: SitesApi; account: OnduraAccount; entry: DriveEntry; onClose: () => void }) {
  const s = useSiteStyles();
  const [links, setLinks] = useState<{ token: string; canWrite: boolean; created: number; expires: number | null; hasPassword: boolean }[] | null>(null);
  const [write, setWrite] = useState(false);
  const [days, setDays] = useState(0);
  const [password, setPassword] = useState("");
  const [usePassword, setUsePassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const load = useCallback(() => api.links(entry.id).then(setLinks, (e) => setError(errorMessage(e))), [api, entry.id]);
  useEffect(() => void load(), [load]);
  const url = (token: string) => `${account.server}/mail#s=${token}`;
  const copy = async (token: string) => {
    try {
      const { writeClipboardText } = await import("../../shell/contextMenu");
      await writeClipboardText(url(token));
      setCopied(token);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const EXPIRY: [number, string][] = [
    [0, tl("Kein Ablauf")],
    [7, tl("Läuft in 7 Tagen ab")],
    [30, tl("Läuft in 30 Tagen ab")],
    [90, tl("Läuft in 90 Tagen ab")],
  ];
  return (
    <Shell title={tl("„{0}“ freigeben", entry.name)} onClose={onClose} wide>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <div className={s.row}>
        <Dropdown value={write ? tl("Darf bearbeiten") : tl("Nur ansehen")} selectedOptions={[write ? "w" : "r"]} onOptionSelect={(_, d) => setWrite(d.optionValue === "w")} style={{ minWidth: 150 }}>
          <Option value="r">{tl("Nur ansehen")}</Option>
          <Option value="w">{tl("Darf bearbeiten")}</Option>
        </Dropdown>
        <Dropdown value={EXPIRY.find(([d]) => d === days)?.[1] ?? ""} selectedOptions={[String(days)]} onOptionSelect={(_, d) => setDays(Number(d.optionValue))} style={{ minWidth: 170 }}>
          {EXPIRY.map(([d, label]) => (
            <Option key={d} value={String(d)}>
              {label}
            </Option>
          ))}
        </Dropdown>
      </div>
      <Checkbox checked={usePassword} onChange={(_, d) => setUsePassword(!!d.checked)} label={tl("Kennwort festlegen")} />
      {usePassword && (
        <Field label={tl("Kennwort")}>
          <Input type="password" value={password} onChange={(_, d) => setPassword(d.value)} />
        </Field>
      )}
      <div>
        <Button
          appearance="primary"
          disabled={usePassword && !password}
          onClick={() =>
            void api.createLink(entry.id, write, days, usePassword ? password : "").then(
              (token) => (void load(), void copy(token)),
              (e) => setError(errorMessage(e)),
            )
          }
        >
          {tl("Link erstellen und kopieren")}
        </Button>
      </div>
      <Text weight="semibold">{tl("Vorhandene Links")}</Text>
      {!links && <Spinner size="tiny" />}
      {links?.length === 0 && <Text className={s.muted}>{tl("Noch keine Links.")}</Text>}
      {links?.map((l) => (
        <div key={l.token} data-row={l.token} className={s.row} style={{ flexWrap: "nowrap" }}>
          <div className={s.grow} style={{ minWidth: 0 }}>
            <Text block className={s.ellipsis}>
              {url(l.token)}
            </Text>
            <Text size={200} className={s.muted}>
              {l.canWrite ? tl("Darf bearbeiten") : tl("Nur ansehen")}
              {l.expires ? ` · ${tl("läuft ab am {0}", fmtDateTime(l.expires))}` : ""}
              {l.hasPassword ? ` · ${tl("mit Kennwort")}` : ""}
              {copied === l.token ? ` · ${tl("Kopiert")}` : ""}
            </Text>
          </div>
          <Button size="small" appearance="subtle" icon={<Copy16Regular />} aria-label={tl("Link kopieren")} onClick={() => void copy(l.token)} />
          <Menu>
            <MenuTrigger disableButtonEnhancement>
              <Button size="small" appearance="subtle" icon={<Edit16Regular />} aria-label={tl("Link ändern")} />
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                {(() => {
                  // The expiry starts again from now; what is not changed stays.
                  const keepDays = l.expires ? Math.max(1, Math.ceil((l.expires - Date.now() / 1000) / 86_400)) : 0;
                  const change = (write: boolean, d: number, pw?: string) => void api.updateLink(l.token, write, d, pw).then(load, (e) => setError(errorMessage(e)));
                  return (
                    <>
                      <MenuItem onClick={() => change(!l.canWrite, keepDays)}>{l.canWrite ? tl("Nur ansehen") : tl("Darf bearbeiten")}</MenuItem>
                      <MenuDivider />
                      {EXPIRY.map(([d, label]) => (
                        <MenuItem key={d} onClick={() => change(l.canWrite, d)}>
                          {label}
                        </MenuItem>
                      ))}
                      {l.hasPassword && (
                        <>
                          <MenuDivider />
                          <MenuItem onClick={() => change(l.canWrite, keepDays, "")}>{tl("Kennwort entfernen")}</MenuItem>
                        </>
                      )}
                    </>
                  );
                })()}
              </MenuList>
            </MenuPopover>
          </Menu>
          <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Link entfernen")} onClick={() => void api.revokeLink(l.token).then(load, (e) => setError(errorMessage(e)))} />
        </div>
      ))}
    </Shell>
  );
}

const ROLES: [Role, () => string][] = [
  ["owner", () => tl("Besitzer")],
  ["editor", () => tl("Bearbeiter")],
  ["viewer", () => tl("Leser")],
];

/** A folder's own permissions ("Stop inheriting permissions"). */
export function PermissionsDialog({ api, entry, onClose, onChanged }: { api: SitesApi; entry: DriveEntry; onClose: () => void; onChanged: () => void }) {
  const s = useSiteStyles();
  const [perm, setPerm] = useState<FolderPermissions | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("editor");
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api.permissions(entry.id).then(setPerm, (e) => setError(errorMessage(e))), [api, entry.id]);
  useEffect(() => void load(), [load]);
  const run = async (f: () => Promise<unknown>) => {
    try {
      await f();
      setError(null);
      await load();
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const label = (r: Role) => ROLES.find((x) => x[0] === r)?.[1]() ?? r;
  return (
    <Shell title={tl("Berechtigungen für „{0}“", entry.name)} onClose={onClose} wide>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {!perm && !error && <Spinner size="small" />}
      {perm && (
        <>
          <Text>
            {perm.restricted
              ? tl("Dieser Ordner hat eigene Berechtigungen: nur die Personen unten (und die Besitzer der Bibliothek) können ihn öffnen.")
              : perm.inheritsFrom
                ? tl("Dieser Ordner übernimmt die Berechtigungen von „{0}“.", perm.inheritsFrom.name)
                : tl("Dieser Ordner übernimmt die Berechtigungen der Bibliothek: alle Mitglieder der Website können ihn öffnen.")}
          </Text>
          {perm.canManage && (
            <div className={s.row}>
              {perm.restricted ? (
                <Button onClick={() => void run(() => api.setRestricted(entry.id, false))}>{tl("Berechtigungen wieder übernehmen")}</Button>
              ) : (
                <Button appearance="primary" onClick={() => void run(() => api.setRestricted(entry.id, true))}>
                  {tl("Eigene Berechtigungen vergeben")}
                </Button>
              )}
            </div>
          )}
          {perm.restricted && (
            <>
              {perm.canManage && (
                <div className={s.row}>
                  <RecipientInput single appearance="outline" value={email} placeholder={tl("Name oder E-Mail-Adresse")} onChange={setEmail} style={{ flex: 1, minWidth: 200 }} />
                  <Dropdown value={label(role)} selectedOptions={[role]} onOptionSelect={(_, d) => setRole(d.optionValue as Role)} style={{ minWidth: 130 }}>
                    {ROLES.map(([r, l]) => (
                      <Option key={r} value={r}>
                        {l()}
                      </Option>
                    ))}
                  </Dropdown>
                  <Button disabled={!email.trim()} onClick={() => void run(async () => (await api.setPermission(entry.id, email.trim(), role), setEmail("")))}>
                    {tl("Hinzufügen")}
                  </Button>
                </div>
              )}
              {perm.entries.length === 0 && <Text className={s.muted}>{tl("Noch niemand hat Zugriff auf diesen Ordner.")}</Text>}
              {perm.entries.map((m) => (
                <div key={m.id} data-row={m.id} className={s.row} style={{ flexWrap: "nowrap" }}>
                  <div className={`${s.railText} ${s.grow}`}>
                    <Text weight="semibold">{m.name || m.email}</Text>
                    <Text size={200} className={s.muted}>
                      {m.email}
                    </Text>
                  </div>
                  {perm.canManage ? (
                    <Dropdown size="small" value={label(m.role)} selectedOptions={[m.role]} onOptionSelect={(_, d) => void run(() => api.setPermission(entry.id, m.email, d.optionValue as Role))} style={{ minWidth: 120 }}>
                      {ROLES.map(([r, l]) => (
                        <Option key={r} value={r}>
                          {l()}
                        </Option>
                      ))}
                    </Dropdown>
                  ) : (
                    <Text className={s.muted}>{label(m.role)}</Text>
                  )}
                  {perm.canManage && <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Entfernen")} onClick={() => void run(() => api.removePermission(entry.id, m.id))} />}
                </div>
              ))}
            </>
          )}
        </>
      )}
    </Shell>
  );
}

/** Approve or reject a file waiting in a library that requires approval. */
export function ReviewDialog({ api, entry, onClose, onChanged }: { api: SitesApi; entry: DriveEntry; onClose: () => void; onChanged: () => void }) {
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const decide = async (approve: boolean) => {
    try {
      await api.review(entry.id, approve, note.trim());
      onChanged();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Shell
      title={tl("„{0}“ prüfen", entry.name)}
      onClose={onClose}
      actions={
        <>
          <Button appearance="primary" onClick={() => void decide(true)}>
            {tl("Genehmigen")}
          </Button>
          <Button onClick={() => void decide(false)}>{tl("Ablehnen")}</Button>
        </>
      }
    >
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <Text>{tl("Bis zur Genehmigung sehen Leser der Bibliothek die Datei nicht.")}</Text>
      <Field label={tl("Anmerkung (optional)")}>
        <Input value={note} onChange={(_, d) => setNote(d.value)} />
      </Field>
    </Shell>
  );
}

const KIND_NAMES: Record<LibraryColumn["kind"], () => string> = table({
  text: () => tl("Text"),
  number: () => tl("Zahl"),
  date: () => tl("Datum"),
  choice: () => tl("Auswahl"),
  yesno: () => tl("Ja/Nein"),
});

/** A metadata value as shown in the file list. */
export function fieldText(c: LibraryColumn, v: string | undefined): string {
  if (!v) return "";
  if (c.kind === "yesno") return v === "1" ? tl("Ja") : tl("Nein");
  if (c.kind === "date" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(`${v}T12:00:00`).toLocaleDateString(LOCALE, { dateStyle: "medium" });
  if (c.kind === "number" && !isNaN(Number(v))) return Number(v).toLocaleString(LOCALE);
  return v;
}

/** Library settings for its owners: changes need approval, and the metadata columns. */
export function LibrarySettingsDialog({ api, drive, columns, requireApproval, onClose, onChanged }: { api: SitesApi; drive: number; columns: LibraryColumn[]; requireApproval: boolean; onClose: () => void; onChanged: () => void }) {
  const s = useSiteStyles();
  const [error, setError] = useState<string | null>(null);
  const [approval, setApproval] = useState(requireApproval);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<LibraryColumn["kind"]>("text");
  const [choices, setChoices] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await f();
      setError(null);
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const list = choices
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>{tl("Bibliothekseinstellungen")}</DialogTitle>
          <DialogContent data-list="columns" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <Checkbox
              checked={approval}
              disabled={busy}
              label={tl("Neue und geänderte Dateien brauchen die Genehmigung eines Besitzers")}
              onChange={(_, d) => {
                setApproval(!!d.checked);
                void run(() => api.librarySettings(drive, !!d.checked));
              }}
            />
            <Text weight="semibold">{tl("Spalten")}</Text>
            <Text size={200} className={s.muted}>
              {tl("Eigene Spalten für alle Dateien der Bibliothek, z. B. Kunde, Status oder Ablaufdatum.")}
            </Text>
            {columns.map((c) => (
              <div key={c.id} data-row={c.id} className={s.row}>
                <Text style={{ flex: 1 }}>
                  {c.name} <span className={s.muted}>· {KIND_NAMES[c.kind]?.() ?? c.kind}</span>
                </Text>
                <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Spalte löschen")} disabled={busy} onClick={() => void askUser(tl("Die Spalte „{0}“ mit allen ihren Werten löschen?", c.name)).then((yes) => (yes ? run(() => api.deleteColumn(drive, c.id)) : undefined))} />
              </div>
            ))}
            <div className={s.row} style={{ alignItems: "flex-end" }}>
              <Field label={tl("Neue Spalte")} style={{ flex: 1 }}>
                <Input value={name} maxLength={64} onChange={(_, d) => setName(d.value)} />
              </Field>
              <Field label={tl("Typ")}>
                <Dropdown value={KIND_NAMES[kind]()} selectedOptions={[kind]} onOptionSelect={(_, d) => setKind(d.optionValue as LibraryColumn["kind"])} style={{ minWidth: 130 }}>
                  {(Object.keys(KIND_NAMES) as LibraryColumn["kind"][]).map((k) => (
                    <Option key={k} value={k}>
                      {KIND_NAMES[k]()}
                    </Option>
                  ))}
                </Dropdown>
              </Field>
            </div>
            {kind === "choice" && (
              <Field label={tl("Auswahlwerte, einer pro Zeile")} data-surface="bar">
                <Textarea rows={3} value={choices} onChange={(_, d) => setChoices(d.value)} />
              </Field>
            )}
            <Button
              style={{ alignSelf: "flex-start" }}
              disabled={busy || !name.trim() || (kind === "choice" && !list.length)}
              onClick={() =>
                void run(async () => {
                  await api.addColumn(drive, name.trim(), kind, kind === "choice" ? list : []);
                  setName("");
                  setChoices("");
                })
              }
            >
              {tl("Spalte hinzufügen")}
            </Button>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onClose}>
              {tl("Schließen")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** Properties of a file or folder: the library's metadata and the sensitivity label. */
export function PropertiesDialog({ api, entry, columns, onClose, onChanged }: { api: SitesApi; entry: DriveEntry; columns: LibraryColumn[]; onClose: () => void; onChanged: () => void }) {
  const s = useSiteStyles();
  const [values, setValues] = useState<Record<string, string>>({ ...(entry.fields ?? {}) });
  const [labels, setLabels] = useState<FileLabel[]>([]);
  const [label, setLabel] = useState<number | null>(entry.label?.id ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void api.labels().then(setLabels, () => setLabels([])), [api]);
  const save = async () => {
    setBusy(true);
    try {
      for (const c of columns) {
        const before = entry.fields?.[String(c.id)] ?? "";
        const after = (values[String(c.id)] ?? "").trim();
        if (before !== after) await api.setField(entry.id, c.id, after);
      }
      if ((entry.label?.id ?? null) !== label) await api.setLabel(entry.id, label);
      onChanged();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const set = (c: LibraryColumn, v: string) => setValues((x) => ({ ...x, [String(c.id)]: v }));
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <DialogBody>
          <DialogTitle>{tl("Eigenschaften – {0}", entry.name)}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {columns.map((c) => {
              const v = values[String(c.id)] ?? "";
              return (
                <Field key={c.id} label={c.name}>
                  {c.kind === "choice" ? (
                    <Dropdown value={v} selectedOptions={v ? [v] : []} placeholder={tl("Keine Angabe")} onOptionSelect={(_, d) => set(c, d.optionValue ?? "")}>
                      <Option value="">{tl("Keine Angabe")}</Option>
                      {c.choices.map((o) => (
                        <Option key={o} value={o}>
                          {o}
                        </Option>
                      ))}
                    </Dropdown>
                  ) : c.kind === "yesno" ? (
                    <Checkbox checked={v === "1"} label={c.name} onChange={(_, d) => set(c, d.checked ? "1" : "0")} />
                  ) : (
                    <Input type={c.kind === "date" ? "date" : "text"} inputMode={c.kind === "number" ? "decimal" : undefined} value={v} onChange={(_, d) => set(c, d.value)} />
                  )}
                </Field>
              );
            })}
            {!columns.length && (
              <Text size={200} className={s.muted}>
                {tl("Diese Bibliothek hat keine eigenen Spalten.")}
              </Text>
            )}
            {labels.length > 0 && (
              <Field label={tl("Vertraulichkeit")} hint={labels.find((l) => l.id === label)?.description}>
                <Dropdown value={labels.find((l) => l.id === label)?.name ?? tl("Keine Bezeichnung")} selectedOptions={[String(label ?? "")]} onOptionSelect={(_, d) => setLabel(d.optionValue ? Number(d.optionValue) : null)}>
                  <Option value="">{tl("Keine Bezeichnung")}</Option>
                  {labels.map((l) => (
                    <Option key={l.id} value={String(l.id)} text={l.name}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <span style={{ width: 10, height: 10, borderRadius: 5, background: l.color || "#888" }} />
                        {l.name}
                      </span>
                    </Option>
                  ))}
                </Dropdown>
              </Field>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" disabled={busy} onClick={() => void save()}>
              {tl("Speichern")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** Saves what the library shows as a view: replaces `current` (a view the caller may change) or makes a new one. */
export function SaveViewDialog({ current, canShare, onSave, onClose }: { current: LibraryView | null; canShare: boolean; onSave: (v: { id?: number; name: string; shared: boolean; isDefault: boolean }) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(current?.name ?? "");
  const [shared, setShared] = useState(current?.shared ?? false);
  const [isDefault, setIsDefault] = useState(current?.isDefault ?? false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The same name replaces the open view; another makes a new one.
  const replaces = !!current && name.trim() === current.name;
  const save = async () => {
    setBusy(true);
    try {
      await onSave({ id: replaces ? current!.id : undefined, name: name.trim(), shared: shared || isDefault, isDefault });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 420 }}>
        <DialogBody>
          <DialogTitle>{tl("Ansicht speichern")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Text size={200}>{tl("Sortierung, Filter und Spalten werden unter diesem Namen gespeichert.")}</Text>
            <Field label={tl("Name")} required hint={replaces ? tl("Ersetzt die geöffnete Ansicht.") : undefined}>
              <Input value={name} autoFocus onChange={(_, d) => setName(d.value)} onKeyDown={(e) => e.key === "Enter" && name.trim() && void save()} />
            </Field>
            {canShare && (
              <>
                <Checkbox checked={shared || isDefault} disabled={isDefault} label={tl("Für alle in der Bibliothek anzeigen")} onChange={(_, d) => setShared(!!d.checked)} />
                <Checkbox checked={isDefault} label={tl("Als Standardansicht der Bibliothek")} onChange={(_, d) => setIsDefault(!!d.checked)} />
              </>
            )}
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={busy || !name.trim()} onClick={() => void save()}>
              {tl("Speichern")}
            </Button>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

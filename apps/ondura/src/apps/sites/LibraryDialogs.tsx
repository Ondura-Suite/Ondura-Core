// Dialogs of a document library: the recycle bin, the versions of a file
// and its sharing links (like OneDrive/SharePoint).

import { useCallback, useEffect, useState } from "react";
import { Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Field, Input, MessageBar, MessageBarBody, Option, Spinner, Text } from "@fluentui/react-components";
import { ArrowDownload16Regular, ArrowUndo16Regular, Copy16Regular, Delete16Regular, DocumentText20Regular, Document20Regular, Folder20Filled } from "@fluentui/react-icons";
import { errorMessage, isTauri } from "../../lib/api";
import { tl } from "../../lib/i18n";
import { formatSize } from "../../lib/cloud";
import { onduraBlob, type OnduraAccount } from "../../lib/ondura";
import type { DriveEntry, SitesApi } from "./api";
import { Confirm, fmtDateTime, useSiteStyles } from "./ui";

function Shell({ title, onClose, children, actions, wide }: { title: string; onClose: () => void; children: React.ReactNode; actions?: React.ReactNode; wide?: boolean }) {
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: wide ? 640 : 520, width: "100%" }}>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10, maxHeight: "65vh", overflowY: "auto" }}>{children}</DialogContent>
          <DialogActions>
            {actions}
            <Button onClick={onClose}>{tl("Schließen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

const icon = (e: DriveEntry) => (e.kind === "folder" ? <Folder20Filled style={{ color: "#c19c00" }} /> : e.kind === "doc" ? <DocumentText20Regular style={{ color: "#0f6cbd" }} /> : <Document20Regular />);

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
        <div key={e.id} className={s.row} style={{ flexWrap: "nowrap" }}>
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
        <div key={v.id} className={s.row} style={{ flexWrap: "nowrap" }}>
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
        <div key={l.token} className={s.row} style={{ flexWrap: "nowrap" }}>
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
          <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Link entfernen")} onClick={() => void api.revokeLink(l.token).then(load, (e) => setError(errorMessage(e)))} />
        </div>
      ))}
    </Shell>
  );
}

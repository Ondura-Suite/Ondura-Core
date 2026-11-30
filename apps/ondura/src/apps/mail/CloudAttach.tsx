// "Attach › Cloud files": a file of OneDrive, SharePoint or the Ondura
// Server attached as a copy or shared as a link, like Outlook's
// "Browse cloud locations" ("Share link" / "Attach as copy").

import { useEffect, useState } from "react";
import { Breadcrumb, BreadcrumbButton, BreadcrumbDivider, BreadcrumbItem, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Input, MessageBar, MessageBarBody, Option, Spinner, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { Document20Regular, Folder20Filled, Search20Regular } from "@fluentui/react-icons";
import { cloud, formatSize, type CloudAccount, type CloudEntry, type DriveInfo } from "../../lib/cloud";
import { errorMessage } from "../../lib/api";
import { LOCALE, tl } from "../../lib/i18n";

const useStyles = makeStyles({
  surface: { width: "680px", maxWidth: "95vw" },
  bar: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" },
  list: { height: "340px", overflowY: "auto", border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: tokens.borderRadiusMedium, marginTop: "8px" },
  row: { display: "flex", alignItems: "center", gap: "10px", padding: "6px 10px", cursor: "pointer", borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover } },
  picked: { backgroundColor: tokens.colorBrandBackground2, ":hover": { backgroundColor: tokens.colorBrandBackground2Hover } },
  name: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, whiteSpace: "nowrap" },
});

export function CloudAttachDialog({ onClose, onAttach, onLink }: { onClose: () => void; onAttach: (name: string, localPath: string) => void; onLink: (name: string, url: string) => void }) {
  const s = useStyles();
  const [accounts, setAccounts] = useState<CloudAccount[] | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [drive, setDrive] = useState<string | null>(null);
  const [trail, setTrail] = useState<{ id: string; name: string }[]>([]);
  const [items, setItems] = useState<CloudEntry[] | null>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<CloudEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void cloud.accounts().then(
      (list) => {
        setAccounts(list);
        setKey((list.find((a) => a.ondura) ?? list[0])?.key ?? null);
      },
      (e) => setError(errorMessage(e)),
    );
  }, []);
  useEffect(() => {
    if (!key) return;
    setDrives([]);
    setDrive(null);
    void cloud.locations(key).then(
      (d) => (setDrives(d), setDrive(d[0]?.id ?? null)),
      (e) => setError(errorMessage(e)),
    );
  }, [key]);
  useEffect(() => setTrail([]), [drive]);
  const folder = trail.at(-1)?.id ?? null;
  const search = query.trim();
  useEffect(() => {
    if (!key || !drive) return;
    let live = true;
    setItems(null);
    setPicked(null);
    const load = search.length >= 2 ? cloud.search(key, search) : cloud.list(key, drive, folder);
    const t = setTimeout(
      () =>
        void load.then(
          (l) => live && setItems([...l].sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, LOCALE))),
          (e) => live && (setError(errorMessage(e)), setItems([])),
        ),
      search ? 300 : 0,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key, drive, folder, search]);

  const run = async (f: (e: CloudEntry & { path: string }) => Promise<void>) => {
    if (!picked?.path) return;
    setBusy(true);
    setError(null);
    try {
      await f(picked as CloudEntry & { path: string });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const account = accounts?.find((a) => a.key === key);
  const driveName = (d: DriveInfo) => (d.site ? `${d.site} – ${d.name}` : d.name);

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface className={s.surface}>
        <DialogBody>
          <DialogTitle>{tl("Cloud-Dateien anfügen")}</DialogTitle>
          <DialogContent>
            {error && (
              <MessageBar intent="error" style={{ marginBottom: 8 }}>
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {accounts?.length === 0 ? (
              <Text>{tl("Melden Sie sich mit einem Ondura- oder Microsoft-Konto an (Datei › Konto in den Office-Apps), um Dateien aus der Cloud anzufügen.")}</Text>
            ) : (
              <>
                <div className={s.bar}>
                  {accounts && accounts.length > 1 && (
                    <Dropdown value={account?.email ?? ""} selectedOptions={key ? [key] : []} onOptionSelect={(_, d) => setKey(d.optionValue ?? null)} style={{ minWidth: 200 }} aria-label={tl("Konto")}>
                      {accounts.map((a) => (
                        <Option key={a.key} value={a.key}>
                          {a.email}
                        </Option>
                      ))}
                    </Dropdown>
                  )}
                  {drives.length > 1 && (
                    <Dropdown value={drives.find((d) => d.id === drive) ? driveName(drives.find((d) => d.id === drive)!) : ""} selectedOptions={drive ? [drive] : []} onOptionSelect={(_, d) => setDrive(d.optionValue ?? null)} style={{ minWidth: 200 }} aria-label={tl("Ort")}>
                      {drives.map((d) => (
                        <Option key={d.id} value={d.id}>
                          {driveName(d)}
                        </Option>
                      ))}
                    </Dropdown>
                  )}
                  <Input contentBefore={<Search20Regular />} placeholder={tl("Suchen")} value={query} onChange={(_, d) => setQuery(d.value)} style={{ flex: 1, minWidth: 160 }} />
                </div>
                {!search && (
                  <Breadcrumb size="small" style={{ marginTop: 6 }}>
                    <BreadcrumbItem>
                      <BreadcrumbButton current={!trail.length} onClick={() => setTrail([])}>
                        {drives.find((d) => d.id === drive)?.name ?? tl("Dateien")}
                      </BreadcrumbButton>
                    </BreadcrumbItem>
                    {trail.map((t, i) => (
                      <span key={t.id} style={{ display: "contents" }}>
                        <BreadcrumbDivider />
                        <BreadcrumbItem>
                          <BreadcrumbButton current={i === trail.length - 1} onClick={() => setTrail(trail.slice(0, i + 1))}>
                            {t.name}
                          </BreadcrumbButton>
                        </BreadcrumbItem>
                      </span>
                    ))}
                  </Breadcrumb>
                )}
                <div className={s.list} role="listbox" aria-label={tl("Dateien")}>
                  {!items && <Spinner size="small" style={{ margin: 24 }} />}
                  {items?.length === 0 && <Text style={{ display: "block", padding: 16, color: tokens.colorNeutralForeground3 }}>{search ? tl("Keine Treffer.") : tl("Dieser Ordner ist leer.")}</Text>}
                  {items?.map((e) => (
                    <div
                      key={e.id}
                      role="option"
                      aria-selected={picked?.id === e.id}
                      className={mergeClasses(s.row, picked?.id === e.id && s.picked)}
                      onClick={() => (e.folder ? (setQuery(""), setTrail(search ? [{ id: e.id, name: e.name }] : [...trail, { id: e.id, name: e.name }])) : setPicked(e))}
                      onDoubleClick={() => !e.folder && e.path && void run(async (f) => onAttach(f.name, await cloud.copy(f.path)))}
                    >
                      {e.folder ? <Folder20Filled color="#dcb35c" /> : <Document20Regular />}
                      <span className={s.name}>{e.name}</span>
                      {!e.folder && <span className={s.muted}>{formatSize(e.size)}</span>}
                      {e.modified && <span className={s.muted}>{new Date(e.modified).toLocaleDateString(LOCALE)}</span>}
                    </div>
                  ))}
                </div>
              </>
            )}
          </DialogContent>
          <DialogActions style={{ whiteSpace: "nowrap" }}>
            {busy && <Spinner size="tiny" />}
            <Button disabled={!picked?.path || busy} onClick={() => void run(async (f) => onLink(f.name, await cloud.share(f.path, false, false)))}>
              {tl("Link teilen")}
            </Button>
            <Button appearance="primary" disabled={!picked?.path || busy} onClick={() => void run(async (f) => onAttach(f.name, await cloud.copy(f.path)))}>
              {tl("Als Kopie anfügen")}
            </Button>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

// OneDrive / SharePoint in the backstage of the office apps: places to open
// from and save to, the Office account page, sharing, and AutoSave for
// cloud documents.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { onduraSignIn, onduraSignInBrowser } from "../lib/ondura";
import { CLOUD_SCHEME, isOnduraPath } from "../lib/cloud";
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Option,
  Radio,
  RadioGroup,
  Spinner,
  Switch,
  Text,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  Add20Regular,
  ArrowUp20Regular,
  ChevronRight12Regular,
  Clock24Regular,
  Cloud24Regular,
  CloudCheckmark20Regular,
  CloudArrowUp20Regular,
  CloudDismiss20Regular,
  Desktop24Regular,
  FolderAdd20Regular,
  Globe24Regular,
  Link20Regular,
  PeopleTeam24Regular,
  Search20Regular,
  SignOut20Regular,
  Globe20Regular,
} from "@fluentui/react-icons";
import { accountsChanged, cloud, formatSize, microsoftAllowed, signOutLabel, isCloudPath, isSharedDoc, openSharedDoc, type CloudAccount, type CloudEntry, type CloudVersion, type DriveInfo } from "../lib/cloud";
import { FORMATS, extOf, type OfficeApp } from "../lib/office";
import { api, errorMessage, isTauri } from "../lib/api";
import { invoke } from "@tauri-apps/api/core";
import { tl, LOCALE } from "../lib/i18n";
import { writeClipboardText } from "./contextMenu";
import { AccountAvatar } from "./accountAvatar";
import { FileIcon } from "./fileIcon";

const useStyles = makeStyles({
  root: { display: "grid", gridTemplateColumns: "260px 1fr", gap: "20px", minHeight: 0, flex: 1 },
  places: { display: "flex", flexDirection: "column", gap: "2px", borderRight: `1px solid ${tokens.colorNeutralStroke2}`, paddingRight: "12px", overflowY: "auto" },
  place: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: "24px 1fr",
    gap: "10px",
    alignItems: "center",
    padding: "8px 10px",
    border: "none",
    background: "transparent",
    borderRadius: tokens.borderRadiusMedium,
    textAlign: "left",
    font: "inherit",
    color: tokens.colorNeutralForeground1,
    cursor: "pointer",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  // The pane behind the open place glides there (motion.ts).
  placeActive: { fontWeight: tokens.fontWeightSemibold, ":hover": { backgroundColor: "transparent" }, "::after": { content: '""', position: "absolute", inset: 0, zIndex: -1, borderRadius: "inherit", backgroundColor: tokens.colorNeutralBackground1Selected } },
  placeSub: { display: "block", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, fontWeight: tokens.fontWeightRegular, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  group: { marginTop: "12px", marginBottom: "2px", paddingLeft: "10px", fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, fontWeight: tokens.fontWeightSemibold },
  main: { display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, gap: "10px" },
  crumbs: { display: "flex", alignItems: "center", gap: "4px", flexWrap: "wrap", minHeight: "32px" },
  crumb: { border: "none", background: "transparent", font: "inherit", color: tokens.colorBrandForeground1, cursor: "pointer", padding: "2px 4px", borderRadius: tokens.borderRadiusSmall, ":hover": { textDecoration: "underline" } },
  crumbLast: { color: tokens.colorNeutralForeground1, fontWeight: tokens.fontWeightSemibold, cursor: "default", ":hover": { textDecoration: "none" } },
  list: { flex: 1, overflowY: "auto", display: "flex", flexDirection: "column" },
  row: {
    display: "grid",
    gridTemplateColumns: "28px minmax(0, 1fr) 160px 90px",
    gap: "12px",
    alignItems: "center",
    padding: "7px 10px",
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  rowDisabled: { opacity: 0.45, cursor: "default" },
  head: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, cursor: "default", ":hover": { backgroundColor: "transparent" } },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  saveBar: { display: "flex", gap: "8px", alignItems: "flex-end", flexWrap: "wrap", paddingTop: "8px", borderTop: `1px solid ${tokens.colorNeutralStroke2}` },
  toolbar: { display: "flex", gap: "8px", alignItems: "center" },
  empty: { padding: "40px 16px", textAlign: "center", color: tokens.colorNeutralForeground3 },
  card: { display: "grid", gridTemplateColumns: "40px 1fr auto", gap: "12px", alignItems: "center", padding: "12px 14px", border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: tokens.borderRadiusLarge, maxWidth: "560px" },
  titleBox: { display: "inline-flex", alignItems: "center", gap: "10px" },
  titleState: { display: "inline-flex", alignItems: "center", gap: "4px", color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
});

type Place =
  | { kind: "recent" }
  | { kind: "pc" }
  | { kind: "drive"; account: CloudAccount; drive: DriveInfo }
  | { kind: "shared"; account: CloudAccount };

interface Crumb {
  id: string | null;
  name: string;
}

const matchesApp = (app: OfficeApp, name: string) => {
  const f = FORMATS[app];
  const e = extOf(name);
  return e === f.ext || e === f.odf.ext || (app === "sheets" && e === "xlsm");
};

const dateText = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(LOCALE, { day: "2-digit", month: "2-digit", year: "numeric" }) : "");

/** Sign-in dialog for OneDrive (work/school or personal account). */
/**
 * Sign-in for files and the suite: the Ondura account first (the primary
 * account, address and password of an Ondura Server), a Microsoft account
 * (OneDrive, SharePoint; sign-in in the browser) besides.
 */
export function CloudSignInDialog({
  open,
  onClose,
  onSignedIn,
  initial = "ondura",
  again,
}: {
  open: boolean;
  onClose: () => void;
  onSignedIn: (a: CloudAccount) => void;
  initial?: "ondura" | "work" | "personal";
  /** Signing in again to this Ondura account (its sign-in was refused): address and server are filled in. */
  again?: { email: string; server: string } | null;
}) {
  // Apps without Microsoft support offer the Ondura account only.
  const onduraOnly = !microsoftAllowed() || !!again;
  const [kind, setKind] = useState<"ondura" | "work" | "personal">(onduraOnly ? "ondura" : initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [server, setServer] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  useEffect(() => {
    if (open) {
      setError(null);
      setKind(onduraOnly ? "ondura" : initial);
      setPassword("");
      if (again) {
        setEmail(again.email);
        setServer(again.server.replace(/^https:\/\//, ""));
      }
    }
  }, [open, initial, onduraOnly, again]);
  const ondura = kind === "ondura";
  const [browser, setBrowser] = useState(false);
  const signInBrowser = async () => {
    setBusy(true);
    setBrowser(true);
    setError(null);
    try {
      const a = await onduraSignInBrowser(server, email);
      onSignedIn({ key: a.key, email: a.email, name: a.name, personal: false, fromMail: false, ondura: true });
      accountsChanged();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      setBrowser(false);
    }
  };
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (ondura) {
        const a = await onduraSignIn(server, email, password);
        onSignedIn({ key: a.key, email: a.email, name: a.name, personal: false, fromMail: false, ondura: true });
      } else onSignedIn(await cloud.signIn(kind === "personal"));
      accountsChanged();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogBody>
            <DialogTitle>{onduraOnly ? tl("Mit Ondura-Konto anmelden") : tl("Anmelden")}</DialogTitle>
            <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {!onduraOnly && (
                <RadioGroup value={kind} onChange={(_, d) => setKind(d.value as "ondura" | "work" | "personal")}>
                  <Radio value="ondura" label={tl("Ondura-Konto (Ondura Server: Mail, Dateien, Meet)")} />
                  <Radio value="work" label={tl("Microsoft: Geschäfts-, Schul- oder Unikonto (OneDrive for Business, SharePoint)")} />
                  <Radio value="personal" label={tl("Microsoft: privates Konto (OneDrive, Outlook.com, Hotmail)")} />
                </RadioGroup>
              )}
              {ondura ? (
                <>
                  <Field label={tl("E-Mail-Adresse")} required>
                    <Input type="email" value={email} onChange={(_, d) => setEmail(d.value)} autoFocus autoComplete="username" />
                  </Field>
                  <Field label={tl("Passwort")} required hint={tl("Mit Bestätigung in zwei Schritten: ein App-Kennwort aus den Einstellungen der Ondura-Web-App.")}>
                    <Input type="password" value={password} onChange={(_, d) => setPassword(d.value)} autoComplete="current-password" />
                  </Field>
                  <Field label={tl("Server")} hint={tl("Leer lassen: Ondura sucht den Server zur Adresse.")}>
                    <Input value={server} onChange={(_, d) => setServer(d.value)} placeholder="mail.example.com" />
                  </Field>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Button type="button" disabled={busy || (!email.includes("@") && !server.trim())} onClick={() => void signInBrowser()}>
                      {tl("Im Browser anmelden")}
                    </Button>
                    <Text size={200} style={{ color: "var(--colorNeutralForeground3)" }}>
                      {browser ? tl("Bitte die Anmeldung im Browser abschließen …") : tl("Für Single Sign-on und zweistufige Anmeldung – ohne App-Kennwort.")}
                    </Text>
                  </div>
                </>
              ) : (
                <Text block>{tl("Melden Sie sich bei Microsoft an, um Dateien in OneDrive und SharePoint zu öffnen und zu speichern. Die Anmeldung öffnet sich im Browser.")}</Text>
              )}
              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
            </DialogContent>
            <DialogActions>
              <Button onClick={onClose} disabled={busy}>{tl("Abbrechen")}</Button>
              <Button appearance="primary" type="submit" disabled={busy || (ondura && (!email.includes("@") || !password))}>
                {busy ? <Spinner size="tiny" label={ondura ? tl("Anmelden…") : tl("Warte auf Anmeldung…")} /> : tl("Anmelden")}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

function useCloudAccounts() {
  const [accounts, setAccounts] = useState<CloudAccount[] | null>(null);
  const [drives, setDrives] = useState<Record<string, DriveInfo[]>>({});
  const reload = useCallback(async () => {
    const list = await cloud.accounts().catch(() => []);
    setAccounts(list);
    for (const a of list) {
      cloud.locations(a.key).then(
        (d) => setDrives((m) => ({ ...m, [a.key]: d })),
        () => setDrives((m) => ({ ...m, [a.key]: [] })),
      );
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { accounts, drives, reload };
}

export interface CloudPlacesProps {
  app: OfficeApp;
  color: string;
  mode: "open" | "save";
  /** Recently used files (this PC and cloud). */
  recent?: React.ReactNode;
  onBrowseLocal: () => void;
  onOpen?: (path: string) => void;
  /** Save to a cloud path; rejects with a message on failure. */
  onSave?: (path: string) => Promise<void>;
  suggestedName?: string;
  /** Extension of the open file (preselects the format). */
  currentExt?: string;
}

/** Places of the backstage: recent, OneDrive/SharePoint, this PC. */
export function CloudPlaces(p: CloudPlacesProps) {
  const s = useStyles();
  const { accounts, drives, reload } = useCloudAccounts();
  const [place, setPlace] = useState<Place>(p.mode === "open" ? { kind: "recent" } : { kind: "pc" });
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);
  const [items, setItems] = useState<CloudEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [signIn, setSignIn] = useState(false);
  const f = FORMATS[p.app];
  const [fileName, setFileName] = useState(p.suggestedName || f.label);
  const [ext, setExt] = useState(p.currentExt === f.odf.ext ? f.odf.ext : f.ext);
  const [saving, setSaving] = useState(false);
  const [overwrite, setOverwrite] = useState<string | null>(null);
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const loadId = useRef(0);

  // Save mode starts in the first OneDrive.
  useEffect(() => {
    if (p.mode !== "save" || place.kind !== "pc" || !accounts?.length) return;
    const a = accounts[0];
    const d = drives[a.key]?.[0];
    if (d) setPlace({ kind: "drive", account: a, drive: d });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts, drives]);

  const folderId = crumbs.length ? crumbs[crumbs.length - 1].id : null;
  const load = useCallback(async () => {
    const id = ++loadId.current;
    setError(null);
    setItems(null);
    try {
      let list: CloudEntry[] = [];
      if (place.kind === "drive") list = query.trim() && (place.drive.name === "OneDrive" || (place.account.ondura && !place.drive.site)) ? await cloud.search(place.account.key, query.trim()) : await cloud.list(place.account.key, place.drive.id, folderId);
      else if (place.kind === "shared") list = await cloud.shared(place.account.key);
      if (id === loadId.current) setItems(list);
    } catch (e) {
      if (id === loadId.current) {
        setItems([]);
        setError(errorMessage(e));
      }
    }
  }, [place, folderId, query]);

  useEffect(() => {
    if (place.kind === "drive" || place.kind === "shared") void load();
  }, [load, place.kind]);

  const go = (pl: Place) => {
    setPlace(pl);
    setCrumbs(pl.kind === "drive" ? [{ id: null, name: pl.drive.site ? `${pl.drive.site} › ${pl.drive.name}` : pl.drive.name }] : []);
    setQuery("");
  };
  useEffect(() => {
    if (place.kind === "drive" && crumbs.length === 0) setCrumbs([{ id: null, name: place.drive.site ? `${place.drive.site} › ${place.drive.name}` : place.drive.name }]);
  }, [place, crumbs.length]);

  // Shared documents of the Ondura Server open in Ondura Sites (from Text).
  const shown = useMemo(() => (items ?? []).filter((e) => e.folder || (isSharedDoc(e) ? p.app === "text" && p.mode === "open" : matchesApp(p.app, e.name))), [items, p.app, p.mode]);

  const save = async (replace = false) => {
    if (place.kind !== "drive" || !p.onSave) return;
    const name = `${fileName.trim().replace(/[\\/:*?"<>|]/g, "_") || f.label}.${ext}`;
    setSaving(true);
    setError(null);
    try {
      const path = await cloud.reserve(place.account.key, place.drive.id, folderId, name, replace);
      await p.onSave(path);
    } catch (e) {
      const msg = errorMessage(e);
      if (msg === "exists") setOverwrite(name);
      else setError(msg);
    } finally {
      setSaving(false);
    }
  };

  const placeButton = (pl: Place, icon: React.ReactNode, label: string, sub?: string) => {
    const active =
      pl.kind === place.kind &&
      (pl.kind !== "drive" || (place.kind === "drive" && place.drive.id === pl.drive.id && place.account.key === pl.account.key)) &&
      (pl.kind !== "shared" || (place.kind === "shared" && place.account.key === pl.account.key));
    return (
      <button className={mergeClasses(s.place, active && s.placeActive)} data-on={active || undefined} onClick={() => go(pl)}>
        {icon}
        <span style={{ minWidth: 0 }}>
          {label}
          {sub && <span className={s.placeSub}>{sub}</span>}
        </span>
      </button>
    );
  };

  return (
    <div className={s.root}>
      <nav className={s.places} data-mark="::after" aria-label={tl("Speicherorte")}>
        {p.mode === "open" && placeButton({ kind: "recent" }, <Clock24Regular />, tl("Zuletzt verwendet"))}
        {accounts?.map((a) => (
          <div key={a.key} style={{ display: "contents" }}>
            <div className={s.group}>{a.ondura ? tl("Ondura · {0}", a.email.split("@")[1] ?? "") : a.personal ? tl("Privat") : (a.email.split("@")[1] ?? tl("Microsoft 365"))}</div>
            {(drives[a.key] ?? []).map((d) =>
              a.ondura
                ? placeButton({ kind: "drive", account: a, drive: d }, d.site ? <Globe24Regular /> : <Cloud24Regular style={{ color: tokens.colorBrandForeground1 }} />, d.name, d.site ? tl("Bibliothek") : a.email)
                : placeButton({ kind: "drive", account: a, drive: d }, d.site ? <Globe24Regular /> : <Cloud24Regular style={{ color: "#0364b8" }} />, d.site ? d.name : `OneDrive – ${a.personal ? tl("Privat") : a.email.split("@")[1]}`, d.site ?? a.email),
            )}
            {!a.fromMail && p.mode === "open" && placeButton({ kind: "shared", account: a }, <PeopleTeam24Regular />, tl("Für mich freigegeben"), a.email)}
          </div>
        ))}
        <div className={s.group}>{tl("Andere Speicherorte")}</div>
        {placeButton({ kind: "pc" }, <Desktop24Regular />, tl("Dieser PC"))}
        <button className={s.place} onClick={() => setSignIn(true)}>
          <Add20Regular style={{ justifySelf: "center" }} />
          <span>{tl("Speicherort hinzufügen")}</span>
        </button>
      </nav>

      <div className={s.main} data-frame={place.kind === "drive" ? `${place.account.key}/${place.drive.id}` : place.kind}>
        {place.kind === "recent" ? (
          p.recent
        ) : place.kind === "pc" ? (
          <>
            <div className={s.toolbar}>
              <Button appearance="primary" icon={<Desktop24Regular />} onClick={p.onBrowseLocal}>
                {tl("Durchsuchen…")}
              </Button>
            </div>
            <Text className={s.muted}>{p.mode === "open" ? tl("Eine Datei auf diesem Computer öffnen.") : tl("Auf diesem Computer speichern.")}</Text>
          </>
        ) : (
          <>
            <div className={s.toolbar}>
              {place.kind === "drive" && (
                <>
                  <Button
                    size="small"
                    appearance="subtle"
                    icon={<ArrowUp20Regular />}
                    aria-label={tl("Übergeordneter Ordner")}
                    disabled={crumbs.length <= 1}
                    onClick={() => setCrumbs((c) => c.slice(0, -1))}
                  />
                  {p.mode === "save" && (
                    <Button size="small" appearance="subtle" icon={<FolderAdd20Regular />} onClick={() => setNewFolder(tl("Neuer Ordner"))}>
                      {tl("Neuer Ordner")}
                    </Button>
                  )}
                  {place.drive.name === "OneDrive" && p.mode === "open" && (
                    <Input
                      size="small"
                      contentBefore={<Search20Regular />}
                      placeholder={tl("In OneDrive suchen")}
                      value={query}
                      onChange={(_, d) => setQuery(d.value)}
                      style={{ marginLeft: "auto", width: 240 }}
                    />
                  )}
                </>
              )}
            </div>
            {place.kind === "drive" && !query && (
              <div className={s.crumbs}>
                {crumbs.map((c, i) => (
                  <span key={`${c.id}-${i}`} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    {i > 0 && <ChevronRight12Regular />}
                    <button className={mergeClasses(s.crumb, i === crumbs.length - 1 && s.crumbLast)} onClick={() => setCrumbs((cs) => cs.slice(0, i + 1))}>
                      {c.name}
                    </button>
                  </span>
                ))}
              </div>
            )}
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <div className={s.list} role="list" data-list={query ? "search" : `${crumbs.map((c) => c.id).join("/")}`}>
              <div className={mergeClasses(s.row, s.head)}>
                <span />
                <span>{tl("Name")}</span>
                <span>{tl("Geändert")}</span>
                <span>{tl("Größe")}</span>
              </div>
              {items === null ? (
                <Spinner size="small" style={{ marginTop: 24 }} />
              ) : shown.length === 0 ? (
                <div className={s.empty}>{tl("Keine Dateien")}</div>
              ) : (
                shown.map((e) => {
                  const disabled = !e.folder && p.mode === "save";
                  return (
                    <div
                      key={`${e.driveId}-${e.id}`}
                      data-row={`${e.driveId}-${e.id}`}
                      role="listitem"
                      tabIndex={disabled ? -1 : 0}
                      className={mergeClasses(s.row, disabled && s.rowDisabled)}
                      onClick={() => {
                        if (e.folder) {
                          if (place.kind === "shared") {
                            const a = place.account;
                            setPlace({ kind: "drive", account: a, drive: { id: e.driveId, name: e.name } });
                            setCrumbs([{ id: e.id, name: e.name }]);
                          } else setCrumbs((c) => [...c, { id: e.id, name: e.name }]);
                          setQuery("");
                        } else if (p.mode === "open" && isSharedDoc(e)) void openSharedDoc(e);
                        else if (p.mode === "open" && e.path) p.onOpen?.(e.path);
                        else if (p.mode === "save") setFileName(e.name.replace(/\.[^.]+$/, ""));
                      }}
                      onKeyDown={(ev) => ev.key === "Enter" && (ev.currentTarget as HTMLElement).click()}
                    >
                      <FileIcon name={e.name} folder={e.folder} doc={isSharedDoc(e)} size={24} />
                      <span style={{ minWidth: 0 }}>
                        <Text block truncate wrap={false} weight={e.folder ? "regular" : "semibold"}>
                          {e.name}
                        </Text>
                        {e.modifiedBy && (
                          <Text block truncate wrap={false} className={s.muted}>
                            {e.modifiedBy}
                          </Text>
                        )}
                      </span>
                      <span className={s.muted}>{dateText(e.modified)}</span>
                      <span className={s.muted}>{e.folder ? (e.childCount != null ? `${e.childCount} Elemente` : "") : formatSize(e.size)}</span>
                    </div>
                  );
                })
              )}
            </div>
            {p.mode === "save" && place.kind === "drive" && (
              <div className={s.saveBar}>
                <Field label={tl("Dateiname")} style={{ flex: 1, minWidth: 220 }}>
                  <Input value={fileName} onChange={(_, d) => setFileName(d.value)} onKeyDown={(e) => e.key === "Enter" && void save()} />
                </Field>
                <Field label={tl("Dateityp")}>
                  <Dropdown value={ext === f.ext ? `${f.name} (.${f.ext})` : `${f.odf.name} (.${f.odf.ext})`} selectedOptions={[ext]} onOptionSelect={(_, d) => d.optionValue && setExt(d.optionValue)}>
                    <Option value={f.ext}>{`${f.name} (.${f.ext})`}</Option>
                    <Option value={f.odf.ext}>{`${f.odf.name} (.${f.odf.ext})`}</Option>
                  </Dropdown>
                </Field>
                <Button appearance="primary" disabled={saving || !fileName.trim()} onClick={() => void save()}>
                  {saving ? <Spinner size="tiny" /> : tl("Speichern")}
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <CloudSignInDialog open={signIn} onClose={() => setSignIn(false)} onSignedIn={() => void reload()} />
      <Dialog open={!!overwrite} onOpenChange={(_, d) => !d.open && setOverwrite(null)}>
        <DialogSurface style={{ maxWidth: 420 }}>
          <DialogBody>
            <DialogTitle>{tl("Datei ersetzen?")}</DialogTitle>
            <DialogContent>„{overwrite}{tl("“ gibt es in diesem Ordner bereits. Möchten Sie die vorhandene Datei ersetzen?")}</DialogContent>
            <DialogActions>
              <Button onClick={() => setOverwrite(null)}>{tl("Abbrechen")}</Button>
              <Button appearance="primary" onClick={() => (setOverwrite(null), void save(true))}>
                {tl("Ersetzen")}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
      <Dialog open={newFolder !== null} onOpenChange={(_, d) => !d.open && setNewFolder(null)}>
        <DialogSurface style={{ maxWidth: 380 }}>
          <DialogBody>
            <DialogTitle>{tl("Neuer Ordner")}</DialogTitle>
            <DialogContent>
              <Input value={newFolder ?? ""} onChange={(_, d) => setNewFolder(d.value)} autoFocus style={{ width: "100%" }} />
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setNewFolder(null)}>{tl("Abbrechen")}</Button>
              <Button
                appearance="primary"
                disabled={!newFolder?.trim()}
                onClick={async () => {
                  const name = newFolder!.trim();
                  setNewFolder(null);
                  if (place.kind !== "drive") return;
                  try {
                    const f = await cloud.createFolder(place.account.key, place.drive.id, folderId, name);
                    setCrumbs((c) => [...c, { id: f.id, name: f.name }]);
                  } catch (e) {
                    setError(errorMessage(e));
                  }
                }}
              >
                {tl("Erstellen")}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}

/** Backstage page "Konto": connected Microsoft accounts. */
export function AccountPage() {
  const s = useStyles();
  const { accounts, reload } = useCloudAccounts();
  const [signIn, setSignIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Text>{tl("Mit dem Ondura-Konto öffnen und speichern Sie Dateien auf Ihrem Ondura Server, mit einem Microsoft-Konto zusätzlich in OneDrive und SharePoint.")}</Text>
      {accounts === null ? (
        <Spinner size="small" />
      ) : accounts.length === 0 ? (
        <Text className={s.muted}>{tl("Noch kein Konto verbunden.")}</Text>
      ) : (
        accounts.map((a) => (
          <div key={a.key} className={s.card}>
            <AccountAvatar a={a} size={40} />
            <span style={{ minWidth: 0 }}>
              <Text block weight="semibold" truncate wrap={false}>
                {a.name}
              </Text>
              <Text block className={s.muted} truncate wrap={false}>
                {a.email} · {a.ondura ? tl("Ondura-Konto") : a.personal ? tl("Privates Microsoft-Konto") : tl("Geschäfts- oder Schulkonto")}
                {a.fromMail ? tl(" · aus Ondura Mail") : ""}
              </Text>
            </span>
            {a.fromMail ? (
              <Tooltip content={tl("Dieses Konto ist in Ondura Mail eingerichtet. Für SharePoint und freigegebene Dateien melden Sie es hier zusätzlich an.")} relationship="description">
                <Button size="small" onClick={() => setSignIn(true)}>
                  {tl("Erweitern")}
                </Button>
              </Tooltip>
            ) : (
              <Button
                size="small"
                icon={<SignOut20Regular />}
                onClick={async () => {
                  try {
                    await cloud.signOut(a.key);
                    accountsChanged();
                    await reload();
                  } catch (e) {
                    setError(errorMessage(e));
                  }
                }}
              >
                {signOutLabel(a)}
              </Button>
            )}
          </div>
        ))
      )}
      <div>
        <Button appearance="primary" icon={<Add20Regular />} onClick={() => setSignIn(true)}>
          {tl("Konto hinzufügen")}
        </Button>
      </div>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <CloudSignInDialog open={signIn} onClose={() => setSignIn(false)} onSignedIn={() => void reload()} />
    </div>
  );
}

/** Backstage page "Freigeben": sharing links for cloud documents. */
export function SharePage({ path, onSaveToCloud }: { path: string | null; onSaveToCloud: () => void }) {
  const s = useStyles();
  const [edit, setEdit] = useState(true);
  const [scope, setScope] = useState<"organization" | "anonymous">("organization");
  const onServer = isOnduraPath(path);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A file in the Ondura folder: shared through Ondura Drive.
  const [synced, setSynced] = useState(false);
  useEffect(() => {
    if (!isTauri || !path || isCloudPath(path)) return setSynced(false);
    invoke<boolean>("drive_is_synced", { path }).then(setSynced, () => setSynced(false));
  }, [path]);
  if (!isCloudPath(path) && !synced) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 560 }}>
        <Text>{tl("Um das Dokument mit anderen zu teilen, speichern Sie es zuerst auf dem Ondura Server oder in OneDrive.")}</Text>
        <div>
          <Button appearance="primary" icon={<CloudArrowUp20Regular />} onClick={onSaveToCloud}>
            {tl("In der Cloud speichern")}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 560 }}>
      <Text>{onServer || synced ? tl("Erstellen Sie einen Link, über den andere das Dokument öffnen können, auch ohne Konto.") : tl("Erstellen Sie einen Link, über den andere das Dokument in OneDrive öffnen können.")}</Text>
      {synced && <Text className={s.muted}>{tl("Das Dokument liegt im Ondura-Ordner; der Link zeigt auf die Fassung im Ondura Drive. Speichern Sie zuerst, damit sie aktuell ist.")}</Text>}
      <RadioGroup value={edit ? "edit" : "view"} onChange={(_, d) => setEdit(d.value === "edit")}>
        <Radio value="edit" label={tl("Bearbeiten erlauben")} />
        <Radio value="view" label={tl("Nur anzeigen")} />
      </RadioGroup>
      {!onServer && !synced && (
        <RadioGroup value={scope} onChange={(_, d) => setScope(d.value as "organization" | "anonymous")}>
          <Radio value="organization" label={tl("Personen in meiner Organisation")} />
          <Radio value="anonymous" label={tl("Jeder mit dem Link")} />
        </RadioGroup>
      )}
      <div>
        <Button
          appearance="primary"
          icon={<Link20Regular />}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              const url = synced ? await invoke<string>("drive_share_link", { path, write: edit }) : await cloud.share(path!, edit, scope === "organization");
              setLink(url);
              await writeClipboardText(url).catch(() => {});
            } catch (e) {
              setError(errorMessage(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? <Spinner size="tiny" /> : tl("Link kopieren")}
        </Button>
      </div>
      {link && (
        <MessageBar intent="success">
          <MessageBarBody>
            {tl("Link in die Zwischenablage kopiert:")} <span className={s.muted}>{link}</span>
          </MessageBarBody>
        </MessageBar>
      )}
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {!onServer && !synced && <Text className={s.muted}>{tl("„Personen in meiner Organisation“ gibt es nur bei Geschäfts- und Schulkonten; bei privaten Konten wird ein Link für jeden erstellt.")}</Text>}
      {(onServer || synced) && path && <ManageLinks path={path} synced={synced} onError={setError} />}
    </div>
  );
}

/**
 * Links of a document on the Ondura Server with expiry and password, and
 * revoking them: the sharing dialog of the libraries.
 */
function ManageLinks({ path, synced, onError }: { path: string; synced: boolean; onError: (e: string) => void }) {
  const [dialog, setDialog] = useState<ReactNode>(null);
  const open = async () => {
    try {
      let found: { key: string; item: number; name: string };
      if (synced) found = await invoke<{ key: string; item: number; name: string }>("drive_item_of", { path });
      else {
        const [key, , item, name] = path.slice(CLOUD_SCHEME.length).split("/").map(decodeURIComponent);
        // The item segment is `<id>@<parent>`.
        found = { key, item: Number(item.split("@")[0]), name };
      }
      const [{ ShareDialog }, { sitesApi }, { onduraAccounts }] = await Promise.all([import("../apps/sites/LibraryDialogs"), import("../apps/sites/api"), import("../lib/ondura")]);
      const account = (await onduraAccounts()).find((a) => a.key === found.key);
      if (!account || !Number.isFinite(found.item)) throw new Error(tl("Das Ondura-Konto des Dokuments wurde nicht gefunden."));
      const close = () => setDialog(null);
      setDialog(<ShareDialog api={sitesApi(found.key)} account={account} entry={{ id: found.item, drive: 0, parent: null, kind: "file", name: found.name, size: 0, updated: 0 }} onClose={close} />);
    } catch (e) {
      onError(errorMessage(e));
    }
  };
  return (
    <div>
      <Button onClick={() => void open()}>{tl("Links verwalten …")}</Button>
      <Text size={200} style={{ display: "block", marginTop: 4, color: tokens.colorNeutralForeground3 }}>
        {tl("Ablaufdatum, Kennwort und Widerrufen von Links.")}
      </Text>
      {dialog}
    </div>
  );
}

// ------------------------------------------------------------- AutoSave --

/** Version history of a cloud document (Datei › Informationen). */
export function VersionHistory({ path, app, dirty }: { path: string; app: OfficeApp; dirty: boolean }) {
  const [list, setList] = useState<CloudVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    cloud
      .versions(path)
      .then((v) => live && setList(v))
      .catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [path]);
  const when = (v: CloudVersion) => (v.modified ? new Date(v.modified).toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" }) : "");
  const open = async (v: CloudVersion) => {
    setBusy(v.id);
    try {
      const copy = await cloud.versionCopy(path, v.id, tl("Version {0}", v.id));
      const { openDocumentWindow } = await import("../lib/office");
      await openDocumentWindow(app, copy);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const restore = async (v: CloudVersion) => {
    setBusy(v.id);
    try {
      await cloud.restoreVersion(path, v.id);
      // Reopen the document with the restored content.
      location.reload();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }} data-list="versions">
      <Text weight="semibold">{tl("Versionsverlauf")}</Text>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {!list && !error && <Spinner size="tiny" label={tl("Versionen werden geladen…")} />}
      {list?.map((v, i) => (
        <div key={v.id} data-row={v.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Text size={300}>{when(v)}</Text>
            <br />
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
              {[v.modifiedBy, formatSize(v.size), i === 0 ? tl("aktuelle Version") : null].filter(Boolean).join(" · ")}
            </Text>
          </div>
          {i > 0 && (
            <>
              <Button size="small" disabled={!!busy} onClick={() => void open(v)}>{tl("Öffnen")}</Button>
              <Button size="small" disabled={!!busy || dirty} title={dirty ? tl("Speichern Sie zuerst Ihre Änderungen.") : undefined} onClick={() => void restore(v)}>
                {tl("Wiederherstellen")}
              </Button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * "Open in browser" for a document on the Ondura Server or in the Ondura
 * folder: the web app's editor (`/files#open=<item>`).
 */
export function OpenInBrowser({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!isTauri) return;
    let live = true;
    void (async () => {
      let found: { key: string; item: number } | null = null;
      if (isOnduraPath(path)) {
        const [key, , item] = path.slice(CLOUD_SCHEME.length).split("/").map(decodeURIComponent);
        found = { key, item: Number(item.split("@")[0]) };
      } else if (!isCloudPath(path) && (await invoke<boolean>("drive_is_synced", { path }).catch(() => false))) {
        found = await invoke<{ key: string; item: number }>("drive_item_of", { path }).catch(() => null);
      }
      if (!found || !Number.isFinite(found.item)) return;
      const { onduraAccounts } = await import("../lib/ondura");
      const account = (await onduraAccounts()).find((a) => a.key === found!.key);
      if (live && account) setUrl(`${account.server}/files#open=${found.item}`);
    })();
    return () => {
      live = false;
    };
  }, [path]);
  if (!url) return null;
  return (
    <div>
      <Button icon={<Globe20Regular />} onClick={() => void api.openExternal(url)}>
        {tl("Im Browser öffnen")}
      </Button>
    </div>
  );
}

/**
 * Version history of a file in the Ondura folder (kept by the server,
 * reached through Ondura Drive): a button that opens the versions dialog
 * of the libraries.
 */
export function SyncedVersionHistory({ path }: { path: string }) {
  const [found, setFound] = useState<{ key: string; item: number; name: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [VersionsDlg, setVersionsDlg] = useState<null | typeof import("../apps/sites/LibraryDialogs").VersionsDialog>(null);
  const [api, setApi] = useState<null | import("../apps/sites/api").SitesApi>(null);
  useEffect(() => {
    setFound(null);
    if (!isTauri) return;
    let live = true;
    void invoke<boolean>("drive_is_synced", { path })
      .then((yes) => (yes ? invoke<{ key: string; item: number; name: string }>("drive_item_of", { path }) : null))
      .then((f) => live && setFound(f))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [path]);
  if (!found) return null;
  const show = async () => {
    const [{ VersionsDialog }, { sitesApi }] = await Promise.all([import("../apps/sites/LibraryDialogs"), import("../apps/sites/api")]);
    setVersionsDlg(() => VersionsDialog);
    setApi(sitesApi(found.key));
    setOpen(true);
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-start" }}>
      <Text weight="semibold">{tl("Versionsverlauf")}</Text>
      <Text size={200}>{tl("Das Dokument liegt im Ondura-Ordner. Frühere Fassungen hebt der Ondura Server auf.")}</Text>
      <Button size="small" onClick={() => void show()}>
        {tl("Versionen anzeigen …")}
      </Button>
      {open && VersionsDlg && api && <VersionsDlg api={api} entry={{ id: found.item, drive: 0, parent: null, kind: "file", name: found.name, size: 0, updated: 0 }} writable onClose={() => setOpen(false)} onChanged={() => {}} />}
    </div>
  );
}

/**
 * Changes saved by someone else since the document was opened (polled
 * every minute), so co-authors notice each other's edits.
 */
export function useRemoteChanges(path: string | null) {
  const [changed, setChanged] = useState<null | { by: string | null; at: string }>(null);
  const known = useRef<string | null>(null);
  const dismiss = useCallback(() => setChanged(null), []);
  useEffect(() => {
    if (!isCloudPath(path)) return;
    known.current = null;
    let live = true;
    // The signed-in user: own saves are not "changes by others".
    const key = decodeURIComponent(path!.slice("onedrive://".length).split("/")[0] ?? "");
    let me: string | null = null;
    void cloud.accounts().then((a) => (me = a.find((x) => x.key === key)?.name ?? null)).catch(() => {});
    const check = async () => {
      try {
        const i = await cloud.info(path!);
        if (!live) return;
        if (known.current === null || (me && i.modifiedBy === me)) known.current = i.modified ?? null;
        else if (i.modified && i.modified !== known.current) setChanged({ by: i.modifiedBy ?? null, at: i.modified });
      } catch {
        /* offline */
      }
    };
    void check();
    const t = setInterval(check, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [path]);
  return { changed, dismiss };
}

const AUTOSAVE_KEY = "ondura.autosave";

/**
 * AutoSave for documents in OneDrive/SharePoint and for files in a folder
 * Ondura Drive keeps in sync: saves
 * a few seconds after the last change. On by default for these documents.
 */
export function useCloudAutoSave(path: string | null, dirty: boolean, save: () => Promise<boolean>) {
  const [synced, setSynced] = useState(false);
  useEffect(() => {
    setSynced(false);
    if (!isTauri || !path || isCloudPath(path)) return;
    let live = true;
    invoke<boolean>("drive_is_synced", { path }).then(
      (v) => live && setSynced(v),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [path]);
  const cloudDoc = isCloudPath(path) || synced;
  const [enabled, setEnabledState] = useState(() => localStorage.getItem(AUTOSAVE_KEY) !== "off");
  const [state, setState] = useState<"saved" | "saving" | "error">("saved");
  const busy = useRef(false);
  const setEnabled = (v: boolean) => {
    setEnabledState(v);
    try {
      localStorage.setItem(AUTOSAVE_KEY, v ? "on" : "off");
    } catch {
      /* ignore */
    }
  };
  useEffect(() => {
    if (!cloudDoc || !enabled || !dirty) return;
    const t = setTimeout(async () => {
      if (busy.current) return;
      busy.current = true;
      setState("saving");
      const ok = await save().catch(() => false);
      busy.current = false;
      setState(ok ? "saved" : "error");
    }, 3000);
    return () => clearTimeout(t);
  }, [cloudDoc, enabled, dirty, save]);
  return { cloudDoc, enabled: cloudDoc && enabled, setEnabled, state };
}

/** Title in the header: AutoSave switch for cloud documents, name, state. */
export function DocumentTitle({ name, dirty, path, autoSave }: { name: string; dirty: boolean; path: string | null; autoSave: ReturnType<typeof useCloudAutoSave> }) {
  const s = useStyles();
  const remote = useRemoteChanges(path);
  if (!autoSave.cloudDoc) return <>{`${name}${dirty ? " •" : ""}${path ? "" : tl(" – nicht gespeichert")}`}</>;
  const state = autoSave.state === "error" ? (
    <span className={s.titleState} style={{ color: tokens.colorPaletteRedForeground1 }}>
      <CloudDismiss20Regular /> {tl("Nicht gespeichert")}
    </span>
  ) : autoSave.state === "saving" ? (
    <span className={s.titleState}>
      <CloudArrowUp20Regular /> {tl("Wird gespeichert…")}
    </span>
  ) : dirty ? (
    <span className={s.titleState}>
      <Cloud24Regular style={{ fontSize: 18 }} /> {tl("Änderungen nicht gespeichert")}
    </span>
  ) : (
    <span className={s.titleState}>
      <CloudCheckmark20Regular /> {isOnduraPath(path) ? tl("Auf dem Ondura Server gespeichert") : tl("In OneDrive gespeichert")}
    </span>
  );
  return (
    <span className={s.titleBox}>
      <Switch
        checked={autoSave.enabled}
        onChange={(_, d) => autoSave.setEnabled(d.checked)}
        label={tl("Automatisch speichern")}
        labelPosition="before"
        style={{ fontSize: 12 }}
      />
      <span>{name}</span>
      {state}
      {remote.changed && (
        <Tooltip content={tl("Neu laden, um die Änderungen zu sehen. Nicht gespeicherte eigene Änderungen gehen dabei verloren.")} relationship="description">
          <Button size="small" appearance="primary" onClick={() => (dirty ? remote.dismiss() : location.reload())}>
            {remote.changed.by ? tl("Geändert von {0} – neu laden", remote.changed.by) : tl("Geändert – neu laden")}
          </Button>
        </Tooltip>
      )}
    </span>
  );
}

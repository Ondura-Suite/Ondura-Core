// People in Ondura Meet: the search in the title bar (people of the Ondura
// Server and the conversations, with the people opened lately when it is
// empty) and a person's profile as a pop-up, with chat, call and mail.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Dialog,
  DialogBody,
  DialogSurface,
  Input,
  Portal,
  Tab,
  TabList,
  Text,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  Call20Regular,
  Chat20Regular,
  Copy20Regular,
  Dismiss20Regular,
  Mail20Regular,
  Search20Regular,
  Video20Regular,
} from "@fluentui/react-icons";
import { onduraDirectory, matchRank, type OnduraPerson } from "../../lib/onduraPeople";
import { PersonAvatar } from "../mail/personPhoto";
import { tl } from "../../lib/i18n";
import { meetApi, type FedLookup } from "./api";
import { PresenceLine, presenceBadge, usePersonPresence } from "./presence";

/** What the directory tells about a person (more than the type names). */
export type DirPerson = OnduraPerson & { phone?: string; mobile?: string; manager?: string };

const HISTORY_KEY = "ondura.meet.searchPeople";

function history(): string[] {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
  } catch {
    return [];
  }
}

function remember(email: string) {
  const low = email.toLowerCase();
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify([low, ...history().filter((e) => e !== low)].slice(0, 8)));
  } catch {
    /* private mode */
  }
}

const useStyles = makeStyles({
  box: { width: "min(520px, 38vw)", minWidth: "220px" },
  drop: {
    position: "fixed",
    zIndex: 1000,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
    boxShadow: tokens.shadow16,
    padding: "8px",
    maxHeight: "70vh",
    overflowY: "auto",
  },
  head: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, padding: "6px 8px 4px" },
  tiles: { display: "flex", gap: "4px", overflowX: "auto", padding: "2px 4px 6px" },
  tile: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "6px",
    width: "78px",
    flexShrink: 0,
    padding: "8px 4px",
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    textAlign: "center",
    fontSize: tokens.fontSizeBase200,
    ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  tileName: { maxWidth: "100%", overflow: "hidden", display: "-webkit-box", WebkitLineClamp: "2", WebkitBoxOrient: "vertical", wordBreak: "break-word" },
  row: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "6px 8px",
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  active: { backgroundColor: tokens.colorSubtleBackgroundHover },
  rowText: { display: "flex", flexDirection: "column", minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  // The profile pop-up.
  surface: { width: "min(760px, 94vw)", maxWidth: "unset", padding: 0, overflow: "hidden" },
  card: { display: "flex", flexDirection: "column", minHeight: "460px", maxHeight: "86vh" },
  top: { display: "flex", gap: "20px", alignItems: "center", padding: "26px 28px 12px", position: "relative" },
  close: { position: "absolute", top: "10px", right: "10px" },
  name: { fontSize: tokens.fontSizeHero700, fontWeight: tokens.fontWeightBold, lineHeight: tokens.lineHeightHero700 },
  presence: { display: "flex", alignItems: "center", gap: "6px", fontSize: tokens.fontSizeBase300, margin: "2px 0 4px" },
  acts: { display: "flex", gap: "2px", marginTop: "8px", marginLeft: "-6px" },
  tabs: { padding: "0 20px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  body: { padding: "16px 28px 28px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "12px" },
  section: { backgroundColor: tokens.colorNeutralBackground2, borderRadius: tokens.borderRadiusLarge, padding: "14px 16px" },
  sectionHead: { fontWeight: tokens.fontWeightSemibold, marginBottom: "10px", display: "block" },
  kv: { display: "grid", gridTemplateColumns: "max-content 1fr", gap: "8px 18px", alignItems: "center" },
  key: { color: tokens.colorNeutralForeground3 },
  chips: { display: "flex", flexWrap: "wrap", gap: "6px" },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    padding: "3px 10px 3px 3px",
    borderRadius: "999px",
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    cursor: "pointer",
    backgroundColor: tokens.colorNeutralBackground1,
    ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  org: { display: "flex", flexDirection: "column", alignItems: "center", gap: "6px" },
  orgLine: { width: "1px", height: "14px", backgroundColor: tokens.colorNeutralStroke1 },
  orgMe: { border: `2px solid ${tokens.colorBrandStroke1}` },
});

/** The search in the title bar. */
export function MeetSearch({
  accountKey,
  chats,
  onPerson,
  onChat,
  onExternal,
}: {
  accountKey: string;
  /** Conversations to find by name: id and title. */
  chats: { id: number; title: string }[];
  onPerson: (email: string) => void;
  onChat: (id: number) => void;
  /** Chat with someone on another Ondura server, by their address. */
  onExternal?: (email: string) => void;
}) {
  const s = useStyles();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [dir, setDir] = useState<DirPerson[]>([]);
  const [sel, setSel] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number; width: number } | null>(null);
  useEffect(() => {
    let live = true;
    void onduraDirectory(accountKey).then((d) => live && setDir((d as DirPerson[]).filter((p) => p.kind === "user")));
    return () => void (live = false);
  }, [accountKey]);
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = box.current?.getBoundingClientRect();
      if (r) setAt({ left: r.left, top: r.bottom + 4, width: Math.max(r.width, 420) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  const query = q.trim();
  const people = useMemo(() => {
    if (!query) {
      const byMail = new Map(dir.map((p) => [p.email.toLowerCase(), p]));
      return history().map((e) => byMail.get(e)).filter((p): p is DirPerson => !!p);
    }
    return dir
      .map((p) => [matchRank(p, query), p] as const)
      .filter((x): x is readonly [number, DirPerson] => x[0] !== null)
      .sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name))
      .slice(0, 8)
      .map(([, p]) => p);
  }, [dir, query]);
  // A full address that isn't in the directory: ask the person's own server
  // (federation), after a short pause in typing.
  const [ext, setExt] = useState<FedLookup | null>(null);
  const address = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(query) && !dir.some((p) => p.email.toLowerCase() === query.toLowerCase()) ? query.toLowerCase() : "";
  useEffect(() => {
    setExt(null);
    if (!address || !onExternal) return;
    let live = true;
    const t = setTimeout(() => {
      meetApi(accountKey)
        .fedLookup(address)
        .then((r) => live && r.allowed && setExt(r))
        .catch(() => {});
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [accountKey, address, onExternal]);
  const found = useMemo(() => (query ? chats.filter((c) => c.title.toLowerCase().includes(query.toLowerCase())).slice(0, 6) : []), [chats, query]);
  // Keyboard order: people, then conversations.
  const picks = [
    ...people.map((p) => ({ kind: "person" as const, p })),
    ...found.map((c) => ({ kind: "chat" as const, c })),
    ...(ext?.found ? [{ kind: "external" as const, x: ext }] : []),
  ];
  const pick = (i: number) => {
    const x = picks[i];
    if (!x) return;
    setOpen(false);
    setQ("");
    (document.activeElement as HTMLElement | null)?.blur();
    if (x.kind === "person") {
      remember(x.p.email);
      onPerson(x.p.email);
    } else if (x.kind === "external") onExternal?.(x.x.address);
    else onChat(x.c.id);
  };
  const show = open && (picks.length > 0 || !!query);

  return (
    <div ref={box} className={s.box}>
      <Input
        id="meetTopSearch"
        style={{ width: "100%" }}
        contentBefore={<Search20Regular />}
        placeholder={tl("Personen und Unterhaltungen suchen")}
        value={q}
        onChange={(_, d) => (setQ(d.value), setSel(0), setOpen(true))}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") (e.preventDefault(), setSel((v) => Math.min(v + 1, picks.length - 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setSel((v) => Math.max(v - 1, 0)));
          else if (e.key === "Enter") (e.preventDefault(), pick(sel));
          else if (e.key === "Escape") (setOpen(false), (e.target as HTMLElement).blur());
        }}
      />
      {show && at && (
        <Portal>
          <div className={s.drop} data-surface="menu" style={{ left: at.left, top: at.top, width: at.width }} onMouseDown={(e) => e.preventDefault()}>
            {people.length > 0 && (
              <>
                <div className={s.head}>{query ? tl("Personen") : tl("Zuletzt gesucht")}</div>
                {query ? (
                  people.map((p, i) => (
                    <div key={p.email} className={mergeClasses(s.row, i === sel && s.active)} onMouseEnter={() => setSel(i)} onClick={() => pick(i)}>
                      <PersonAvatar email={p.email} name={p.name} size={32} />
                      <span className={s.rowText}>
                        <span>{p.name || p.email}</span>
                        <span className={s.muted}>{[p.title, p.department].filter(Boolean).join(" · ") || p.email}</span>
                      </span>
                    </div>
                  ))
                ) : (
                  <div className={s.tiles}>
                    {people.map((p, i) => (
                      <div key={p.email} className={s.tile} title={p.email} onClick={() => pick(i)}>
                        <PersonAvatar email={p.email} name={p.name} size={40} />
                        <span className={s.tileName}>{p.name || p.email}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
            {found.length > 0 && (
              <>
                <div className={s.head}>{tl("Unterhaltungen")}</div>
                {found.map((c, j) => {
                  const i = people.length + j;
                  return (
                    <div key={c.id} className={mergeClasses(s.row, i === sel && s.active)} onMouseEnter={() => setSel(i)} onClick={() => pick(i)}>
                      <Chat20Regular />
                      <span>{c.title}</span>
                    </div>
                  );
                })}
              </>
            )}
            {ext?.found && (
              <>
                <div className={s.head}>{tl("Aus einer anderen Organisation")}</div>
                <div
                  className={mergeClasses(s.row, picks.length - 1 === sel && s.active)}
                  onMouseEnter={() => setSel(picks.length - 1)}
                  onClick={() => pick(picks.length - 1)}
                >
                  <PersonAvatar email={ext.address} name={ext.name || ext.address} size={32} />
                  <span className={s.rowText}>
                    <span>{ext.name || ext.address}</span>
                    <span className={s.muted}>
                      {ext.address} · {ext.trusted || ext.state === "accepted" ? tl("Chat starten") : tl("Kontaktanfrage senden")}
                    </span>
                  </span>
                </div>
              </>
            )}
            {query && !picks.length && <div className={s.head}>{tl("Nichts gefunden")}</div>}
          </div>
        </Portal>
      )}
    </div>
  );
}

/** A person's profile as a pop-up. */
export function ProfileDialog({
  accountKey,
  email,
  myEmail,
  onClose,
  onChat,
  onCall,
  onPerson,
}: {
  accountKey: string;
  email: string;
  myEmail: string;
  onClose: () => void;
  onChat: (email: string) => void;
  onCall: (email: string, video: boolean) => void;
  /** Another person of the profile (manager, direct report). */
  onPerson: (email: string) => void;
}) {
  const s = useStyles();
  const [dir, setDir] = useState<DirPerson[] | null>(null);
  const [tab, setTab] = useState<"overview" | "contact" | "org">("overview");
  useEffect(() => {
    let live = true;
    void onduraDirectory(accountKey).then((d) => live && setDir(d as DirPerson[]));
    return () => void (live = false);
  }, [accountKey]);
  useEffect(() => setTab("overview"), [email]);
  const low = email.toLowerCase();
  const byMail = (e?: string) => (e ? dir?.find((x) => x.email.toLowerCase() === e.toLowerCase()) : undefined);
  const p: DirPerson = byMail(email) ?? { id: 0, name: email, email, kind: "user" };
  const manager = byMail(p.manager);
  const reports = (dir ?? []).filter((x) => x.manager?.toLowerCase() === low);
  const self = low === myEmail.toLowerCase();
  const pres = usePersonPresence(p.id || undefined, p.email);
  const mail = () => {
    const url = `mailto:${p.email}`;
    void import("../../lib/api").then(({ api }) => api.openExternal(url)).catch(() => window.open(url));
  };
  const kv = (k: string, v?: React.ReactNode) =>
    v ? (
      <>
        <span className={s.key}>{k}</span>
        <span>{v}</span>
      </>
    ) : null;
  const tel = (n?: string) => (n ? <a href={`tel:${n.replace(/[^+\d]/g, "")}`}>{n}</a> : undefined);
  const chip = (x: DirPerson) => (
    <span key={x.email} className={s.chip} onClick={() => onPerson(x.email)}>
      <PersonAvatar email={x.email} name={x.name} size={24} />
      {x.name || x.email}
    </span>
  );
  const contact = (
    <div className={s.kv}>
      {kv(tl("E-Mail"), <a href={`mailto:${p.email}`} onClick={(e) => (e.preventDefault(), mail())}>{p.email}</a>)}
      {kv(tl("Telefon (geschäftlich)"), tel(p.phone))}
      {kv(tl("Mobiltelefon"), tel(p.mobile))}
      {kv(tl("Büro"), p.office)}
    </div>
  );
  const orgFacts = (
    <div className={s.kv}>
      {kv(tl("Position"), p.title)}
      {kv(tl("Abteilung"), p.department)}
      {kv(tl("Vorgesetzte Person"), manager ? chip(manager) : p.manager)}
      {kv(tl("Direkt unterstellt"), reports.length ? <span className={s.chips}>{reports.map(chip)}</span> : undefined)}
    </div>
  );
  const orgChart = (
    <div className={s.org}>
      {manager && (
        <>
          {chip(manager)}
          <span className={s.orgLine} />
        </>
      )}
      <span className={mergeClasses(s.chip, s.orgMe)}>
        <PersonAvatar email={p.email} name={p.name} size={24} />
        {p.name || p.email}
      </span>
      {reports.length > 0 && (
        <>
          <span className={s.orgLine} />
          <span className={s.chips} style={{ justifyContent: "center" }}>
            {reports.map(chip)}
          </span>
        </>
      )}
    </div>
  );
  const act = (label: string, icon: React.ReactElement, fn: () => void) => (
    <Tooltip content={label} relationship="label">
      <Button appearance="subtle" icon={icon} onClick={fn} />
    </Tooltip>
  );
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface className={s.surface}>
        <DialogBody style={{ display: "block", padding: 0 }}>
          <div className={s.card}>
            <div className={s.top}>
              <Button className={s.close} appearance="subtle" icon={<Dismiss20Regular />} aria-label={tl("Schließen")} onClick={onClose} />
              <PersonAvatar email={p.email} name={p.name} size={96} badge={presenceBadge(pres.status)} />
              <div style={{ minWidth: 0 }}>
                <div className={s.name}>{p.name || p.email}</div>
                {p.id > 0 && <PresenceLine id={p.id} email={p.email} className={s.presence} />}
                <Text className={s.key}>{[p.title, p.department].filter(Boolean).join(" · ") || p.email}</Text>
                <div className={s.acts}>
                  {!self && act(tl("Chat"), <Chat20Regular />, () => onChat(p.email))}
                  {!self && act(tl("Videoanruf"), <Video20Regular />, () => onCall(p.email, true))}
                  {!self && act(tl("Anruf"), <Call20Regular />, () => onCall(p.email, false))}
                  {act(tl("E-Mail senden"), <Mail20Regular />, mail)}
                  {act(tl("Adresse kopieren"), <Copy20Regular />, () => void navigator.clipboard.writeText(p.email))}
                </div>
              </div>
            </div>
            <TabList className={s.tabs} selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as typeof tab)}>
              <Tab value="overview">{tl("Übersicht")}</Tab>
              <Tab value="contact">{tl("Kontakt")}</Tab>
              <Tab value="org">{tl("Organisation")}</Tab>
            </TabList>
            <div className={s.body} data-frame={`|${["overview", "contact", "org"].indexOf(tab)}`} data-way="x">
              {tab !== "org" && (
                <section className={s.section}>
                  <Text className={s.sectionHead}>{tl("Kontaktinformationen")}</Text>
                  {contact}
                </section>
              )}
              {tab === "overview" && (p.title || p.department || manager || reports.length > 0) && (
                <section className={s.section}>
                  <Text className={s.sectionHead}>{tl("Organisation")}</Text>
                  {orgFacts}
                </section>
              )}
              {tab === "org" && <section className={s.section}>{manager || reports.length ? orgChart : <Text className={s.key}>{tl("Keine Angaben zur Organisation.")}</Text>}</section>}
            </div>
          </div>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

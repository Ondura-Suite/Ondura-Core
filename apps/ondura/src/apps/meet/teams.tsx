// Meet → Teams: the teams of the account (sites with channels) with their
// channels, like Teams. A team's members, files and pages are those of its
// site; a channel's Files tab is its folder in the team's library.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  CounterBadge,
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
  Spinner,
  Text,
  Textarea,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  Add20Regular,
  AlertOff16Regular,
  Alert16Regular,
  ChevronDown12Regular,
  ChevronRight12Regular,
  Delete16Regular,
  Dismiss16Regular,
  Edit16Regular,
  Folder16Regular,
  Globe16Regular,
  Globe20Regular,
  MailRead16Regular,
  MailUnread16Regular,
  MoreHorizontal16Regular,
  People16Regular,
  PeopleTeam20Regular,
  PeopleTeam24Regular,
  PeopleTeamAdd20Regular,
  Search16Regular,
  Search20Regular,
  DoorArrowLeft16Regular,
} from "@fluentui/react-icons";
import { errorMessage } from "../../lib/api";
import { LOCALE, tl } from "../../lib/i18n";
import { OPEN_SITE_KEY, type OnduraAccount } from "../../lib/ondura";
import { openContextMenu, type MenuEntry } from "../../shell/contextMenu";
import { DocEditor, LibraryPage } from "../sites/Library";
import { MembersView } from "../sites/SitesApp";
import { sitesApi, type DriveEntry, type SiteDetails } from "../sites/api";
import { SiteLogo } from "../sites/ui";
import type { ChannelFiles, Chat, MeetApi, Team, TeamChannel } from "./api";
import { askConfirm } from "../../shell/confirm";
import { PANE } from "../../shell/theme";

const lang = () => (LOCALE.toLowerCase().startsWith("de") ? "de" : "en");

const useStyles = makeStyles({
  list: { ...PANE, width: "320px", flexShrink: 0, display: "flex", flexDirection: "column" },
  head: { display: "flex", alignItems: "center", gap: "4px", padding: "14px 12px 8px 16px" },
  title: { flex: 1, fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold },
  search: { margin: "0 12px 8px" },
  scroll: { flex: 1, overflowY: "auto", paddingBottom: "10px" },
  section: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, padding: "6px 16px 4px" },
  team: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    margin: "1px 4px",
    padding: "4px 8px",
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    background: "transparent",
    color: tokens.colorNeutralForeground1,
    fontFamily: "inherit",
    cursor: "pointer",
    textAlign: "left",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
    ":hover .teams-menu": { opacity: 1 },
  },
  teamName: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase300 },
  chev: { color: tokens.colorNeutralForeground3, flexShrink: 0, width: "12px" },
  channel: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    margin: "1px 4px",
    padding: "4px 8px 4px 56px",
    minHeight: "24px",
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    background: "transparent",
    color: tokens.colorNeutralForeground2,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase300,
    cursor: "pointer",
    textAlign: "left",
    position: "relative",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
    ":hover .teams-menu": { opacity: 1 },
  },
  // The pane behind the open channel glides there (shell/motion.ts).
  channelOn: { color: tokens.colorNeutralForeground1, ":hover": { backgroundColor: "transparent" }, "::after": { content: '""', position: "absolute", inset: 0, zIndex: -1, borderRadius: "inherit", backgroundColor: tokens.colorNeutralBackground1Selected } },
  channelName: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  unread: { fontWeight: tokens.fontWeightBold, color: tokens.colorNeutralForeground1 },
  menu: { opacity: 0, flexShrink: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  empty: { padding: "24px 16px", color: tokens.colorNeutralForeground2, display: "flex", flexDirection: "column", gap: "10px", alignItems: "flex-start" },
  files: { flex: 1, minHeight: 0, overflowY: "auto", padding: "8px 16px", display: "flex", flexDirection: "column" },
});

/** Unread posts in my channels (muted ones don't count), for the rail. */
export function teamsUnread(chats: Chat[] | null): number {
  return (chats ?? []).filter((c) => c.kind === "channel" && !c.muted).reduce((n, c) => n + c.unread, 0);
}

/** The teams with their channels (the left pane of Teams). */
export function TeamsPane(p: { api: MeetApi; account: OnduraAccount; chats: Chat[] | null; current: number | null; onOpen: (chat: number) => void; onTeams: (t: Team[]) => void; report: (e: unknown) => void }) {
  const s = useStyles();
  const { api, report } = p;
  const [data, setData] = useState<{ teams: Team[]; sites: { id: number; name: string; description: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [find, setFind] = useState<string | null>(null);
  const [folded, setFolded] = useState<Record<number, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem("ondura.meet.teamFold") ?? "{}") as Record<number, boolean>;
    } catch {
      return {};
    }
  });
  const [dialog, setDialog] = useState<{ kind: "create" } | { kind: "edit"; team: Team } | { kind: "fromSite" } | { kind: "channel"; team: Team } | { kind: "rename"; channel: TeamChannel } | { kind: "members"; team: Team } | null>(null);
  const load = useCallback(
    () =>
      api.teams().then(
        (r) => (setData(r), setError(null), p.onTeams(r.teams)),
        (e) => setError(errorMessage(e)),
      ),
    [api], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Again whenever the conversations change (new posts, unread counts).
  useEffect(() => void load(), [load, p.chats]);
  // The first channel opens when none is open yet (the last one used if it is still there).
  useEffect(() => {
    if (!data || p.current) return;
    const all = data.teams.flatMap((t) => t.channels.map((c) => c.id));
    const last = Number(localStorage.getItem("ondura.meet.teamChannel")) || 0;
    const pick = all.includes(last) ? last : all[0];
    if (pick) p.onOpen(pick);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (p.current) localStorage.setItem("ondura.meet.teamChannel", String(p.current));
  }, [p.current]);
  const fold = (id: number) => {
    const next = { ...folded, [id]: !folded[id] };
    setFolded(next);
    localStorage.setItem("ondura.meet.teamFold", JSON.stringify(next));
  };
  const run = (x: Promise<unknown>) => x.then(load).catch(report);

  const teamMenu = (t: Team): MenuEntry[] => {
    const own = t.role === "owner";
    return [
      t.role !== "viewer" && { label: tl("Kanal hinzufügen"), icon: <Add20Regular />, onClick: () => setDialog({ kind: "channel", team: t }) },
      { label: own ? tl("Team verwalten") : tl("Mitglieder"), icon: <People16Regular />, onClick: () => setDialog({ kind: "members", team: t }) },
      { label: tl("Website des Teams öffnen"), icon: <Globe16Regular />, onClick: () => void openSite(t.id).catch(report) },
      own && { label: tl("Team bearbeiten"), icon: <Edit16Regular />, onClick: () => setDialog({ kind: "edit", team: t }) },
      "divider",
      {
        label: tl("Team verlassen"),
        icon: <DoorArrowLeft16Regular />,
        onClick: () =>
          void askConfirm(tl("Team verlassen"), tl("„{0}“ verlassen? Sie sehen dann seine Kanäle, Dateien und Website nicht mehr.", t.name), tl("Verlassen")).then((yes) => void (yes && run(api.leaveTeam(t.id)))),
      },
      own && {
        label: tl("Team löschen"),
        icon: <Delete16Regular />,
        onClick: () =>
          void askConfirm(tl("Team löschen"), tl("„{0}“ mit Kanälen, Listen und Seiten löschen? Die Bibliotheken bleiben.", t.name), tl("Löschen")).then((yes) => void (yes && run(api.deleteTeam(t.id)))),
      },
    ];
  };
  const channelMenu = (t: Team, c: TeamChannel): MenuEntry[] => {
    const general = t.channels[0]?.id === c.id;
    return [
      c.muted ? { label: tl("Stummschaltung aufheben"), icon: <Alert16Regular />, onClick: () => void run(api.settings(c.id, { muted: false })) } : { label: tl("Stummschalten"), icon: <AlertOff16Regular />, onClick: () => void run(api.settings(c.id, { muted: true })) },
      c.unread > 0 ? { label: tl("Als gelesen markieren"), icon: <MailRead16Regular />, onClick: () => void run(api.settings(c.id, { unread: false })) } : { label: tl("Als ungelesen markieren"), icon: <MailUnread16Regular />, onClick: () => void run(api.settings(c.id, { unread: true })) },
      { label: tl("Dateien dieses Kanals"), icon: <Folder16Regular />, onClick: () => (localStorage.setItem(CHANNEL_TAB_KEY, String(c.id)), p.onOpen(c.id)) },
      t.role !== "viewer" && !general && { label: tl("Kanal umbenennen"), icon: <Edit16Regular />, onClick: () => setDialog({ kind: "rename", channel: c }) },
      t.role === "owner" && !general && "divider",
      t.role === "owner" &&
        !general && {
          label: tl("Kanal löschen"),
          icon: <Delete16Regular />,
          onClick: () => void askConfirm(tl("Kanal löschen"), tl("Den Kanal „{0}“ mit allen Beiträgen löschen? Sein Ordner in der Bibliothek bleibt.", c.name), tl("Löschen")).then((yes) => void (yes && run(api.deleteChannel(c.id)))),
        },
    ];
  };
  const menuButton = (items: () => MenuEntry[]) => (
    <Tooltip content={tl("Weitere Optionen")} relationship="label">
      <Button
        className={mergeClasses(s.menu, "teams-menu")}
        size="small"
        appearance="subtle"
        icon={<MoreHorizontal16Regular />}
        onClick={(e) => {
          e.stopPropagation();
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          openContextMenu({ clientX: r.left, clientY: r.bottom, preventDefault: () => {} }, items());
        }}
      />
    </Tooltip>
  );

  const q = (find ?? "").trim().toLowerCase();
  const shown = (data?.teams ?? []).map((t) => ({ t, chans: t.channels.filter((c) => !q || t.name.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)) })).filter((x) => x.chans.length);
  const created = (r: { chat: number }) => (setDialog(null), load().then(() => p.onOpen(r.chat)));
  return (
    <nav className={s.list} aria-label={tl("Teams")}>
      <div className={s.head}>
        <span className={s.title}>{tl("Teams")}</span>
        <Tooltip content={tl("Teams und Kanäle suchen")} relationship="label">
          <Button appearance={find !== null ? "secondary" : "subtle"} icon={<Search20Regular />} onClick={() => setFind(find === null ? "" : null)} />
        </Tooltip>
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Tooltip content={tl("Team beitreten oder erstellen")} relationship="label">
              <Button appearance="subtle" icon={<Add20Regular />} />
            </Tooltip>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem icon={<PeopleTeamAdd20Regular />} onClick={() => setDialog({ kind: "create" })}>
                {tl("Team erstellen")}
              </MenuItem>
              {!!data?.sites.length && (
                <MenuItem icon={<Globe20Regular />} onClick={() => setDialog({ kind: "fromSite" })}>
                  {tl("Team aus einer Website erstellen")}
                </MenuItem>
              )}
            </MenuList>
          </MenuPopover>
        </Menu>
      </div>
      {find !== null && <div data-surface="bar" className={s.search} style={{ display: "grid" }}><Input value={find} onChange={(_, d) => setFind(d.value)} placeholder={tl("Teams und Kanäle suchen")} contentBefore={<Search16Regular />} autoFocus /></div>}
      <div className={s.scroll} data-list="teams" data-mark="::after">
        {!data && !error && <Spinner size="small" style={{ marginTop: 24 }} />}
        {error && (
          <MessageBar intent="warning" style={{ margin: 12 }}>
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}
        {data && !data.teams.length && (
          <div className={s.empty}>
            <PeopleTeam24Regular style={{ fontSize: 40, color: tokens.colorBrandForeground1 }} />
            <Text weight="semibold">{tl("Sie sind noch in keinem Team")}</Text>
            <Text size={200}>{tl("Ein Team bringt Leute zusammen: Kanäle für Unterhaltungen, gemeinsame Dateien und eine eigene Website.")}</Text>
            <Button appearance="primary" icon={<PeopleTeamAdd20Regular />} onClick={() => setDialog({ kind: "create" })}>
              {tl("Team erstellen")}
            </Button>
          </div>
        )}
        {data && !!data.teams.length && <div className={s.section}>{tl("Ihre Teams")}</div>}
        {shown.map(({ t, chans }) => {
          const closed = !!folded[t.id] && !q;
          return (
            <div key={t.id}>
              <div role="button" tabIndex={0} data-row={`/${t.id}`} className={s.team} onClick={() => fold(t.id)} onKeyDown={(e) => e.key === "Enter" && fold(t.id)} onContextMenu={(e) => openContextMenu(e, teamMenu(t))} aria-expanded={!closed} title={t.description || t.name}>
                <span className={s.chev}>{closed ? <ChevronRight12Regular /> : <ChevronDown12Regular />}</span>
                <SiteLogo name={t.name} size={28} />
                <span className={mergeClasses(s.teamName, closed && t.channels.some((c) => c.unread && !c.muted) && s.unread)}>{t.name}</span>
                {menuButton(() => teamMenu(t))}
              </div>
              {!closed &&
                chans.map((c) => (
                  <div role="button" tabIndex={0} key={c.id} data-row={c.id} data-on={c.id === p.current || undefined} className={mergeClasses(s.channel, c.id === p.current && s.channelOn)} onClick={() => p.onOpen(c.id)} onKeyDown={(e) => e.key === "Enter" && p.onOpen(c.id)} onContextMenu={(e) => openContextMenu(e, channelMenu(t, c))} title={c.name}>
                    <span className={mergeClasses(s.channelName, c.unread > 0 && !c.muted && s.unread)}>{c.name}</span>
                    {c.muted && <AlertOff16Regular className={s.muted} />}
                    {c.unread > 0 && !c.muted && <CounterBadge count={c.unread} data-pop={c.unread} size="small" overflowCount={99} />}
                    {menuButton(() => channelMenu(t, c))}
                  </div>
                ))}
            </div>
          );
        })}
        {data && !!data.teams.length && !shown.length && <Text className={s.muted} style={{ display: "block", padding: 16 }}>{tl("Keine Treffer")}</Text>}
      </div>
      {(dialog?.kind === "create" || dialog?.kind === "edit") && (
        <TeamDialog
          team={dialog.kind === "edit" ? dialog.team : null}
          onClose={() => setDialog(null)}
          onSave={async (name, description) => {
            if (dialog.kind === "edit") {
              await api.editTeam(dialog.team.id, name, description);
              setDialog(null);
              await load();
            } else await created(await api.createTeam(name, description, lang()));
          }}
        />
      )}
      {dialog?.kind === "fromSite" && data && <FromSiteDialog sites={data.sites} onClose={() => setDialog(null)} onSave={async (site) => created(await api.enableTeam(site, lang()))} />}
      {dialog?.kind === "channel" && (
        <NameDialog
          title={tl("Kanal zu „{0}“ hinzufügen", dialog.team.name)}
          hint={tl("Alle im Team können darin lesen und schreiben. Seine Dateien liegen in einem gleichnamigen Ordner in der Bibliothek des Teams.")}
          label={tl("Name des Kanals")}
          action={tl("Hinzufügen")}
          value=""
          onClose={() => setDialog(null)}
          onSave={async (name) => {
            const r = await api.addChannel(dialog.team.id, name);
            setDialog(null);
            await load();
            p.onOpen(r.id);
          }}
        />
      )}
      {dialog?.kind === "rename" && (
        <NameDialog
          title={tl("Kanal umbenennen")}
          label={tl("Name des Kanals")}
          action={tl("Speichern")}
          value={dialog.channel.name}
          onClose={() => setDialog(null)}
          onSave={async (name) => {
            await api.rename(dialog.channel.id, name);
            setDialog(null);
            await load();
          }}
        />
      )}
      {dialog?.kind === "members" && <TeamMembersDialog account={p.account} team={dialog.team} onClose={() => (setDialog(null), void load())} />}
    </nav>
  );
}

/** Opens a team's site in the Sites app. */
async function openSite(site: number) {
  try {
    localStorage.setItem(OPEN_SITE_KEY, JSON.stringify({ site, at: Date.now() }));
  } catch {
    /* storage unavailable */
  }
  const { api } = await import("../../lib/api");
  await api.openApp("sites");
}

/** Asked by the channel menu's "Files of this channel" for the next channel that opens. */
export const CHANNEL_TAB_KEY = "ondura.meet.channelFiles";

function TeamDialog({ team, onClose, onSave }: { team: Team | null; onClose: () => void; onSave: (name: string, description: string) => Promise<unknown> }) {
  const [name, setName] = useState(team?.name ?? "");
  const [description, setDescription] = useState(team?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    onSave(name.trim(), description.trim()).catch((e) => (setError(errorMessage(e)), setBusy(false)));
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <DialogBody>
          <DialogTitle>{team ? tl("Team bearbeiten") : tl("Team erstellen")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {!team && <Text>{tl("Ein Team bekommt einen Kanal „Allgemein“, eine Bibliothek für Dateien, eine Aufgabenliste, Teamnotizen und eine eigene Website. Personen fügen Sie danach hinzu.")}</Text>}
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <Field label={tl("Name des Teams")} required>
              <Input value={name} maxLength={80} autoFocus onChange={(_, d) => setName(d.value)} onKeyDown={(e) => e.key === "Enter" && save()} />
            </Field>
            <Field label={tl("Beschreibung (optional)")}>
              <Textarea value={description} resize="vertical" onChange={(_, d) => setDescription(d.value)} />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" disabled={!name.trim() || busy} onClick={save}>
              {team ? tl("Speichern") : tl("Erstellen")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function FromSiteDialog({ sites, onClose, onSave }: { sites: { id: number; name: string }[]; onClose: () => void; onSave: (site: number) => Promise<unknown> }) {
  const [site, setSite] = useState(sites[0]?.id ?? 0);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <DialogBody>
          <DialogTitle>{tl("Team aus einer Website erstellen")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Text>{tl("Die Website bekommt einen Kanal „Allgemein“. Ihre Mitglieder sind dann die Mitglieder des Teams, ihre Bibliotheken seine Dateien.")}</Text>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <Field label={tl("Website")}>
              <Dropdown value={sites.find((x) => x.id === site)?.name ?? ""} selectedOptions={[String(site)]} onOptionSelect={(_, d) => setSite(Number(d.optionValue))}>
                {sites.map((x) => (
                  <Option key={x.id} value={String(x.id)}>
                    {x.name}
                  </Option>
                ))}
              </Dropdown>
            </Field>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" disabled={!site} onClick={() => void onSave(site).catch((e) => setError(errorMessage(e)))}>
              {tl("Erstellen")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function NameDialog(p: { title: string; hint?: string; label: string; action: string; value: string; onClose: () => void; onSave: (name: string) => Promise<unknown> }) {
  const [name, setName] = useState(p.value);
  const [error, setError] = useState<string | null>(null);
  const save = () => name.trim() && void p.onSave(name.trim()).catch((e) => setError(errorMessage(e)));
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && p.onClose()}>
      <DialogSurface style={{ maxWidth: 440 }}>
        <DialogBody>
          <DialogTitle>{p.title}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {p.hint && <Text>{p.hint}</Text>}
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            <Field label={p.label} required>
              <Input value={name} maxLength={60} autoFocus onChange={(_, d) => setName(d.value)} onKeyDown={(e) => e.key === "Enter" && save()} />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button onClick={p.onClose}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" disabled={!name.trim()} onClick={save}>
              {p.action}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** The team's members and owners: the member list of its site. */
function TeamMembersDialog({ account, team, onClose }: { account: OnduraAccount; team: Team; onClose: () => void }) {
  const sites = useMemo(() => sitesApi(account.key), [account.key]);
  const [site, setSite] = useState<SiteDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void sites.site(team.id).then(setSite, (e) => setError(errorMessage(e))), [sites, team.id]);
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 760 }}>
        <DialogBody>
          <DialogTitle action={<Button appearance="subtle" icon={<Dismiss16Regular />} aria-label={tl("Schließen")} onClick={onClose} />}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
              <SiteLogo name={team.name} size={28} />
              {team.name}
            </span>
          </DialogTitle>
          <DialogContent>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {!site && !error && <Spinner size="small" />}
            {site && <MembersView api={sites} site={site} onChanged={(members) => setSite({ ...site, members })} />}
          </DialogContent>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** A channel's Files tab: its folder in the team's library, as in Sites. */
export function ChannelFilesTab({ api, account, chat, report }: { api: MeetApi; account: OnduraAccount; chat: number; report: (e: unknown) => void }) {
  const s = useStyles();
  const sites = useMemo(() => sitesApi(account.key), [account.key]);
  const [where, setWhere] = useState<ChannelFiles | null>(null);
  const [doc, setDoc] = useState<DriveEntry | null>(null);
  useEffect(() => void api.channelFiles(chat, lang()).then(setWhere, report), [api, chat]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!where) return <Spinner size="small" style={{ marginTop: 24 }} />;
  if (!where.drive || !where.folder)
    return (
      <div className={s.empty} style={{ alignItems: "center", margin: "auto", maxWidth: 420, textAlign: "center" }}>
        <PeopleTeam20Regular />
        <Text>{tl("Dieser Kanal hat noch keinen Dateiordner. Jemand, der die Bibliothek des Teams bearbeiten darf, legt ihn an, indem er diesen Tab öffnet.")}</Text>
      </div>
    );
  if (doc) return <DocEditor key={doc.id} api={sites} account={account} entry={doc} onClose={() => setDoc(null)} />;
  return (
    <div className={s.files}>
      <LibraryPage key={where.folder} api={sites} account={account} drive={where.drive} name={where.name ?? ""} role={where.role} folder={where.folder} onOpenDoc={setDoc} />
    </div>
  );
}

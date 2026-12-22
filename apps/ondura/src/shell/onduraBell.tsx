// The notices of the Ondura account (mentions, shares, assigned tasks,
// approvals, missed calls …) as a bell in the header of every app, like the
// notification bell of Office. Shown only with an Ondura account.

import { useCallback, useEffect, useState } from "react";
import { Button, CounterBadge, Popover, PopoverSurface, PopoverTrigger, Spinner, Text, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { Alert20Regular } from "@fluentui/react-icons";
import { api, isTauri } from "../lib/api";
import { LOCALE, tl } from "../lib/i18n";
import { onduraApi, primaryOndura, type OnduraAccount } from "../lib/ondura";
import { table } from "../lib/table";

interface Notice {
  id: number;
  kind: string;
  actor: string;
  subject: string;
  detail: string;
  link: string;
  created: number;
  read: boolean;
}

const useStyles = makeStyles({
  wrap: { position: "relative", display: "inline-flex" },
  badge: { position: "absolute", top: "2px", right: "2px", pointerEvents: "none" },
  surface: { width: "360px", maxHeight: "480px", display: "flex", flexDirection: "column", padding: 0 },
  head: { display: "flex", alignItems: "center", padding: "10px 12px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  list: { overflowY: "auto", flex: 1 },
  item: { display: "flex", flexDirection: "column", gap: "2px", padding: "8px 12px", cursor: "pointer", borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, ":hover": { background: tokens.colorNeutralBackground1Hover } },
  unread: { borderLeft: `3px solid ${tokens.colorBrandBackground}`, paddingLeft: "9px" },
  muted: { color: tokens.colorNeutralForeground3 },
});

/** One line for a notice, by kind. */
function describe(n: Notice): string {
  const t: Record<string, string> = table({
    mention: tl("{0} hat Sie in „{1}“ erwähnt", n.actor, n.subject),
    doc_shared: tl("{0} hat „{1}“ mit Ihnen geteilt", n.actor, n.subject),
    notebook_shared: tl("{0} hat das Notizbuch „{1}“ mit Ihnen geteilt", n.actor, n.subject),
    folder_access: tl("{0} hat Ihnen Zugriff auf „{1}“ gegeben", n.actor, n.subject),
    library_member: tl("{0} hat Sie zur Bibliothek „{1}“ hinzugefügt", n.actor, n.subject),
    site_member: tl("{0} hat Sie zur Website „{1}“ hinzugefügt", n.actor, n.subject),
    calendar_shared: tl("{0} hat den Kalender „{1}“ mit Ihnen geteilt", n.actor, n.subject),
    approval_requested: tl("{0} bittet um Freigabe von „{1}“", n.actor, n.subject),
    approved: tl("{0} hat „{1}“ freigegeben", n.actor, n.subject),
    rejected: tl("{0} hat „{1}“ abgelehnt", n.actor, n.subject),
    task_assigned: tl("{0} hat Ihnen „{1}“ zugewiesen", n.actor, n.subject),
    task_completed: tl("{0} hat „{1}“ erledigt", n.actor, n.subject),
    plan_assigned: tl("{0} hat Ihnen „{1}“ zugewiesen", n.actor, n.subject),
    plan_comment: tl("{0} hat „{1}“ kommentiert", n.actor, n.subject),
    list_comment: tl("{0} hat „{1}“ kommentiert", n.actor, n.subject),
    room_request: tl("{0} möchte den Raum „{1}“ buchen", n.actor, n.subject),
    chat_mention: tl("{0} hat Sie in „{1}“ erwähnt", n.actor, n.subject),
    chat_request: tl("{0} aus einer anderen Organisation möchte mit Ihnen chatten", n.actor),
    call_missed: tl("Verpasster Anruf von {0}", n.actor),
    send_failed: tl("„{0}“ konnte nicht gesendet werden", n.subject),
  });
  return t[n.kind] ?? (n.actor ? `${n.actor}: ${n.subject}` : n.subject);
}

/** The app of the suite that shows a notice's link, if any. */
function appFor(link: string): string | null {
  if (/^\/(meet|chat)/.test(link)) return "meet";
  // `/sharepoint`: the address of Sites before Ondura Server 1.0.112.
  if (/^\/(sites|sharepoint)/.test(link)) return "sites";
  if (/^\/tasks#plan=/.test(link)) return "planner";
  if (/^\/notes/.test(link)) return "notes";
  if (/^\/(mail|calendar|contacts|tasks)/.test(link)) return "mail";
  return null;
}

/** Opens a file of the server in its office app; `false` if there is none. */
async function openServerFile(account: OnduraAccount, item: number): Promise<boolean> {
  try {
    const [{ cloudPath, officeAppFor }, { openDocumentWindow }] = await Promise.all([import("../apps/sites/api"), import("../lib/office")]);
    const it = await onduraApi<{ id: number; drive: number; parent: number | null; kind: "file"; name: string; size: number; updated: number }>(account.key, "GET", "/cloud/office/item", { item });
    const app = officeAppFor(it.name);
    if (!app) return false;
    await openDocumentWindow(app, cloudPath(account.key, it));
    return true;
  } catch {
    return false;
  }
}

const ago = (t: number) => new Date(t * 1000).toLocaleString(LOCALE, { dateStyle: "short", timeStyle: "short" });

export function OnduraBell() {
  const s = useStyles();
  const [account, setAccount] = useState<OnduraAccount | null>(null);
  const [notices, setNotices] = useState<Notice[] | null>(null);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);

  const load = useCallback(async (a: OnduraAccount | null) => {
    if (!a) return;
    try {
      const r = await onduraApi<{ items: Notice[]; unread: number }>(a.key, "GET", "/activity");
      setNotices(r.items);
      setUnread(r.unread);
    } catch {
      /* the server may be unreachable: no bell badge */
    }
  }, []);
  useEffect(() => {
    if (!isTauri) return;
    let current: OnduraAccount | null = null;
    const refresh = () => void primaryOndura().then((a) => ((current = a), setAccount(a), void load(a)));
    refresh();
    const timer = window.setInterval(() => void load(current), 120_000);
    const onFocus = () => void load(current);
    window.addEventListener("ondura-accounts-changed", refresh);
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("ondura-accounts-changed", refresh);
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  if (!account) return null;
  const markAll = async () => {
    await onduraApi(account.key, "POST", "/activity/read", "", {}).catch(() => {});
    await load(account);
  };
  const go = async (n: Notice) => {
    setOpen(false);
    if (!n.read)
      void onduraApi(account.key, "POST", "/activity/read", "", { id: n.id }).then(
        () => load(account),
        () => {},
      );
    // A file (mentions in Office comments): opened in its Ondura app.
    const file = /^\/files#open=(\d+)/.exec(n.link)?.[1];
    if (file && (await openServerFile(account, Number(file)))) return;
    const app = appFor(n.link);
    if (app) await api.openApp(app);
    else await api.openExternal(`${account.server}${n.link || "/"}`);
  };
  return (
    <Popover open={open} onOpenChange={(_, d) => (setOpen(d.open), d.open && void load(account))} positioning="below-end">
      <PopoverTrigger disableButtonEnhancement>
        <span className={s.wrap}>
          <Tooltip content={tl("Benachrichtigungen")} relationship="label">
            <Button appearance="subtle" icon={<Alert20Regular />} />
          </Tooltip>
          {unread > 0 && <CounterBadge className={s.badge} count={unread} size="small" color="danger" />}
        </span>
      </PopoverTrigger>
      <PopoverSurface className={s.surface}>
        <div className={s.head}>
          <Text weight="semibold" style={{ flex: 1 }}>
            {tl("Benachrichtigungen")}
          </Text>
          {unread > 0 && (
            <Button size="small" appearance="transparent" onClick={() => void markAll()}>
              {tl("Alle als gelesen markieren")}
            </Button>
          )}
        </div>
        <div className={s.list}>
          {!notices && <Spinner size="small" style={{ margin: 16 }} />}
          {notices?.length === 0 && (
            <Text className={s.muted} style={{ display: "block", padding: 16 }}>
              {tl("Keine Benachrichtigungen.")}
            </Text>
          )}
          {notices?.map((n) => (
            <div key={n.id} className={mergeClasses(s.item, !n.read && s.unread)} onClick={() => void go(n)}>
              <Text weight={n.read ? "regular" : "semibold"}>{describe(n)}</Text>
              {n.detail && (
                <Text size={200} truncate wrap={false} className={s.muted}>
                  {n.detail}
                </Text>
              )}
              <Text size={100} className={s.muted}>
                {ago(n.created)}
              </Text>
            </div>
          ))}
        </div>
      </PopoverSurface>
    </Popover>
  );
}

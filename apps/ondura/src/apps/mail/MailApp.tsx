import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, MessageBar, MessageBarActions, MessageBarBody, MessageBarTitle, Text, makeStyles, tokens } from "@fluentui/react-components";
import { Archive24Regular, Delete24Regular, Dismiss24Regular, Flag24Regular, MailRead24Regular, PersonAdd24Regular } from "@fluentui/react-icons";
import type { Account, AccountStatus, AppSettings, Folder, FollowUp, MessageDetail, MessageSummary, OutgoingMessage } from "../../lib/types";
import { parseMailto } from "../../lib/mailto";
import { pickSaveFile } from "../../lib/files";
import { api, errorMessage, isTauri } from "../../lib/api";
import { SuiteHeader } from "../../shell/SuiteHeader";
import { AppRail } from "../../shell/AppRail";
import { useNotify } from "../../shell/notify";
import { useSendWithUndo } from "./undoSend";
import { MESSAGE_DRAG, onComposeRequest, onOpenMessage } from "../../lib/bus";
import { splashDone } from "../../shell/splash";
import { AppTile, suiteApp, useModuleActive } from "../../suite";
import { FolderPane } from "./FolderPane";
import { MessageList, type MessageSort } from "./MessageList";
import { ReadingPane } from "./ReadingPane";
import { Ribbon, type ReadingPanePosition } from "./Ribbon";
import { Compose, type ComposeMode, type ComposeState } from "./Compose";
import { AccountDialog } from "./AccountDialog";
import { SettingsDialog } from "./SettingsDialog";
import { OutboxDialog, ReauthDialog } from "./AccountDialogs";
import { AutoReplyDialog } from "./AutoReplyDialog";
import { MailboxTransferDialog, type TransferMode } from "./MailboxTransferDialog";
import { SharedMailboxDialog } from "./SharedMailboxDialog";
import { tl, LOCALE } from "../../lib/i18n";
import { folderLabel } from "../../lib/format";
import { openContextMenu, type MenuEntry } from "../../shell/contextMenu";
import { EventEditor, type EditorTarget } from "../calendar/EventEditor";
import { nextSlot } from "../calendar/suggest";
import { pim, type Collection } from "../../lib/pim";
import { meetingFromMessage } from "../../lib/meeting";
import { writable } from "../pim/usePim";
import { FollowUpDialog, followUpMenu } from "./followUp";
import { QuickStepsDialog, SnoozeDialog, SweepDialog, actionLabel, loadQuickSteps, printMessage, snoozeMenu, taskFromMessage, type QuickStep } from "./MailExtras";
import { setCategoryColors } from "../../lib/categories";
import { FocusedSendersDialog, QuarantineDialog, RecallDialog, useQuarantine, useServerQuickSteps } from "./onduraMail";
import { onduraApi, onduraFor, onduraMailbox, onduraOfMailbox, type OnduraAccount } from "../../lib/ondura";
import { CloudSignInDialog } from "../../shell/cloud";

const useStyles = makeStyles({
  root: { height: "100vh", display: "flex", flexDirection: "column", backgroundColor: tokens.colorNeutralBackground3 },
  // Reading pane while several messages are selected.
  multi: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "16px", padding: "24px" },
  multiActions: { display: "flex", flexWrap: "wrap", gap: "8px", justifyContent: "center" },
  body: { flex: 1, display: "flex", minHeight: 0 },
  main: { flex: 1, display: "flex", flexDirection: "column", minWidth: 0 },
  panes: { flex: 1, display: "flex", minHeight: 0, padding: "8px", gap: "8px" },
  content: { flex: 1, display: "flex", gap: "8px", minWidth: 0, minHeight: 0 },
  autoReplyBar: { margin: "8px 8px 0 8px" },
  welcome: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "12px", textAlign: "center" },
});

const PANE_KEY = "ondura-mail.readingPane";
const FOCUS_KEY = "ondura-mail.focusedInbox";
/** Virtual folder with the snoozed messages of all accounts. */
const SNOOZED = "__snoozed__";
const CONV_KEY = "ondura-mail.conversations";

function loadConversations(): boolean {
  try {
    return localStorage.getItem(CONV_KEY) !== "off";
  } catch {
    return true;
  }
}
const PAGE = 100;

function loadPanePosition(): ReadingPanePosition {
  try {
    return (localStorage.getItem(PANE_KEY) as ReadingPanePosition) || "right";
  } catch {
    return "right";
  }
}

export function MailApp() {
  const s = useStyles();
  const notify = useNotify();
  const active = useModuleActive("mail");
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [folders, setFolders] = useState<Record<string, Folder[]>>({});
  const [statuses, setStatuses] = useState<Record<string, AccountStatus>>({});
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageSummary[]>([]);
  // The folder (and tab) or search the messages in the list belong to.
  const [listed, setListed] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [olderState, setOlderState] = useState<"idle" | "loading" | "done">("idle");
  const [listLoading, setListLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Multi-selection (Strg/Umschalt+Klick, Strg+A): two or more ids; the
  // reading pane then shows the selection instead of one message.
  const [picked, setPicked] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);
  const [detail, setDetail] = useState<MessageDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [compose, setCompose] = useState<ComposeState | null>(null);
  // mailto: link Ondura was started with (default email app); later links
  // arrive as an event while the window is open.
  const [mailto, setMailto] = useState<string | null>(() => (window as { __ONDURA_MAILTO__?: string }).__ONDURA_MAILTO__ ?? null);
  const [syncing, setSyncing] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [showFolders, setShowFolders] = useState(true);
  const [accountDialog, setAccountDialog] = useState(false);
  const [settingsFor, setSettingsFor] = useState<{ accountId: string | null } | null>(null);
  const [reauth, setReauth] = useState<Account | null>(null);
  const [signInAgain, setSignInAgain] = useState<{ email: string; server: string } | null>(null);
  const [outboxFor, setOutboxFor] = useState<Account | null>(null);
  const [readingPane, setReadingPane] = useState<ReadingPanePosition>(loadPanePosition);
  const [conversations, setConversations] = useState(loadConversations);
  const [thread, setThread] = useState<MessageSummary[]>([]);
  const [threadCounts, setThreadCounts] = useState<Record<string, number>>({});
  const [knownCategories, setKnownCategories] = useState<string[]>([]);
  const [serverSearch, setServerSearch] = useState<"idle" | "loading" | "done">("idle");
  const [autoReplyFor, setAutoReplyFor] = useState<{ accountId: string | null } | null>(null);
  const [transfer, setTransfer] = useState<{ account: Account; mode: TransferMode } | null>(null);
  const [sharedOpen, setSharedOpen] = useState(false);
  /** Accounts whose automatic replies are on (checked once per load). */
  const [autoReplyOn, setAutoReplyOn] = useState<Record<string, boolean>>({});
  const [settingsTab, setSettingsTab] = useState<"general" | "accounts" | "rules" | undefined>(undefined);
  const [focusedInbox, setFocusedInbox] = useState(() => {
    try {
      return localStorage.getItem(FOCUS_KEY) !== "off";
    } catch {
      return true;
    }
  });
  const [focusTab, setFocusTab] = useState<"focused" | "other">("focused");
  const [focusUnread, setFocusUnread] = useState<[number, number]>([0, 0]);
  const [snoozedCount, setSnoozedCount] = useState(0);
  const [snoozeFor, setSnoozeFor] = useState<MessageSummary | null>(null);
  const [sweepFor, setSweepFor] = useState<MessageSummary | null>(null);
  // Ondura Server accounts: recalling sent mail, the quarantine.
  const [recall, setRecall] = useState<{ message: MessageSummary; ondura: OnduraAccount } | null>(null);
  const [quarantineFor, setQuarantineFor] = useState<Account | null>(null);
  const [onduraIds, setOnduraIds] = useState<Set<string>>(new Set());
  const quarantine = useQuarantine(accounts ?? []);
  useEffect(() => {
    let live = true;
    void Promise.all((accounts ?? []).map(async (a) => ((await onduraFor(a.email).catch(() => null))?.mail ? a.id : null))).then((ids) => live && setOnduraIds(new Set(ids.filter((x): x is string => !!x))));
    return () => {
      live = false;
    };
  }, [accounts]);
  const [quickSteps, setQuickSteps] = useState<QuickStep[]>(loadQuickSteps);
  const [quickStepsOpen, setQuickStepsOpen] = useState(false);
  const [sendersOpen, setSendersOpen] = useState(false);
  // Outlook parity: arrangement, preview lines, density, reading zoom, folder dialogs.
  const [sort, setSort] = useState<{ by: MessageSort; desc: boolean }>({ by: "date", desc: true });
  const [showPreview, setShowPreview] = useState(() => {
    try {
      return localStorage.getItem("ondura.mail.preview") !== "off";
    } catch {
      return true;
    }
  });
  const [compact, setCompact] = useState(() => {
    try {
      return localStorage.getItem("ondura.mail.compact") === "on";
    } catch {
      return false;
    }
  });
  const [readZoom, setReadZoom] = useState(1);
  const [folderPrompt, setFolderPrompt] = useState<null | { mode: "new" | "newSub" | "rename"; folder: Folder }>(null);

  const allFolders = useMemo(() => Object.values(folders).flat(), [folders]);
  const serverSteps = useServerQuickSteps(accounts, onduraIds, folders);
  const currentFolder = allFolders.find((f) => f.id === folderId) ?? null;
  const focusActive = focusedInbox && currentFolder?.role === "inbox";
  const focusRef = useRef<boolean | null>(null);
  focusRef.current = focusActive ? focusTab === "focused" : null;
  const selected = messages.find((m) => m.id === selectedId) ?? null;
  const multi = picked.length > 1;
  /** What the actions apply to: the selected messages, or the open one. */
  const pickedMessages = multi ? messages.filter((m) => picked.includes(m.id)) : selected ? [selected] : [];
  const folderRef = useRef(folderId);
  folderRef.current = folderId;
  const queryRef = useRef(query);
  queryRef.current = query;
  const limitRef = useRef(limit);
  limitRef.current = limit;
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  /** Messages being deleted / moved right now: a list load that raced the
   * action must not bring them back (and select them). */
  const goneRef = useRef(new Set<string>());
  /** Only the newest list load applies. */
  const loadSeq = useRef(0);

  // ------------------------------------------------------------- loading

  const loadFolders = useCallback(async (accountId: string) => {
    const list = await api.listFolders(accountId);
    setFolders((f) => ({ ...f, [accountId]: list }));
    return list;
  }, []);

  const loadMessages = useCallback(async (fid: string | null = folderRef.current) => {
    const seq = ++loadSeq.current;
    const apply = (list: MessageSummary[]) => {
      if (seq !== loadSeq.current) return;
      const gone = goneRef.current;
      setMessages(gone.size ? list.filter((m) => !gone.has(m.id)) : list);
      setListed(queryRef.current.trim() ? "search" : `${fid}/${focusRef.current}`);
    };
    if (queryRef.current.trim()) {
      apply(await api.search(queryRef.current.trim()));
      return;
    }
    api.snoozed().then((l) => setSnoozedCount(l.length), () => {});
    if (!fid) return setMessages([]);
    setListLoading(true);
    try {
      if (fid === SNOOZED) {
        apply(await api.snoozed());
        return;
      }
      const focused = focusRef.current;
      const list = await api.listMessages(fid, 0, limitRef.current, focused);
      if (focused !== null) api.focusUnread(fid).then(setFocusUnread, () => {});
      if (fid === folderRef.current && focused === focusRef.current) apply(list);
    } finally {
      setListLoading(false);
      splashDone();
    }
  }, []);

  // A mailbox whose sign-in was refused: an Ondura Server mailbox signs in
  // as the suite's Ondura account, so that account signs in again (for
  // every app at once); any other mailbox gets its new password.
  const fixAccount = useCallback((a: Account) => {
    void onduraOfMailbox(a).then((o) => (o ? setSignInAgain(onduraMailbox(a)) : setReauth(a)));
  }, []);

  const loadStatuses = useCallback(async () => {
    const list = await api.accountStatuses();
    setStatuses(Object.fromEntries(list.map((st) => [st.accountId, st])));
  }, []);

  const loadAccounts = useCallback(async () => {
    const list = await api.listAccounts();
    setAccounts(list);
    const all = await Promise.all(list.map((a) => loadFolders(a.id)));
    if (!folderRef.current || !all.flat().some((f) => f.id === folderRef.current)) {
      const inbox = all.flat().find((f) => f.role === "inbox") ?? all.flat()[0];
      setFolderId(inbox?.id ?? null);
      // Without any folder there is no message list to wait for.
      if (!inbox) splashDone();
    }
    loadStatuses().catch(() => {});
    // Remind of switched-on automatic replies (accounts without support are skipped).
    for (const a of list) {
      api.getAutoReply(a.id).then(
        (r) => setAutoReplyOn((m) => ({ ...m, [a.id]: r.enabled })),
        () => {},
      );
    }
    return list;
  }, [loadFolders, loadStatuses]);
  // A signature kept on the Ondura Server (set in the web app) comes along when none is set here.
  const pulledSignatures = useRef(new Set<string>());
  useEffect(() => {
    for (const a of accounts ?? []) {
      if (!onduraIds.has(a.id) || a.signature || pulledSignatures.current.has(a.id)) continue;
      pulledSignatures.current.add(a.id);
      void onduraFor(a.email).then(async (o) => {
        const r = o ? await onduraApi<{ signatures?: Record<string, string> }>(o.key, "GET", "/settings").catch(() => null) : null;
        const sig = r?.signatures?.[""];
        if (sig) await api.updateAccount(a.id, { displayName: a.displayName, signature: sig }).then(() => loadAccounts());
      });
    }
  }, [accounts, onduraIds, loadAccounts]);

  const turnOffAutoReply = async (accountId: string) => {
    try {
      const r = await api.getAutoReply(accountId);
      await api.setAutoReply(accountId, { ...r, enabled: false });
      setAutoReplyOn((m) => ({ ...m, [accountId]: false }));
      notify(tl("Automatische Antworten deaktiviert"), undefined, "success");
    } catch (e) {
      notify(tl("Automatische Antworten"), errorMessage(e), "error");
    }
  };

  useEffect(() => {
    loadAccounts().catch((e) => {
      splashDone();
      notify(tl("Konten konnten nicht geladen werden"), errorMessage(e), "error");
    });
    api.getSettings().then(setSettings).catch(() => {});
  }, [loadAccounts, notify]);

  // An Ondura sign-in in another app brings its mailbox here.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void api.onAccountsAdded(() => void loadAccounts().catch(() => {})).then((u) => (disposed ? u() : (unlisten = u)));
    window.addEventListener("ondura-accounts-changed", onduraChanged);
    function onduraChanged() {
      void loadAccounts().catch(() => {});
    }
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("ondura-accounts-changed", onduraChanged);
    };
  }, [loadAccounts]);

  useEffect(() => {
    setSelectedId(null);
    setDetail(null);
    setLimit(PAGE);
    limitRef.current = PAGE;
    setOlderState("idle");
    loadMessages(folderId);
    if (folderId) api.syncFolder(folderId).catch(() => {});
  }, [folderId, loadMessages]);

  useEffect(() => {
    const t = setTimeout(() => loadMessages(), 200);
    return () => clearTimeout(t);
  }, [query, limit, loadMessages]);

  useEffect(() => setServerSearch("idle"), [query]);

  useEffect(() => {
    setSelectedId(null);
    setDetail(null);
    loadMessages();
  }, [focusTab, focusedInbox, loadMessages]);

  // Categories and their colours; again after each sync (they may have
  // been renamed or recoloured in another app).
  const loadCategories = useCallback(() => {
    api.categories().then((list) => {
      setCategoryColors(list);
      setKnownCategories(list.map((c) => c.name));
    }, () => {});
  }, []);
  useEffect(loadCategories, [loadCategories]);

  // "E-Mail senden" from contacts and other modules.
  useEffect(
    () =>
      onComposeRequest((req) => {
        void api.listAccounts().then((list) => {
          if (!list.length) return setAccountDialog(true);
          setCompose({ mode: "edit", accountId: list[0].id, preset: { to: req.to, cc: [], bcc: [], subject: req.subject ?? "", bodyHtml: "" } });
        });
      }),
    [],
  );

  // "Gekennzeichnete E-Mails" in tasks: show the message in its folder.
  const selectRef = useRef<(m: MessageSummary) => void>(() => {});
  useEffect(
    () =>
      onOpenMessage((id) => {
        void api.getMessage(id).then(
          (d) => {
            setQuery("");
            setCompose(null);
            setFolderId(d.summary.folderId);
            setTimeout(() => selectRef.current(d.summary), 400);
          },
          (e) => notify(tl("Nachricht konnte nicht geladen werden"), errorMessage(e), "error"),
        );
      }),
    [notify],
  );

  // Conversation sizes for the badges in the list (per account of the folder).
  useEffect(() => {
    if (!conversations) return;
    const byAccount = new Map<string, Set<string>>();
    for (const m of messages) if (m.threadKey) (byAccount.get(m.accountId) ?? byAccount.set(m.accountId, new Set()).get(m.accountId)!).add(m.threadKey);
    let cancelled = false;
    Promise.all([...byAccount].map(([acc, keys]) => api.threadCounts(acc, [...keys]).catch(() => ({}) as Record<string, number>))).then((parts) => {
      if (!cancelled) setThreadCounts(Object.assign({}, ...parts));
    });
    return () => {
      cancelled = true;
    };
  }, [messages, conversations]);

  // Live updates from the sync engine.
  useEffect(() => {
    let refresh: ReturnType<typeof setTimeout> | undefined;
    const pending = new Set<string>();
    const scheduleRefresh = (accountId: string) => {
      pending.add(accountId);
      clearTimeout(refresh);
      refresh = setTimeout(() => {
        pending.forEach((id) => loadFolders(id).catch(() => {}));
        pending.clear();
        loadMessages();
      }, 250);
    };
    const accountName = (id: string) => accountsRef.current?.find((a) => a.id === id)?.email ?? "";
    const unlisten = api.onSync((e) => {
      switch (e.type) {
        case "syncStarted":
          setSyncing((s) => new Set(s).add(e.accountId));
          break;
        case "syncFinished":
          loadCategories();
          setSyncing((s) => {
            const n = new Set(s);
            n.delete(e.accountId);
            return n;
          });
          break;
        case "status":
          setStatuses((m) => ({ ...m, [e.status.accountId]: e.status }));
          break;
        case "error":
          // Connection problems are shown at the account; only report others.
          if (!/network|netzwerk|timed out|verbindung/i.test(e.message)) notify(tl("Fehler bei ") + accountName(e.accountId), e.message, "error");
          scheduleRefresh(e.accountId);
          break;
        case "messageSent":
          notify(tl("Nachricht gesendet"), e.subject || undefined, "success");
          scheduleRefresh(e.accountId);
          break;
        case "sendFailed":
          notify(tl("Senden fehlgeschlagen"), `${e.subject}: ${e.message}. Die Nachricht liegt im Postausgang.`, "error");
          break;
        case "foldersChanged":
        case "folderUpdated":
        case "newMail":
          scheduleRefresh(e.accountId);
          break;
      }
    });
    // Changes made in a message window (read, deleted, archived …).
    const unlistenLocal = api.onMailChange((accountId) => scheduleRefresh(accountId));
    return () => {
      clearTimeout(refresh);
      unlisten.then((u) => u());
      unlistenLocal.then((u) => u());
    };
  }, [loadFolders, loadMessages, notify]);

  // ------------------------------------------------------------- actions

  const refreshCounts = (accountId: string) => loadFolders(accountId).catch(() => {});

  const patchMessage = (id: string, patch: Partial<MessageSummary>) =>
    setMessages((list) => list.map((m) => (m.id === id ? { ...m, ...patch } : m)));

  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const setSelectedIdGuard = (id: string, apply: () => void) => {
    if (selectedRef.current === id) apply();
  };

  const select = async (m: MessageSummary) => {
    setSelectedId(m.id);
    setDetailLoading(true);
    setDetail(null);
    try {
      const d = await api.getMessage(m.id);
      const folder = allFolders.find((f) => f.id === m.folderId);
      if (folder?.role === "drafts") {
        // Drafts open in the editor.
        setCompose({ mode: "draft", accountId: m.accountId, original: d });
        return;
      }
      setCompose(null);
      setDetail(d);
      setThread([]);
      if (conversations) api.conversation(m.id).then((t) => setSelectedIdGuard(m.id, () => setThread(t)), () => {});
      if (!m.isRead) {
        patchMessage(m.id, { isRead: true });
        await api.setRead(m.id, true);
        refreshCounts(m.accountId);
      }
      // The body download may have filled in the preview.
      patchMessage(m.id, { preview: d.summary.preview, hasAttachments: d.summary.hasAttachments });
    } catch (e) {
      // Deleted or moved meanwhile (e.g. while many messages are being
      // deleted): drop it from the list quietly instead of an error.
      if (goneRef.current.has(m.id) || /not found|nicht gefunden/i.test(errorMessage(e))) {
        if (selectedRef.current === m.id) {
          setSelectedId(null);
          setDetail(null);
        }
        setMessages((list) => list.filter((x) => x.id !== m.id));
        return;
      }
      if (selectedRef.current === m.id) notify(tl("Nachricht konnte nicht geladen werden"), errorMessage(e), "error");
    } finally {
      setDetailLoading(false);
    }
  };

  selectRef.current = select;

  const run = async (label: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      notify(label, errorMessage(e), "error");
      loadMessages();
    }
  };

  const removeFromList = (m: MessageSummary) => removeManyFromList([m.id]);

  /** Takes messages out of the list at once; when the open one is among
   * them, the next message that is NOT among them opens. */
  const removeManyFromList = (ids: string[]) => {
    const gone = new Set(ids);
    setPicked((p) => p.filter((x) => !gone.has(x)));
    const current = selectedRef.current;
    if (current && gone.has(current)) {
      const idx = messages.findIndex((x) => x.id === current);
      // The first remaining message after the open one, else before it.
      const after = idx < 0 ? undefined : messages.slice(idx + 1).find((x) => !gone.has(x.id));
      const before = idx < 0 ? undefined : messages.slice(0, idx).reverse().find((x) => !gone.has(x.id));
      const neighbour = after ?? before;
      setSelectedId(null);
      setDetail(null);
      if (neighbour) setTimeout(() => selectRef.current(neighbour), 0);
    }
    setMessages((list) => list.filter((x) => !gone.has(x.id)));
  };

  /** Delete / archive / move many messages in one call to the engine. */
  const runBulk = (label: string, ms: MessageSummary[], action: "delete" | "archive" | "move", target?: string) => {
    if (!ms.length) return;
    const ids = ms.map((m) => m.id);
    ids.forEach((id) => goneRef.current.add(id));
    removeManyFromList(ids);
    void (async () => {
      try {
        const out = await api.bulkMessages(ids, action, target);
        if (out.failed) notify(label, tl("{0} von {1} Nachrichten: {2}", out.failed, ids.length, out.error ?? ""), "error");
      } catch (e) {
        notify(label, errorMessage(e), "error");
      } finally {
        ids.forEach((id) => goneRef.current.delete(id));
        new Set(ms.map((m) => m.accountId)).forEach((a) => refreshCounts(a));
        if (target) {
          const f = allFolders.find((x) => x.id === target);
          if (f) refreshCounts(f.accountId);
        }
        loadMessages();
      }
    })();
  };

  const toggleRead = (m: MessageSummary) =>
    run(tl("Status konnte nicht geändert werden"), async () => {
      patchMessage(m.id, { isRead: !m.isRead });
      await api.setRead(m.id, !m.isRead);
      refreshCounts(m.accountId);
    });

  const toggleFlag = (m: MessageSummary) => applyFollowUp([m], m.isFlagged ? "clear" : { start: m.followUp?.start ?? null, due: m.followUp?.due ?? null, done: false });

  /** Zur Nachverfolgung: dates, done or cleared, for every given message. */
  const applyFollowUp = (ms: MessageSummary[], f: FollowUp | "clear") =>
    run(tl("Kennzeichnung fehlgeschlagen"), async () => {
      const patch: Partial<MessageSummary> = f === "clear" ? { isFlagged: false, followUp: { start: null, due: null, done: false } } : { isFlagged: !f.done, followUp: f };
      for (const m of ms) {
        patchMessage(m.id, patch);
        setDetail((d) => (d?.summary.id === m.id ? { ...d, summary: { ...d.summary, ...patch } } : d));
        if (f === "clear") await api.setFlagged(m.id, false);
        else await api.setFollowUp(m.id, f);
      }
    });
  const [followUpCustom, setFollowUpCustom] = useState<MessageSummary[] | null>(null);
  const followUpEntries = (ms: MessageSummary[]) => followUpMenu(ms[0] ?? null, (f) => applyFollowUp(ms, f), () => setFollowUpCustom(ms));

  const del = (m: MessageSummary) =>
    run(tl("Löschen fehlgeschlagen"), async () => {
      removeFromList(m);
      await api.deleteMessage(m.id);
      refreshCounts(m.accountId);
    });

  const archive = (m: MessageSummary) =>
    run(tl("Archivieren fehlgeschlagen"), async () => {
      await api.archiveMessage(m.id);
      removeFromList(m);
      refreshCounts(m.accountId);
    });

  /** Move (or copy) into any folder; other accounts get a copy of the MIME message. */
  const move = (m: MessageSummary, target: string, copy = false) =>
    run(copy ? tl("Kopieren fehlgeschlagen") : tl("Verschieben fehlgeschlagen"), async () => {
      const f = allFolders.find((x) => x.id === target);
      if (copy || (f && f.accountId !== m.accountId)) {
        if (!copy) removeFromList(m);
        await api.copyMessage(m.id, target, copy);
        if (f) refreshCounts(f.accountId);
      } else {
        removeFromList(m);
        await api.moveMessage(m.id, target);
      }
      refreshCounts(m.accountId);
    });

  // Drag and drop: messages from the list onto any folder (Strg: copy),
  // .eml files from the file manager onto a folder (import).
  const dragged = useRef<MessageSummary[]>([]);
  const dragStart = (m: MessageSummary, e: React.DragEvent) => {
    const list = multi && picked.includes(m.id) ? pickedMessages : [m];
    dragged.current = list;
    e.dataTransfer.effectAllowed = "copyMove";
    // Something to carry (some web views start no drag without data).
    e.dataTransfer.setData("text/plain", list.map((x) => x.subject || tl("(Kein Betreff)")).join("\n"));
    // Calendar, tasks and contacts in the app bar take them too.
    e.dataTransfer.setData(MESSAGE_DRAG, JSON.stringify(list.map((x) => x.id)));
    if (list.length > 1) {
      const badge = document.createElement("div");
      badge.textContent = tl("{0} Nachrichten", list.length);
      Object.assign(badge.style, { position: "fixed", top: "-100px", left: "0", padding: "6px 12px", borderRadius: "6px", background: "var(--nx-tint)", color: "#fff", font: "600 13px 'Segoe UI', sans-serif" });
      document.body.appendChild(badge);
      e.dataTransfer.setDragImage(badge, 12, 12);
      setTimeout(() => badge.remove(), 0);
    }
  };
  const canDrop = (f: Folder) => dragged.current.some((m) => m.folderId !== f.id);
  const dropOn = (f: Folder, copy: boolean) => {
    const list = dragged.current;
    dragged.current = [];
    moveMany(list, f.id, copy);
  };

  /** Moves within an account go in one bulk call; copies and moves to
   * another account (fetch + upload each) run one after the other. */
  const moveMany = (ms: MessageSummary[], target: string, copy: boolean) => {
    const f = allFolders.find((x) => x.id === target);
    const list = ms.filter((m) => copy || m.folderId !== target);
    const local = copy || !f ? [] : list.filter((m) => m.accountId === f.accountId);
    const other = list.filter((m) => !local.includes(m));
    if (local.length > 1) runBulk(tl("Verschieben fehlgeschlagen"), local, "move", target);
    else local.forEach((m) => void move(m, target, copy));
    void (async () => {
      for (const m of other) await move(m, target, copy);
    })();
  };
  const dropFiles = (f: Folder, files: File[]) => {
    const eml = files.filter((x) => /\.eml$/i.test(x.name));
    if (!eml.length) {
      notify(tl("Nur .eml-Dateien können in einen Ordner gezogen werden"), undefined, "warning");
      return;
    }
    void run(tl("Import fehlgeschlagen"), async () => {
      const data = await Promise.all(eml.map(async (x) => new Uint8Array(await x.arrayBuffer())));
      await api.importMessages(f.id, data);
      notify(tl("{0} Nachricht(en) importiert", eml.length), folderLabel(f), "success");
      refreshCounts(f.accountId);
      if (f.id === folderId) loadMessages();
    });
  };

  /** Selection in the list: click, Strg+click (toggle), Umschalt+click (range). */
  const listSelect = (m: MessageSummary, mods?: { toggle: boolean; range: boolean }, order?: string[]) => {
    const current = picked.length ? picked : selectedId ? [selectedId] : [];
    let next: string[] | null = null;
    if (mods?.toggle) next = current.includes(m.id) ? current.filter((x) => x !== m.id) : [...current, m.id];
    else if (mods?.range && order) {
      const from = order.indexOf(anchor.current ?? selectedId ?? m.id);
      const to = order.indexOf(m.id);
      if (from >= 0 && to >= 0) next = order.slice(Math.min(from, to), Math.max(from, to) + 1);
    }
    if (!mods?.range) anchor.current = m.id;
    if (next && next.length > 1) {
      setPicked(next);
      return;
    }
    setPicked([]);
    if (next?.length === 0) {
      setSelectedId(null);
      setDetail(null);
      return;
    }
    const only = next?.length === 1 ? (messages.find((x) => x.id === next![0]) ?? m) : m;
    if (only.id !== selectedId || multi) void select(only);
  };

  /** Folders as menu entries: those of `accountId` first, other accounts in submenus. */
  const folderEntries = (accountId: string | null, pick: (folderId: string) => void, exclude?: string): MenuEntry[] => {
    const own = allFolders.filter((f) => f.accountId === accountId && f.id !== exclude).map((f): MenuEntry => ({ label: folderLabel(f), onClick: () => pick(f.id) }));
    const others = (accounts ?? [])
      .filter((a) => a.id !== accountId && allFolders.some((f) => f.accountId === a.id))
      .map((a): MenuEntry => ({ label: a.email, items: allFolders.filter((f) => f.accountId === a.id).map((f): MenuEntry => ({ label: folderLabel(f), onClick: () => pick(f.id) })) }));
    return [...own, own.length > 0 && others.length > 0 && "divider", ...others];
  };

  // Actions on the selection (one or several messages).
  const bulk = {
    del: () => (pickedMessages.length > 1 ? runBulk(tl("Löschen fehlgeschlagen"), pickedMessages, "delete") : pickedMessages.forEach((m) => del(m))),
    archive: () => (pickedMessages.length > 1 ? runBulk(tl("Archivieren fehlgeschlagen"), pickedMessages, "archive") : pickedMessages.forEach((m) => archive(m))),
    move: (target: string, copy = false) => moveMany(pickedMessages, target, copy),
    read: () => {
      const read = pickedMessages.some((m) => !m.isRead);
      pickedMessages.filter((m) => m.isRead !== read).forEach((m) => toggleRead(m));
    },
    flag: () => {
      const flag = pickedMessages.some((m) => !m.isFlagged);
      pickedMessages.filter((m) => m.isFlagged !== flag).forEach((m) => toggleFlag(m));
    },
    /** `next`: the categories chosen for the first message; the change applies to all. */
    categorize: (next: string[]) => {
      const base = pickedMessages[0]?.categories ?? [];
      const added = next.filter((c) => !base.includes(c));
      const removed = base.filter((c) => !next.includes(c));
      pickedMessages.forEach((m) => categorize(m, [...new Set([...(m.categories ?? []).filter((c) => !removed.includes(c)), ...added])]));
    },
  };
  useEffect(() => setPicked([]), [folderId, query]);

  const categorize = (m: MessageSummary, categories: string[]) =>
    run(tl("Kategorie konnte nicht gesetzt werden"), async () => {
      patchMessage(m.id, { categories });
      if (detail?.summary.id === m.id) setDetail({ ...detail, summary: { ...detail.summary, categories } });
      await api.setCategories(m.id, categories);
      setKnownCategories((k) => [...new Set([...k, ...categories])].sort());
    });

  const togglePin = (m: MessageSummary) =>
    run(tl("Anheften fehlgeschlagen"), async () => {
      patchMessage(m.id, { pinned: !m.pinned });
      await api.setPinned(m.id, !m.pinned);
      loadMessages();
    });

  /** The Ondura account through which the server snoozes a message (it comes back also while Ondura is closed). */
  const serverSnooze = async (m: MessageSummary) =>
    onduraIds.has(m.accountId) && /^\d+$/.test(m.remoteId) ? await onduraFor(accounts?.find((a) => a.id === m.accountId)?.email).catch(() => null) : null;
  /** In the server's "Snoozed" folder. */
  const snoozedOnServer = (m: MessageSummary) => onduraIds.has(m.accountId) && folders[m.accountId]?.find((f) => f.id === m.folderId)?.name === "Snoozed";

  const snooze = (m: MessageSummary, at: Date | null) =>
    run(tl("Zurückstellen fehlgeschlagen"), async () => {
      const o = !m.snoozedUntil && (!at || at.getTime() > Date.now() + 90_000) ? await serverSnooze(m) : null;
      if (o && (at || snoozedOnServer(m))) {
        removeFromList(m);
        if (at) await onduraApi(o.key, "POST", "/snooze", {}, { id: Number(m.remoteId), until: Math.floor(at.getTime() / 1000) });
        else await onduraApi(o.key, "POST", "/unsnooze", {}, { id: Number(m.remoteId) });
        if (at) notify(tl("Zurückgestellt bis {0}", at.toLocaleString(LOCALE, { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })), m.subject || undefined, "success");
        api.syncFolder(m.folderId).catch(() => {});
        return;
      }
      if (at) removeFromList(m);
      await api.snooze(m.id, at ? at.toISOString() : null);
      if (at) notify(tl("Zurückgestellt bis {0}", at.toLocaleString(LOCALE, { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })), m.subject || undefined, "success");
      loadMessages();
      refreshCounts(m.accountId);
    });

  const moveFocus = (m: MessageSummary, focused: boolean, always: boolean) =>
    run(tl("Verschieben fehlgeschlagen"), async () => {
      removeFromList(m);
      await api.setFocused(m.id, focused, always);
      // An Ondura Server keeps the choice too (the web app and other devices follow it; "always" makes a sender rule).
      if (onduraIds.has(m.accountId) && /^\d+$/.test(m.remoteId)) {
        const o = await onduraFor(accounts?.find((a) => a.id === m.accountId)?.email).catch(() => null);
        if (o) await onduraApi(o.key, "POST", "/focused/move", {}, { ids: [Number(m.remoteId)], other: !focused, always }).catch(() => {});
      }
      if (folderId) api.focusUnread(folderId).then(setFocusUnread, () => {});
    });

  const ignoreConversation = (m: MessageSummary) =>
    run(tl("Unterhaltung konnte nicht ignoriert werden"), async () => {
      if (!(await api.confirm(tl("Alle Nachrichten dieser Unterhaltung und künftige Antworten werden in „Gelöschte Elemente“ verschoben.")))) return;
      await api.ignoreConversation(m.id);
      setMessages((list) => list.filter((x) => (x.threadKey || x.id) !== (m.threadKey || m.id) || x.accountId !== m.accountId));
      setSelectedId(null);
      setDetail(null);
      refreshCounts(m.accountId);
    });

  const blockSender = (m: MessageSummary) =>
    run(tl("Absender konnte nicht blockiert werden"), async () => {
      const who = m.from?.email;
      if (!who || !(await api.confirm(tl("Nachrichten von {0} künftig direkt in „Junk-E-Mail“ verschieben?", who)))) return;
      await api.blockSender(m.id);
      setMessages((list) => list.filter((x) => x.from?.email.toLowerCase() !== who.toLowerCase()));
      notify(tl("Absender blockiert"), who, "success");
      refreshCounts(m.accountId);
    });

  const print = async (m: MessageSummary) => {
    const d = detail?.summary.id === m.id ? detail : await api.getMessage(m.id).catch(() => null);
    if (d) printMessage(d, !!settings?.loadRemoteImages);
  };

  /** Run a quick step on a message, action by action. */
  const runQuickStep = (step: QuickStep, m: MessageSummary) =>
    run(tl("QuickStep „{0}“ fehlgeschlagen", step.name), async () => {
      let removed = false;
      for (const a of step.actions) {
        if (removed) break;
        switch (a.type) {
          case "markRead":
          case "markUnread":
            await api.setRead(m.id, a.type === "markRead");
            patchMessage(m.id, { isRead: a.type === "markRead" });
            break;
          case "flag":
          case "unflag":
            await api.setFlagged(m.id, a.type === "flag");
            patchMessage(m.id, { isFlagged: a.type === "flag" });
            break;
          case "category":
            if (a.name.trim()) await api.setCategories(m.id, [...new Set([...(m.categories ?? []), a.name.trim()])]);
            break;
          case "reply":
          case "replyAll":
            await composeFor(m, a.type);
            break;
          case "forward": {
            const original = await api.getMessage(m.id);
            setCompose({ mode: "forward", accountId: m.accountId, original, forwardTo: a.to.trim() || undefined });
            break;
          }
          case "move":
            await api.moveMessage(m.id, a.folderId);
            removed = true;
            break;
          case "archive":
            await api.archiveMessage(m.id);
            removed = true;
            break;
          case "delete":
            await api.deleteMessage(m.id);
            removed = true;
            break;
        }
      }
      if (removed) removeFromList(m);
      refreshCounts(m.accountId);
    });

  /** The quick steps for a message: this app's, then those of its Ondura Server (unless one here has the name). */
  const stepsFor = (m: MessageSummary | null | undefined): QuickStep[] => [
    ...quickSteps,
    ...((m && serverSteps[m.accountId]) || []).filter((q) => !quickSteps.some((x) => x.name.toLowerCase() === q.name.toLowerCase())),
  ];

  const quickStepMenu = (m: MessageSummary): MenuEntry[] => [
    ...stepsFor(m).map((q): MenuEntry => ({ label: q.name, onClick: () => runQuickStep(q, m) })),
    "divider",
    { label: tl("QuickSteps verwalten…"), onClick: () => setQuickStepsOpen(true) },
  ];

  const searchServer = async () => {
    const q = query.trim();
    if (!q) return;
    setServerSearch("loading");
    try {
      const hits = await api.searchServer(q);
      if (queryRef.current.trim() !== q) return;
      setMessages((list) => {
        const ids = new Set(list.map((m) => m.id));
        return [...list, ...hits.filter((h) => !ids.has(h.id))].sort((a, b) => b.date.localeCompare(a.date));
      });
      setServerSearch("done");
    } catch (e) {
      setServerSearch("idle");
      notify(tl("Suche auf dem Server fehlgeschlagen"), errorMessage(e), "error");
    }
  };

  /** Reply/forward to a message that is not necessarily open. */
  const composeFor = async (m: MessageSummary, mode: ComposeMode) => {
    const original = detail?.summary.id === m.id ? detail : await api.getMessage(m.id).catch(() => null);
    if (original) setCompose({ mode, accountId: m.accountId, original });
  };

  /** A message in its own window; drafts open for editing as before. */
  const openWindow = (m: MessageSummary) => {
    if (currentFolder?.role === "drafts") return void select(m);
    void api.openMessageWindow(m.id, m.subject || tl("(Kein Betreff)")).catch((e) => notify(tl("Fenster konnte nicht geöffnet werden"), errorMessage(e), "error"));
  };

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void api.onMailto(setMailto).then((u) => (disposed ? u() : (unlisten = u)));
    // "Send e-mail" on a person's card.
    const fromCard = (e: Event) => setMailto((e as CustomEvent<string>).detail);
    window.addEventListener("ondura-mailto", fromCard);
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("ondura-mailto", fromCard);
    };
  }, []);
  useEffect(() => {
    if (!mailto || !accounts?.length) return;
    const preset = parseMailto(mailto);
    setMailto(null);
    if (preset) setCompose({ mode: "new", accountId: currentFolder?.accountId ?? accounts[0].id, preset });
  }, [mailto, accounts, currentFolder]);

  const messageMenu = (m: MessageSummary, e: React.MouseEvent) => {
    if (multi && picked.includes(m.id)) {
      const n = pickedMessages.length;
      const accountId = pickedMessages.every((x) => x.accountId === m.accountId) ? m.accountId : null;
      openContextMenu(e, [
        { label: tl("{0} Nachrichten ausgewählt", n), disabled: true },
        "divider",
        { label: pickedMessages.some((x) => !x.isRead) ? tl("Als gelesen markieren") : tl("Als ungelesen markieren"), onClick: bulk.read },
        { label: pickedMessages.some((x) => !x.isFlagged) ? tl("Kennzeichnen") : tl("Kennzeichnung entfernen"), onClick: bulk.flag },
        { label: tl("Zur Nachverfolgung"), items: followUpEntries(pickedMessages) },
        "divider",
        { label: tl("Verschieben"), items: folderEntries(accountId, (t) => bulk.move(t), folderId ?? undefined) },
        { label: tl("Kopieren"), items: folderEntries(accountId, (t) => bulk.move(t, true)) },
        { label: tl("Archivieren"), onClick: bulk.archive },
        "divider",
        { label: tl("Löschen"), onClick: bulk.del },
      ]);
      return;
    }
    if (m.id !== selectedId || multi) {
      setPicked([]);
      void select(m);
    }
    const targets = folderEntries(m.accountId, (t) => move(m, t), m.folderId);
    const mine = m.categories ?? [];
    const cats = [...new Set([...knownCategories, ...mine])];
    openContextMenu(e, [
      { label: tl("In neuem Fenster öffnen"), onClick: () => openWindow(m) },
      "divider",
      { label: tl("Antworten"), onClick: () => void composeFor(m, "reply") },
      { label: tl("Allen antworten"), onClick: () => void composeFor(m, "replyAll") },
      { label: tl("Weiterleiten"), onClick: () => void composeFor(m, "forward") },
      "divider",
      { label: m.isRead ? tl("Als ungelesen markieren") : tl("Als gelesen markieren"), onClick: () => toggleRead(m) },
      { label: m.isFlagged ? tl("Kennzeichnung entfernen") : tl("Kennzeichnen"), onClick: () => toggleFlag(m) },
      { label: tl("Zur Nachverfolgung"), items: followUpEntries([m]) },
      cats.length > 0 && {
        label: tl("Kategorisieren"),
        items: [
          ...cats.map((c): MenuEntry => ({
            label: `${mine.includes(c) ? "✓ " : ""}${c}`,
            onClick: () => categorize(m, mine.includes(c) ? mine.filter((x) => x !== c) : [...mine, c]),
          })),
          "divider",
          { label: tl("Alle Kategorien entfernen"), disabled: !mine.length, onClick: () => categorize(m, []) },
        ],
      },
      "divider",
      { label: m.pinned ? tl("Lösen") : tl("Anheften"), onClick: () => togglePin(m) },
      {
        label: tl("Als Aufgabe hinzufügen"),
        onClick: () =>
          void taskFromMessage(m).then(
            (list) => notify(tl("Aufgabe angelegt"), tl("In „{0}“", list), "success"),
            (e) => notify(tl("Aufgabe konnte nicht angelegt werden"), errorMessage(e), "error"),
          ),
      },
      { label: tl("Zurückstellen"), items: snoozeMenu((at) => snooze(m, at), () => setSnoozeFor(m), !!m.snoozedUntil || snoozedOnServer(m)) },
      { label: tl("QuickSteps"), items: quickStepMenu(m) },
      "divider",
      { label: tl("Verschieben"), disabled: !targets.length, items: targets },
      { label: tl("Kopieren"), items: folderEntries(m.accountId, (t) => move(m, t, true)) },
      focusActive && {
        label: focusTab === "focused" ? tl("Nach „Sonstige“ verschieben") : tl("Nach „Relevant“ verschieben"),
        items: [
          { label: tl("Nur diese Nachricht"), onClick: () => moveFocus(m, focusTab !== "focused", false) },
          { label: tl("Immer verschieben"), onClick: () => moveFocus(m, focusTab !== "focused", true) },
        ],
      },
      { label: tl("Archivieren"), onClick: () => archive(m) },
      { label: tl("Aufräumen…"), disabled: !m.from, onClick: () => setSweepFor(m) },
      { label: tl("Unterhaltung ignorieren"), onClick: () => ignoreConversation(m) },
      { label: tl("Absender blockieren"), disabled: !m.from, onClick: () => blockSender(m) },
      onduraIds.has(m.accountId) &&
        /^\d+$/.test(m.remoteId) &&
        folders[m.accountId]?.find((f) => f.id === m.folderId)?.role === "sent" && {
          label: tl("Nachricht zurückrufen…"),
          onClick: () => void onduraFor(accounts?.find((a) => a.id === m.accountId)?.email).then((o) => o && setRecall({ message: m, ondura: o })),
        },
      { label: tl("Löschen"), shortcut: tl("Entf"), onClick: () => del(m) },
      "divider",
      { label: tl("Drucken"), shortcut: tl("Strg+P"), onClick: () => void print(m) },
      isTauri && { label: tl("Speichern unter…"), onClick: () => saveEml(m) },
    ]);
  };

  /** Save as .eml (opens in any mail program; drag it back onto a folder to import). */
  const saveEml = (m: MessageSummary) =>
    run(tl("Speichern fehlgeschlagen"), async () => {
      const name = (m.subject || tl("(Kein Betreff)")).replace(/[\\/:*?"<>|]+/g, "_").slice(0, 120);
      const path = await pickSaveFile(name, { name: tl("E-Mail-Nachricht"), extensions: ["eml"] });
      if (!path) return;
      await api.saveMessageEml(m.id, path);
      notify(tl("Nachricht gespeichert"), path, "success");
    });

  // ------------------------------------------------- meetings from mail

  const [eventTarget, setEventTarget] = useState<EditorTarget | null>(null);
  const [eventCalendars, setEventCalendars] = useState<Collection[]>([]);

  /** Opens the appointment editor over the mail view, in the calendar of the current account if there is one. */
  const openEvent = async (extra: Partial<Extract<EditorTarget, { mode: "new" }>>, accountId?: string) => {
    try {
      const cals = writable((await pim.collections()).filter((c) => c.kind === "calendar"));
      if (!cals.length) return notify(tl("Kein Kalender"), tl("Fügen Sie zuerst ein Konto mit Kalender hinzu."), "warning");
      setEventCalendars(cals);
      // Teams meetings need a Microsoft 365 calendar.
      const graph = new Set((accounts ?? []).filter((a) => a.kind.type === "graph").map((a) => a.id));
      if (extra.teams && !cals.some((c) => graph.has(c.accountId))) {
        notify(tl("Teams-Besprechung nicht möglich"), tl("Teams-Besprechungen gibt es mit einem Microsoft-365-Konto. Der Termin wird ohne Teams-Link angelegt."), "info");
      }
      const fits = (c: Collection) => c.accountId === accountId && (!extra.teams || graph.has(c.accountId));
      const own =
        cals.find((c) => fits(c) && c.isDefault) ??
        cals.find(fits) ??
        (extra.teams ? (cals.find((c) => graph.has(c.accountId) && c.isDefault) ?? cals.find((c) => graph.has(c.accountId))) : undefined);
      const start = nextSlot(new Date());
      setEventTarget({ mode: "new", start, end: new Date(start.getTime() + 30 * 60_000), collectionId: own?.id, ...extra });
    } catch (e) {
      notify(tl("Kalender konnte nicht geladen werden"), errorMessage(e), "error");
    }
  };
  const newEvent = (kind: "appointment" | "meeting" | "teams") =>
    void openEvent({ teams: kind === "teams" }, currentFolder?.accountId ?? accounts?.[0]?.id);
  const replyWithMeeting = async () => {
    if (!selected) return;
    const d = detail?.summary.id === selected.id ? detail : await api.getMessage(selected.id).catch(() => null);
    if (!d) return;
    const m = await meetingFromMessage(d);
    void openEvent({ title: m.title, body: m.body, attendees: m.attendees.join(", ") }, d.summary.accountId);
  };

  /** Ordner tab: new/rename/delete folders, mark all read, empty. */
  const folderAction = async (a: "new" | "newSub" | "rename" | "delete" | "markAllRead" | "empty", target?: Folder) => {
    const f = target ?? currentFolder;
    if (!f) return;
    if (a === "new" || a === "newSub" || a === "rename") return setFolderPrompt({ mode: a, folder: f });
    if (a === "delete") {
      if (!(await api.confirm(tl("Ordner „{0}“ mit allen Nachrichten und Unterordnern löschen?", folderLabel(f))))) return;
      return run(tl("Ordner konnte nicht gelöscht werden"), async () => {
        await api.deleteFolder(f.id);
        setFolderId(allFolders.find((x) => x.accountId === f.accountId && x.role === "inbox")?.id ?? null);
        await loadFolders(f.accountId);
      });
    }
    if (a === "markAllRead") {
      return run(tl("Nachrichten konnten nicht als gelesen markiert werden"), async () => {
        await api.markFolderRead(f.id);
        setMessages((ms) => ms.map((m) => (m.folderId === f.id ? { ...m, isRead: true } : m)));
        refreshCounts(f.accountId);
      });
    }
    const permanent = f.role === "trash" || f.role === "junk" || !allFolders.some((x) => x.accountId === f.accountId && x.role === "trash");
    const question = permanent ? tl("Alle Nachrichten in „{0}“ endgültig löschen?", folderLabel(f)) : tl("Alle Nachrichten in „{0}“ in „Gelöschte Elemente“ verschieben?", folderLabel(f));
    if (!(await api.confirm(question))) return;
    return run(tl("Ordner konnte nicht geleert werden"), async () => {
      await api.emptyFolder(f.id);
      setMessages((ms) => ms.filter((m) => m.folderId !== f.id));
      setSelectedId(null);
      setDetail(null);
      refreshCounts(f.accountId);
    });
  };

  /** Postfach › Alle als gelesen markieren: every folder of the account. */
  const markAccountRead = async (a: Account) => {
    if (!(await api.confirm(tl("Alle Nachrichten in allen Ordnern von „{0}“ als gelesen markieren?", a.email)))) return;
    return run(tl("Nachrichten konnten nicht als gelesen markiert werden"), async () => {
      await api.markAccountRead(a.id);
      setMessages((ms) => ms.map((m) => (m.accountId === a.id ? { ...m, isRead: true } : m)));
      refreshCounts(a.id);
    });
  };

  const submitFolderPrompt = (name: string) => {
    const p = folderPrompt;
    setFolderPrompt(null);
    if (!p || !name.trim()) return;
    const f = p.folder;
    void run(p.mode === "rename" ? tl("Ordner konnte nicht umbenannt werden") : tl("Ordner konnte nicht angelegt werden"), async () => {
      if (p.mode === "rename") await api.renameFolder(f.id, name.trim());
      else await api.createFolder(f.accountId, p.mode === "newSub" ? f.id : f.parentId, name.trim());
      await loadFolders(f.accountId);
    });
  };

  /** Junk-E-Mail: into the junk folder of the account, or back to the inbox. */
  const junk = (isJunk: boolean) => {
    const accountId = pickedMessages[0]?.accountId ?? selected?.accountId;
    const target = allFolders.find((x) => x.accountId === accountId && x.role === (isJunk ? "junk" : "inbox"));
    if (!target) return notify(tl("Junk-E-Mail"), isJunk ? tl("Dieses Konto hat keinen Junk-E-Mail-Ordner.") : tl("Posteingang nicht gefunden."), "warning");
    bulk.move(target.id);
  };

  const startCompose = (mode: ComposeMode) => {
    if (!accounts?.length) return setAccountDialog(true);
    const accountId = (mode === "new" ? currentFolder?.accountId : detail?.summary.accountId) ?? accounts[0].id;
    setCompose({ mode, accountId, original: mode === "new" ? undefined : detail ?? undefined });
  };

  const sendWithUndo = useSendWithUndo(useCallback((accountId: string, preset: OutgoingMessage) => setCompose({ mode: "edit", accountId, preset }), []));
  const send = async (accountId: string, message: OutgoingMessage) => {
    try {
      const undoable = await sendWithUndo(accountId, message);
      if (undoable) {
        /* the toast says it */
      } else if (message.sendAt)
        notify(
          tl("Geplant für {0}", new Date(message.sendAt).toLocaleString(LOCALE, { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })),
          tl("{0} wartet im Postausgang.", message.subject || tl("(Kein Betreff)")),
          "success",
        );
      else notify(tl("Wird gesendet…"), message.subject || undefined, "info");
      setCompose(null);
      if (currentFolder?.role === "drafts") loadMessages();
    } catch (e) {
      notify(tl("Senden fehlgeschlagen"), errorMessage(e), "error");
    }
  };

  const saveDraft = async (accountId: string, message: OutgoingMessage) => {
    try {
      await api.saveDraft(accountId, message);
      notify(tl("Entwurf gespeichert"), message.subject || undefined, "success");
      setCompose(null);
      if (currentFolder?.role === "drafts") loadMessages();
    } catch (e) {
      notify(tl("Entwurf konnte nicht gespeichert werden"), errorMessage(e), "error");
    }
  };

  const loadOlder = async () => {
    if (!folderId) return;
    setOlderState("loading");
    try {
      const added = await api.loadOlder(folderId, PAGE);
      if (added === 0) setOlderState("done");
      else {
        setOlderState("idle");
        setLimit((l) => l + added);
      }
    } catch (e) {
      setOlderState("idle");
      notify(tl("Ältere Nachrichten konnten nicht geladen werden"), errorMessage(e), "error");
    }
  };

  const syncAll = () => accounts?.forEach((a) => syncAccount(a));

  const syncAccount = (a: Account) => {
    if (!isTauri) {
      setSyncing((s) => new Set(s).add(a.id));
      setTimeout(() => setSyncing(new Set()), 800);
    }
    api.syncAccount(a.id).catch((e) => notify(tl("Synchronisierung fehlgeschlagen"), errorMessage(e), "error"));
  };

  const removeAccount = (a: Account) =>
    run(tl("Konto konnte nicht entfernt werden"), async () => {
      if (!(await api.confirm(tl("Konto {0} wirklich entfernen? Lokale Daten werden gelöscht, auf dem Server bleibt alles erhalten.", a.email)))) return;
      await api.removeAccount(a.id);
      setFolders(({ [a.id]: _, ...rest }) => rest);
      if (currentFolder?.accountId === a.id) setFolderId(null);
      setSettingsFor(null);
      await loadAccounts();
      notify(tl("Konto entfernt"), a.email, "success");
    });

  /** Puts `a` before `before` (null: at the end), or `by` places up/down. */
  const moveAccount = (a: Account, to: { before: Account | null } | { by: number }) => {
    const list = (accounts ?? []).filter((x) => x.id !== a.id);
    const from = (accounts ?? []).findIndex((x) => x.id === a.id);
    if (from < 0) return;
    let at = "by" in to ? from + to.by : to.before ? list.findIndex((x) => x.id === to.before!.id) : list.length;
    if (at < 0) at = "by" in to ? 0 : list.length;
    at = Math.min(at, list.length);
    if (at === from) return;
    list.splice(at, 0, a);
    setAccounts(list);
    void run(tl("Speichern fehlgeschlagen"), async () => {
      try {
        await api.reorderAccounts(list.map((x) => x.id));
      } finally {
        await loadAccounts();
      }
    });
  };

  // Keyboard shortcuts (Outlook-compatible where possible).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!active) return;
      const target = e.target as HTMLElement;
      if (target.isContentEditable || ["INPUT", "TEXTAREA"].includes(target.tagName) || document.querySelector("[role=dialog]")) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (e.key === "Delete" && pickedMessages.length) bulk.del();
      else if (ctrl && e.shiftKey && e.key.toLowerCase() === "q") (e.preventDefault(), newEvent("meeting"));
      else if (ctrl && e.shiftKey && e.key.toLowerCase() === "a") (e.preventDefault(), newEvent("appointment"));
      else if (ctrl && e.key.toLowerCase() === "a" && !compose && messages.length > 1) (e.preventDefault(), setPicked(messages.map((m) => m.id)));
      else if (e.key === "Escape" && multi) setPicked([]);
      else if (e.key === "Enter" && selected && target.closest("[role=listbox], [role=option]")) openWindow(selected);
      else if (ctrl && e.key.toLowerCase() === "n") (e.preventDefault(), startCompose("new"));
      else if (ctrl && e.shiftKey && e.key.toLowerCase() === "r" && detail) (e.preventDefault(), startCompose("replyAll"));
      else if (ctrl && e.key.toLowerCase() === "r" && detail) (e.preventDefault(), startCompose("reply"));
      else if (ctrl && e.key.toLowerCase() === "f" && detail) (e.preventDefault(), startCompose("forward"));
      else if (ctrl && e.key.toLowerCase() === "q" && pickedMessages.length) (e.preventDefault(), bulk.read());
      else if (ctrl && e.key.toLowerCase() === "p" && detail) (e.preventDefault(), printMessage(detail, !!settings?.loadRemoteImages));
      else if (e.key === "F5" || (ctrl && e.key.toLowerCase() === "m")) (e.preventDefault(), syncAll());
      else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && messages.length && !compose) {
        e.preventDefault();
        const idx = messages.findIndex((m) => m.id === selectedId);
        const next = messages[Math.min(messages.length - 1, Math.max(0, idx + (e.key === "ArrowDown" ? 1 : -1)))];
        setPicked([]);
        if (next && (next.id !== selectedId || multi)) select(next);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ------------------------------------------------------------- render

  const me = accounts?.[0];
  const listTitle = query.trim()
    ? tl("Suchergebnisse für „{0}“", query.trim())
    : folderId === SNOOZED
      ? tl("Zurückgestellt")
      : currentFolder
        ? folderLabel(currentFolder)
        : "";
  const mailApp = suiteApp("mail")!;
  const searching = !!query.trim();

  const right = compose ? (
    <Compose
      key={`${compose.mode}-${compose.original?.summary.id ?? compose.preset?.subject ?? "new"}`}
      state={compose}
      accounts={accounts ?? []}
      loadRemote={!!settings?.loadRemoteImages}
      onSend={send}
      onSaveDraft={saveDraft}
      onClose={() => setCompose(null)}
    />
  ) : multi ? (
    <div className={s.multi} data-surface="card">
      <Text size={500} weight="semibold">
        {tl("{0} Elemente ausgewählt", pickedMessages.length)}
      </Text>
      <div className={s.multiActions}>
        <Button icon={<Delete24Regular />} onClick={bulk.del}>{tl("Löschen")}</Button>
        <Button icon={<Archive24Regular />} onClick={bulk.archive}>{tl("Archivieren")}</Button>
        <Button icon={<MailRead24Regular />} onClick={bulk.read}>
          {pickedMessages.some((m) => !m.isRead) ? tl("Als gelesen markieren") : tl("Als ungelesen markieren")}
        </Button>
        <Button icon={<Flag24Regular />} onClick={bulk.flag}>
          {pickedMessages.some((m) => !m.isFlagged) ? tl("Kennzeichnen") : tl("Kennzeichnung entfernen")}
        </Button>
        <Button icon={<Dismiss24Regular />} appearance="subtle" onClick={() => setPicked([])}>{tl("Auswahl aufheben")}</Button>
      </div>
    </div>
  ) : (
    <ReadingPane
      detail={detail}
      alwaysLoadRemote={settings?.loadRemoteImages}
      loading={detailLoading}
      onReply={startCompose}
      onDelete={() => selected && del(selected)}
      onNotify={notify}
      thread={conversations ? thread : undefined}
      accounts={accounts ?? []}
      onReplyTo={(d, mode) => setCompose({ mode, accountId: d.summary.accountId, original: d })}
      onPrint={() => detail && printMessage(detail, !!settings?.loadRemoteImages)}
    />
  );

  return (
    <div className={s.root}>
      <SuiteHeader
        appName={tl("Ondura Mail")}
        searchPlaceholder={tl("In allen Konten suchen")}
        onSearch={setQuery}
        userName={me?.displayName}
        onSettings={() => setSettingsFor({ accountId: null })}
      />
      <div className={s.body}>
        <AppRail current="mail" />
        <div className={s.main} data-part>
          {accounts && accounts.length === 0 ? (
            <div className={s.welcome}>
              <AppTile app={mailApp} size={72} />
              <Text size={600} weight="semibold">{tl("Willkommen bei Ondura Mail")}</Text>
              <Text>{tl("Fügen Sie ein Konto hinzu – Microsoft 365, Exchange oder IMAP.")}</Text>
              <Button appearance="primary" size="large" icon={<PersonAdd24Regular />} onClick={() => setAccountDialog(true)}>
                {tl("Konto hinzufügen")}
              </Button>
            </div>
          ) : (
            <>
              <Ribbon
                selected={multi ? pickedMessages[0] ?? null : selected}
                folders={allFolders}
                accounts={accounts ?? []}
                syncing={syncing.size > 0}
                onToggleFolders={() => setShowFolders((v) => !v)}
                onNew={() => startCompose("new")}
                onNewEvent={newEvent}
                onReplyMeeting={() => void replyWithMeeting()}
                onReply={startCompose}
                onDelete={bulk.del}
                onArchive={bulk.archive}
                onMove={(target) => bulk.move(target)}
                onCopy={(target) => bulk.move(target, true)}
                onToggleRead={bulk.read}
                onToggleFlag={bulk.flag}
                onFollowUpMenu={(e) => pickedMessages.length > 0 && openContextMenu(e, followUpEntries(pickedMessages))}
                onSync={syncAll}
                onAddAccount={() => setAccountDialog(true)}
                conversations={conversations}
                onToggleConversations={() =>
                  setConversations((v) => {
                    try {
                      localStorage.setItem(CONV_KEY, v ? "off" : "on");
                    } catch {
                      /* ignore */
                    }
                    if (v) setThread([]);
                    return !v;
                  })
                }
                knownCategories={knownCategories}
                onCategoriesChanged={loadCategories}
                onCategorize={bulk.categorize}
                onRules={() => (setSettingsTab("rules"), setSettingsFor({ accountId: null }))}
                onAutoReplies={() => setAutoReplyFor({ accountId: currentFolder?.accountId ?? null })}
                onSharedMailbox={() => setSharedOpen(true)}
                onPin={() => selected && togglePin(selected)}
                onSnoozeMenu={(e) => selected && openContextMenu(e, snoozeMenu((at) => snooze(selected, at), () => setSnoozeFor(selected), !!selected.snoozedUntil || snoozedOnServer(selected)))}
                onSweep={() => selected && setSweepFor(selected)}
                onBlock={() => selected && blockSender(selected)}
                onPrint={() => detail && printMessage(detail, !!settings?.loadRemoteImages)}
                quickSteps={stepsFor(selected).map((q) => ({ id: q.id, name: q.name, title: q.actions.map((a) => actionLabel(a, allFolders)).join(" › ") }))}
                onQuickStep={(id) => {
                  const q = stepsFor(selected).find((x) => x.id === id);
                  if (q && selected) runQuickStep(q, selected);
                }}
                onManageQuickSteps={() => setQuickStepsOpen(true)}
                onFocusedSenders={onduraIds.size ? () => setSendersOpen(true) : undefined}
                focusedInbox={focusedInbox}
                onToggleFocusedInbox={() =>
                  setFocusedInbox((v) => {
                    try {
                      localStorage.setItem(FOCUS_KEY, v ? "off" : "on");
                    } catch {
                      /* ignore */
                    }
                    return !v;
                  })
                }
                onIgnore={() => selected && ignoreConversation(selected)}
                onJunk={junk}
                folder={currentFolder}
                onFolder={(a) => void folderAction(a)}
                onSyncFolder={() => currentFolder && void api.syncFolder(currentFolder.id).then(() => loadMessages())}
                onOutbox={() => {
                  const a = accounts?.find((x) => x.id === currentFolder?.accountId);
                  if (a) setOutboxFor(a);
                }}
                sort={sort}
                onSort={setSort}
                showPreview={showPreview}
                onTogglePreview={() =>
                  setShowPreview((v) => {
                    try {
                      localStorage.setItem("ondura.mail.preview", v ? "off" : "on");
                    } catch {
                      /* ignore */
                    }
                    return !v;
                  })
                }
                compact={compact}
                onToggleCompact={() =>
                  setCompact((v) => {
                    try {
                      localStorage.setItem("ondura.mail.compact", v ? "off" : "on");
                    } catch {
                      /* ignore */
                    }
                    return !v;
                  })
                }
                zoom={readZoom}
                onZoom={setReadZoom}
                readingPane={readingPane}
                onReadingPane={(p) => {
                  setReadingPane(p);
                  try {
                    localStorage.setItem(PANE_KEY, p);
                  } catch {
                    /* ignore */
                  }
                }}
              />
              {currentFolder && autoReplyOn[currentFolder.accountId] && (
                <MessageBar intent="warning" className={s.autoReplyBar}>
                  <MessageBarBody>
                    <MessageBarTitle>{tl("Automatische Antworten")}</MessageBarTitle>
                    {tl("Für")} {accounts?.find((a) => a.id === currentFolder.accountId)?.email} {tl("werden automatische Antworten gesendet.")}
                  </MessageBarBody>
                  <MessageBarActions>
                    <Button size="small" onClick={() => setAutoReplyFor({ accountId: currentFolder.accountId })}>{tl("Bearbeiten")}</Button>
                    <Button size="small" onClick={() => turnOffAutoReply(currentFolder.accountId)}>{tl("Deaktivieren")}</Button>
                  </MessageBarActions>
                </MessageBar>
              )}
              <div className={s.panes}>
                {showFolders && (
                  <FolderPane
                    accounts={accounts ?? []}
                    folders={folders}
                    statuses={statuses}
                    selectedFolderId={searching ? null : folderId}
                    syncing={syncing}
                    canDrop={canDrop}
                    onDrop={dropOn}
                    onDropFiles={dropFiles}
                    onSelect={(f) => {
                      setQuery("");
                      setCompose(null);
                      setFocusTab("focused");
                      setFolderId(f.id);
                    }}
                    quarantine={quarantine.counts}
                    onOpenQuarantine={setQuarantineFor}
                    snoozedCount={snoozedCount}
                    snoozedSelected={!searching && folderId === SNOOZED}
                    onOpenSnoozed={() => (setQuery(""), setCompose(null), setFolderId(SNOOZED))}
                    onAddAccount={() => setAccountDialog(true)}
                    onRemoveAccount={removeAccount}
                    onMoveAccount={moveAccount}
                    onSyncAccount={syncAccount}
                    onFixAccount={fixAccount}
                    onOpenOutbox={setOutboxFor}
                    onAccountSettings={(a) => setSettingsFor({ accountId: a.id })}
                    onMarkAccountRead={(a) => void markAccountRead(a)}
                    onTransfer={(a, mode) => setTransfer({ account: a, mode })}
                    onFolderMenu={(f, a, e) =>
                      openContextMenu(e, [
                        { label: tl("Öffnen"), onClick: () => (setQuery(""), setCompose(null), setFolderId(f.id)) },
                        { label: tl("Jetzt synchronisieren"), onClick: () => syncAccount(a) },
                        "divider",
                        { label: tl("Alle als gelesen markieren"), disabled: !f.unreadCount, onClick: () => void folderAction("markAllRead", f) },
                        "divider",
                        { label: tl("Neuer Unterordner…"), onClick: () => setFolderPrompt({ mode: "newSub", folder: f }) },
                        ...(f.role === "other"
                          ? [
                              { label: tl("Ordner umbenennen…"), onClick: () => setFolderPrompt({ mode: "rename", folder: f }) },
                              { label: tl("Ordner löschen"), onClick: () => void folderAction("delete", f) },
                            ]
                          : []),
                        "divider",
                        { label: tl("Kontoeinstellungen…"), onClick: () => setSettingsFor({ accountId: a.id }) },
                      ])
                    }
                    onAccountMenu={(a, e) =>
                      openContextMenu(e, [
                        { label: tl("Jetzt synchronisieren"), onClick: () => syncAccount(a) },
                        { label: tl("Postausgang"), onClick: () => setOutboxFor(a) },
                        { label: tl("Automatische Antworten"), onClick: () => setAutoReplyFor({ accountId: a.id }) },
                        "divider",
                        { label: tl("Alle als gelesen markieren"), onClick: () => void markAccountRead(a) },
                        "divider",
                        { label: tl("Postfach exportieren…"), onClick: () => setTransfer({ account: a, mode: "export" }) },
                        { label: tl("Postfach importieren…"), onClick: () => setTransfer({ account: a, mode: "import" }) },
                        "divider",
                        { label: tl("Nach oben"), disabled: accounts?.[0]?.id === a.id, onClick: () => moveAccount(a, { by: -1 }) },
                        { label: tl("Nach unten"), disabled: accounts?.[accounts.length - 1]?.id === a.id, onClick: () => moveAccount(a, { by: 1 }) },
                        "divider",
                        { label: tl("Kontoeinstellungen…"), onClick: () => setSettingsFor({ accountId: a.id }) },
                        { label: tl("Konto entfernen"), onClick: () => removeAccount(a) },
                      ])
                    }
                  />
                )}
                <div className={s.content} style={{ flexDirection: readingPane === "bottom" ? "column" : "row" }}>
                  <div style={readingPane === "bottom" ? { height: "40%", display: "flex" } : readingPane === "off" && !compose ? { flex: 1, display: "flex" } : { width: 380, flexShrink: 0, display: "flex" }}>
                    <MessageList
                      shows={listed}
                      sort={sort}
                      showPreview={showPreview}
                      compact={compact}
                      title={listTitle}
                      messages={messages}
                      loading={listLoading}
                      selectedId={multi ? null : selectedId}
                      pickedIds={multi ? new Set(picked) : undefined}
                      onSelect={listSelect}
                      onOpen={openWindow}
                      onDragStart={dragStart}
                      onDragEnd={() => (dragged.current = [])}
                      onDelete={del}
                      onToggleRead={toggleRead}
                      onToggleFlag={toggleFlag}
                      onContextMenu={messageMenu}
                      onTogglePin={togglePin}
                      focusTab={focusActive && !searching ? focusTab : undefined}
                      focusUnread={focusUnread}
                      onFocusTab={setFocusTab}
                      showFrom={currentFolder?.role === "sent" || currentFolder?.role === "drafts" ? "to" : "from"}
                      onEndReached={() => {
                        if (!searching && messages.length >= limit) setLimit((l) => l + PAGE);
                      }}
                      onLoadOlder={!searching && folderId && folderId !== SNOOZED && !focusActive && messages.length < limit ? loadOlder : undefined}
                      olderState={olderState}
                      conversations={conversations && !searching}
                      threadCounts={threadCounts}
                      onSearchServer={searching ? searchServer : undefined}
                      serverSearchState={serverSearch}
                    />
                  </div>
                  {(readingPane !== "off" || compose) && <div data-surface="side" style={{ flex: 1, display: "flex", minWidth: 0, minHeight: 0, zoom: readZoom !== 1 && !compose ? readZoom : undefined }}>{right}</div>}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      <FolderNameDialog
        open={!!folderPrompt}
        title={folderPrompt?.mode === "rename" ? tl("Ordner umbenennen") : folderPrompt?.mode === "newSub" ? tl("Neuer Unterordner in „{0}“", folderPrompt ? folderLabel(folderPrompt.folder) : "") : tl("Neuer Ordner")}
        initial={folderPrompt?.mode === "rename" ? folderPrompt.folder.name : ""}
        onClose={() => setFolderPrompt(null)}
        onSubmit={submitFolderPrompt}
      />
      <EventEditor target={eventTarget} calendars={eventCalendars} onClose={() => setEventTarget(null)} onSaved={() => {}} onNotify={notify} announce />
      <AccountDialog
        open={accountDialog}
        onClose={() => setAccountDialog(false)}
        onAdded={async (a) => {
          notify(tl("Konto hinzugefügt"), tl("{0} wird synchronisiert…", a.email), "success");
          await loadAccounts();
          syncAccount(a);
        }}
      />
      <SettingsDialog
        onCategoriesChanged={loadCategories}
        open={!!settingsFor}
        accounts={accounts ?? []}
        initialAccountId={settingsFor?.accountId}
        initialTab={settingsTab}
        folders={allFolders}
        onClose={() => (setSettingsFor(null), setSettingsTab(undefined))}
        onAccountsChanged={() => loadAccounts()}
        onRemoveAccount={removeAccount}
        onMoveAccount={(a, by) => moveAccount(a, { by })}
        onReauth={(a) => (setSettingsFor(null), fixAccount(a))}
        onSettingsChanged={setSettings}
      />
      <MailboxTransferDialog
        account={transfer?.account ?? null}
        mode={transfer?.mode ?? "export"}
        onClose={() => setTransfer(null)}
        onImported={(a) => {
          refreshCounts(a.id);
          loadMessages();
        }}
      />
      <AutoReplyDialog
        open={!!autoReplyFor}
        accounts={accounts ?? []}
        initialAccountId={autoReplyFor?.accountId}
        onClose={() => setAutoReplyFor(null)}
        onSaved={(id, r) => {
          setAutoReplyOn((m) => ({ ...m, [id]: r.enabled }));
          notify(r.enabled ? tl("Automatische Antworten aktiviert") : tl("Automatische Antworten deaktiviert"), undefined, "success");
        }}
      />
      <SharedMailboxDialog
        open={sharedOpen}
        accounts={accounts ?? []}
        onClose={() => setSharedOpen(false)}
        onAdded={async (a) => {
          notify(tl("Freigegebenes Postfach hinzugefügt"), tl("{0} wird synchronisiert…", a.email), "success");
          await loadAccounts();
          syncAccount(a);
        }}
      />
      <FollowUpDialog
        open={!!followUpCustom}
        initial={followUpCustom?.[0]?.followUp}
        onClose={() => setFollowUpCustom(null)}
        onApply={(f) => {
          if (followUpCustom) applyFollowUp(followUpCustom, f);
          setFollowUpCustom(null);
        }}
      />
      {recall && <RecallDialog message={recall.message} ondura={recall.ondura} onClose={() => setRecall(null)} />}
      {quarantineFor && <QuarantineDialog account={quarantineFor} onClose={() => setQuarantineFor(null)} onChanged={() => (quarantine.reload(), syncAccount(quarantineFor))} />}
      <SnoozeDialog open={!!snoozeFor} onClose={() => setSnoozeFor(null)} onSnooze={(at) => snoozeFor && snooze(snoozeFor, at)} />
      <SweepDialog
        message={sweepFor}
        folders={allFolders}
        onClose={() => setSweepFor(null)}
        onDone={(n) => {
          notify(tl("Aufgeräumt"), tl("{0} Nachricht(en)", n), "success");
          loadMessages();
          if (sweepFor) refreshCounts(sweepFor.accountId);
        }}
      />
      {sendersOpen && <FocusedSendersDialog accounts={(accounts ?? []).filter((a) => onduraIds.has(a.id))} onClose={() => setSendersOpen(false)} />}
      <QuickStepsDialog open={quickStepsOpen} folders={allFolders} serverSteps={[...new Set(Object.values(serverSteps).flat().map((q) => q.name))]} onClose={(list) => (setQuickSteps(list), setQuickStepsOpen(false))} />
      <ReauthDialog account={reauth} onClose={() => setReauth(null)} onDone={() => (notify(tl("Konto verbunden"), reauth?.email, "success"), loadStatuses())} />
      <CloudSignInDialog open={!!signInAgain} again={signInAgain} onClose={() => setSignInAgain(null)} onSignedIn={(a) => (notify(tl("Konto verbunden"), a.email, "success"), void loadStatuses())} />
      <OutboxDialog
        account={outboxFor}
        onClose={() => (setOutboxFor(null), loadStatuses())}
        onEdit={(accountId, message) => setCompose({ mode: "edit", accountId, preset: message })}
      />
    </div>
  );
}

/** Name of a new or renamed folder. */
function FolderNameDialog({ open, title, initial, onClose, onSubmit }: { open: boolean; title: string; initial: string; onClose: () => void; onSubmit: (name: string) => void }) {
  const [name, setName] = useState(initial);
  useEffect(() => {
    if (open) setName(initial);
  }, [open, initial]);
  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 400 }}>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent>
            <Field label={tl("Name")}>
              <Input autoFocus value={name} onChange={(_, d) => setName(d.value)} onKeyDown={(e) => e.key === "Enter" && onSubmit(name)} />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={!name.trim()} onClick={() => onSubmit(name)}>
              {tl("OK")}
            </Button>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

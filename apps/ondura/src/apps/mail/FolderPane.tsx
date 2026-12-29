import type React from "react";
import { useState } from "react";
import { Button, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Spinner, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import {
  Archive20Regular,
  ArrowSync16Regular,
  Mailbox20Regular,
  Warning16Filled,
  ChevronDown16Regular,
  ChevronRight16Regular,
  Delete20Regular,
  Document20Regular,
  Folder20Regular,
  MailInbox20Regular,
  MoreHorizontal16Regular,
  PersonAdd20Regular,
  Send20Regular,
  ShieldError20Regular,
  Clock20Regular,
} from "@fluentui/react-icons";
import type { Account, AccountStatus, Folder, FolderRole } from "../../lib/types";
import { onduraMailbox } from "../../lib/ondura";
import { tl, LOCALE } from "../../lib/i18n";
import { folderLabel } from "../../lib/format";

export function FolderIcon({ role }: { role: FolderRole }) {
  switch (role) {
    case "inbox":
      return <MailInbox20Regular />;
    case "drafts":
      return <Document20Regular />;
    case "sent":
      return <Send20Regular />;
    case "archive":
      return <Archive20Regular />;
    case "junk":
      return <ShieldError20Regular />;
    case "trash":
      return <Delete20Regular />;
    default:
      return <Folder20Regular />;
  }
}

const useStyles = makeStyles({
  // The folder list scrolls; the "add account" button stays visible below it.
  root: {
    width: "240px",
    flexShrink: 0,
    minHeight: 0,
    overflow: "hidden",
    padding: "8px 4px 8px 8px",
    display: "flex",
    flexDirection: "column",
  },
  list: { flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column" },
  // Children of the scrolling list must keep their height.
  listInner: { display: "flex", flexDirection: "column", flexShrink: 0 },
  account: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    width: "100%",
    padding: "8px 6px",
    border: "none",
    background: "transparent",
    cursor: "pointer",
    color: tokens.colorNeutralForeground1,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase300,
    fontWeight: tokens.fontWeightSemibold,
    textAlign: "left",
    borderRadius: tokens.borderRadiusMedium,
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  // Where a dragged account will land.
  accountDropBefore: { boxShadow: `inset 0 2px 0 ${tokens.colorBrandStroke1}` },
  accountDropAfter: { boxShadow: `inset 0 -2px 0 ${tokens.colorBrandStroke1}` },
  accountName: { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  dot: { width: "8px", height: "8px", borderRadius: "50%", flexShrink: 0, marginRight: "4px" },
  folder: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: "10px",
    width: "100%",
    height: "34px",
    padding: "0 8px",
    border: "none",
    borderRadius: tokens.borderRadiusMedium,
    background: "transparent",
    cursor: "pointer",
    color: tokens.colorNeutralForeground2,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase300,
    textAlign: "left",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover, color: tokens.colorNeutralForeground1 },
  },
  // The pane behind the open folder glides there (motion.ts).
  folderSelected: {
    color: tokens.colorNeutralForeground1,
    fontWeight: tokens.fontWeightSemibold,
    ":hover": { backgroundColor: "transparent" },
    "::after": { content: '""', position: "absolute", inset: 0, zIndex: -1, borderRadius: "inherit", backgroundColor: tokens.colorBrandBackground2 },
    ":hover::after": { backgroundColor: tokens.colorBrandBackground2Hover },
  },
  // A dragged message is over this folder.
  dropTarget: {
    backgroundColor: tokens.colorBrandBackground2,
    outline: `2px dashed ${tokens.colorBrandStroke1}`,
    outlineOffset: "-2px",
    color: tokens.colorNeutralForeground1,
  },
  label: { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  unread: { color: tokens.colorBrandForeground1, fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase200 },
  unreadLabel: { fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground1 },
  add: { flexShrink: 0, marginTop: "4px", justifyContent: "flex-start" },
  warning: { color: tokens.colorPaletteDarkOrangeForeground1, flexShrink: 0 },
  errorBox: {
    margin: "2px 4px 6px 28px",
    padding: "6px 8px",
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorPaletteYellowBackground1,
    color: tokens.colorNeutralForeground1,
    fontSize: tokens.fontSizeBase200,
    display: "flex",
    flexDirection: "column",
    gap: "4px",
  },
  errorText: { overflow: "hidden", textOverflow: "ellipsis", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" },
});

function lastSyncText(st?: AccountStatus) {
  if (!st?.lastSync) return tl("Noch nicht synchronisiert");
  const d = new Date(st.lastSync * 1000);
  return tl("Zuletzt synchronisiert: {0}", d.toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" }));
}

/** Orders folders as a tree (depth-first) and returns their depth. */
function treeOrder(folders: Folder[]): { folder: Folder; depth: number }[] {
  const ids = new Set(folders.map((f) => f.id));
  const children = new Map<string | null, Folder[]>();
  for (const f of folders) {
    const parent = f.parentId && ids.has(f.parentId) ? f.parentId : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(f);
  }
  const out: { folder: Folder; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const f of children.get(parent) ?? []) {
      out.push({ folder: f, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** The server's own outbox, shown by some providers as a plain folder
 * (Outlook.com: "Outbox"/"Postausgang"). Empty, it would only stand next to
 * the outbox of this computer under the same name. */
const SERVER_OUTBOX = new Set(["outbox", "postausgang", "boîte d'envoi", "boite d'envoi"]);

/** The folder tree with the outbox of this computer after the standard
 * folders (inbox … deleted items, with their subfolders). */
function withOutbox(folders: Folder[]): ({ folder: Folder; depth: number } | "outbox")[] {
  const tree = treeOrder(folders).filter(({ folder, depth }) => !(depth === 0 && folder.role === "other" && folder.totalCount === 0 && SERVER_OUTBOX.has(folder.name.trim().toLowerCase())));
  let at = 0;
  tree.forEach((e, i) => {
    if (e.depth === 0 && e.folder.role !== "other") at = i + 1;
    else if (e.depth > 0 && at === i) at = i + 1;
  });
  return [...tree.slice(0, at), "outbox", ...tree.slice(at)];
}

/** Drag type of an account header (reordering in the folder pane). */
const ACCOUNT_DRAG = "application/x-ondura-account";

export interface FolderPaneProps {
  accounts: Account[];
  folders: Record<string, Folder[]>;
  selectedFolderId: string | null;
  syncing: Set<string>;
  statuses: Record<string, AccountStatus>;
  onSelect: (folder: Folder) => void;
  onFixAccount: (account: Account) => void;
  onOpenOutbox: (account: Account) => void;
  onAccountSettings: (account: Account) => void;
  onMarkAccountRead?: (account: Account) => void;
  onAddAccount: () => void;
  onRemoveAccount: (account: Account) => void;
  onSyncAccount: (account: Account) => void;
  /** An account dragged above another (`before`) or to the end (null). */
  onMoveAccount?: (account: Account, to: { before: Account | null }) => void;
  /** Export the account to a mailbox archive, or import one into it. */
  onTransfer?: (account: Account, mode: "export" | "import") => void;
  /** Right-click on an account. */
  onAccountMenu?: (account: Account, e: React.MouseEvent) => void;
  /** Right-click on a folder. */
  onFolderMenu?: (folder: Folder, account: Account, e: React.MouseEvent) => void;
  /** Whether the message being dragged may be dropped on this folder. */
  canDrop?: (folder: Folder) => boolean;
  /** The dragged messages were dropped on this folder (`copy`: Strg held). */
  onDrop?: (folder: Folder, copy: boolean) => void;
  /** Files from the file manager were dropped on this folder (.eml import). */
  onDropFiles?: (folder: Folder, files: File[]) => void;
  /** Snoozed messages of all accounts (shown only while there are some). */
  snoozedCount?: number;
  snoozedSelected?: boolean;
  onOpenSnoozed?: () => void;
  /** Mail held in the quarantine of an Ondura Server, by account id. */
  quarantine?: Record<string, number>;
  onOpenQuarantine?: (account: Account) => void;
}

export function FolderPane(p: FolderPaneProps) {
  const s = useStyles();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // Folder under the dragged message.
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  // Account being dragged, and where it would go.
  const [dragAccount, setDragAccount] = useState<string | null>(null);
  const [accountDrop, setAccountDrop] = useState<{ id: string; after: boolean } | null>(null);
  const endAccountDrag = () => (setDragAccount(null), setAccountDrop(null));
  const toggle = (id: string) =>
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <nav className={s.root} aria-label={tl("Ordner")} data-surface="side">
      <div className={s.list}>
      <div className={s.listInner} data-list="folders" data-moves="quiet" data-mark="::after">
        {!!p.snoozedCount && (
          <button className={mergeClasses(s.folder, p.snoozedSelected && s.folderSelected)} style={{ paddingLeft: 8, marginBottom: 8 }} onClick={p.onOpenSnoozed} data-row="snoozed" data-on={p.snoozedSelected || undefined}>
            <Clock20Regular />
            <span className={s.label}>{tl("Zurückgestellt")}</span>
            <span className={s.unread} data-pop={p.snoozedCount}>{p.snoozedCount}</span>
          </button>
        )}
        {p.accounts.map((account, index) => {
          const open = !collapsed.has(account.id);
          const st = p.statuses[account.id];
          const drop = accountDrop?.id === account.id ? accountDrop : null;
          return (
            <div
              key={account.id}
              style={{ marginBottom: 8, opacity: dragAccount === account.id ? 0.5 : undefined }}
              className={mergeClasses(drop && !drop.after ? s.accountDropBefore : undefined, drop?.after ? s.accountDropAfter : undefined)}
              onDragOver={(e) => {
                if (!dragAccount || !e.dataTransfer.types.includes(ACCOUNT_DRAG)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const r = e.currentTarget.getBoundingClientRect();
                // The upper half of the header (or of a collapsed account) drops before it.
                const after = e.clientY > r.top + Math.min(r.height, 36) / 2;
                if (drop?.after !== after) setAccountDrop({ id: account.id, after });
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setAccountDrop((d) => (d?.id === account.id ? null : d));
              }}
              onDrop={(e) => {
                if (!dragAccount || !e.dataTransfer.types.includes(ACCOUNT_DRAG)) return;
                e.preventDefault();
                const moved = p.accounts.find((a) => a.id === dragAccount);
                const after = !!drop?.after;
                endAccountDrag();
                if (!moved || moved.id === account.id) return;
                const before = after ? (p.accounts.slice(index + 1).find((a) => a.id !== moved.id) ?? null) : account;
                p.onMoveAccount?.(moved, { before });
              }}
            >
              <div style={{ display: "flex", alignItems: "center" }} data-row={account.id}>
                <button
                  className={s.account}
                  draggable={!!p.onMoveAccount && p.accounts.length > 1}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData(ACCOUNT_DRAG, account.id);
                    e.dataTransfer.setData("text/plain", account.email);
                    setDragAccount(account.id);
                  }}
                  onDragEnd={endAccountDrag}
                  onClick={() => toggle(account.id)} onContextMenu={(e) => p.onAccountMenu?.(account, e)} title={`${account.email}\n${lastSyncText(st)}`}>
                  {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
                  <span className={s.dot} style={{ background: account.color ?? tokens.colorBrandBackground }} />
                  <span className={s.accountName}>{account.email}</span>
                  {(p.syncing.has(account.id) || st?.syncing) && <Spinner size="extra-tiny" />}
                  {!!st?.pendingOps && !st.error && (
                    <Tooltip content={tl("{0} Änderung(en) werden übertragen", st.pendingOps)} relationship="label">
                      <ArrowSync16Regular style={{ color: tokens.colorNeutralForeground3 }} />
                    </Tooltip>
                  )}
                  {st?.error && <Warning16Filled className={s.warning} />}
                </button>
                <Menu>
                  <MenuTrigger disableButtonEnhancement>
                    <Button appearance="subtle" size="small" icon={<MoreHorizontal16Regular />} aria-label={tl("Kontooptionen")} />
                  </MenuTrigger>
                  <MenuPopover>
                    <MenuList>
                      <MenuItem onClick={() => p.onSyncAccount(account)}>{tl("Jetzt synchronisieren")}</MenuItem>
                      {p.onMarkAccountRead && <MenuItem onClick={() => p.onMarkAccountRead?.(account)}>{tl("Alle als gelesen markieren")}</MenuItem>}
                      {p.onMoveAccount && p.accounts.length > 1 && (
                        <>
                          <MenuItem disabled={index === 0} onClick={() => p.onMoveAccount?.(account, { before: p.accounts[index - 1] })}>{tl("Nach oben")}</MenuItem>
                          <MenuItem disabled={index === p.accounts.length - 1} onClick={() => p.onMoveAccount?.(account, { before: p.accounts[index + 2] ?? null })}>{tl("Nach unten")}</MenuItem>
                        </>
                      )}
                      {p.onTransfer && (
                        <>
                          <MenuItem onClick={() => p.onTransfer?.(account, "export")}>{tl("Postfach exportieren…")}</MenuItem>
                          <MenuItem onClick={() => p.onTransfer?.(account, "import")}>{tl("Postfach importieren…")}</MenuItem>
                        </>
                      )}
                      <MenuItem onClick={() => p.onAccountSettings(account)}>{tl("Kontoeinstellungen…")}</MenuItem>
                      <MenuItem onClick={() => p.onRemoveAccount(account)}>{tl("Konto entfernen")}</MenuItem>
                    </MenuList>
                  </MenuPopover>
                </Menu>
              </div>
              {open && st?.error && (
                <div className={s.errorBox} data-row={`${account.id}/error`}>
                  <span className={s.errorText} title={st.error}>
                    {st.needsAuth ? tl("Anmeldung fehlgeschlagen.") : tl("Keine Verbindung zum Server.")} {st.error}
                  </span>
                  <span style={{ display: "flex", gap: 4 }}>
                    {st.needsAuth ? (
                      <Button size="small" appearance="primary" onClick={() => p.onFixAccount(account)}>
                        {account.kind.type === "graph" || onduraMailbox(account) ? tl("Neu anmelden") : tl("Passwort eingeben")}
                      </Button>
                    ) : (
                      <Button size="small" onClick={() => p.onSyncAccount(account)}>{tl("Erneut versuchen")}</Button>
                    )}
                  </span>
                </div>
              )}
              {open && !!p.quarantine?.[account.id] && (
                <button className={s.folder} style={{ paddingLeft: 8 }} onClick={() => p.onOpenQuarantine?.(account)} title={tl("Vom Server zurückgehaltene Nachrichten")} data-row={`${account.id}/quarantine`}>
                  <ShieldError20Regular />
                  <span className={s.label}>{tl("Quarantäne")}</span>
                  <span className={s.unread} data-pop={p.quarantine[account.id]}>{p.quarantine[account.id]}</span>
                </button>
              )}
              {open &&
                withOutbox(p.folders[account.id] ?? []).map((entry) => {
                  if (entry === "outbox") {
                    // The outbox of this computer: always in the same place, after the standard folders.
                    const waiting = (st?.outbox ?? 0) + (st?.scheduled ?? 0);
                    return (
                      <button key="outbox" className={s.folder} style={{ paddingLeft: 8 }} onClick={() => p.onOpenOutbox(account)} data-row={`${account.id}/outbox`}>
                        <Mailbox20Regular />
                        <span className={mergeClasses(s.label, waiting > 0 && s.unreadLabel)}>{tl("Postausgang")}</span>
                        {waiting > 0 && <span className={s.unread} data-pop={waiting}>{waiting}</span>}
                      </button>
                    );
                  }
                  const { folder, depth } = entry;
                  const selected = folder.id === p.selectedFolderId;
                  const showUnread = folder.unreadCount > 0 && folder.role !== "sent" && folder.role !== "drafts" && folder.role !== "trash";
                  return (
                    <button
                      key={folder.id}
                      data-row={folder.id}
                      data-on={selected || undefined}
                      className={mergeClasses(s.folder, selected && s.folderSelected, dropTarget === folder.id && s.dropTarget)}
                      style={{ paddingLeft: 8 + depth * 18 }}
                      onClick={() => p.onSelect(folder)}
                      onContextMenu={(e) => p.onFolderMenu?.(folder, account, e)}
                      onDragOver={(e) => {
                        const files = !!p.onDropFiles && e.dataTransfer.types.includes("Files");
                        if (!files && !p.canDrop?.(folder)) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = files || e.ctrlKey ? "copy" : "move";
                        if (dropTarget !== folder.id) setDropTarget(folder.id);
                      }}
                      onDragLeave={() => setDropTarget((t) => (t === folder.id ? null : t))}
                      onDrop={(e) => {
                        setDropTarget(null);
                        if (e.dataTransfer.files.length && p.onDropFiles) {
                          e.preventDefault();
                          p.onDropFiles(folder, [...e.dataTransfer.files]);
                          return;
                        }
                        if (!p.canDrop?.(folder)) return;
                        e.preventDefault();
                        p.onDrop?.(folder, e.ctrlKey);
                      }}
                    >
                      <FolderIcon role={folder.role} />
                      <span className={mergeClasses(s.label, showUnread && s.unreadLabel)}>{folderLabel(folder)}</span>
                      {showUnread && <span className={s.unread} data-pop={folder.unreadCount}>{folder.unreadCount}</span>}
                      {folder.role === "drafts" && folder.totalCount > 0 && <span className={s.unread} data-pop={folder.totalCount}>[{folder.totalCount}]</span>}
                    </button>
                  );
                })}
            </div>
          );
        })}
      </div>
      </div>
      <Button appearance="subtle" icon={<PersonAdd20Regular />} className={s.add} onClick={p.onAddAccount}>
        {tl("Konto hinzufügen")}
      </Button>
    </nav>
  );
}

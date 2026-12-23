// Mail features of an Ondura Server for its accounts: sensitivity labels
// and templates when writing, quick steps made in the web app, recalling a sent message, and the spam quarantine (mail the
// server held back). They use the server's API (`/api/v1`, see Ondura-Server
// `docs/client-api.md`) with the Ondura account of the mail account.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge,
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
  MenuItem,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Spinner,
  Text,
  Tooltip,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { Delete20Regular, DocumentText20Regular, Save20Regular, Tag20Regular } from "@fluentui/react-icons";
import { errorMessage } from "../../lib/api";
import { LOCALE, tl } from "../../lib/i18n";
import { onduraApi, onduraFor, type OnduraAccount } from "../../lib/ondura";
import type { Account, Folder, MessageDetail, MessageSummary } from "../../lib/types";
import type { QuickAction, QuickStep } from "./MailExtras";
import { RecipientInput } from "./RecipientInput";
import { askUser } from "../../shell/confirm";

// ------------------------------------------------------------- labels --

export interface SensitivityLabel {
  id: number;
  name: string;
  color: string;
  description: string;
  internalOnly: boolean;
  encrypt: boolean;
}

/** The labels of the Ondura Server of a mail account (none for other accounts). */
export function useLabels(email: string | undefined): SensitivityLabel[] {
  const [labels, setLabels] = useState<SensitivityLabel[]>([]);
  useEffect(() => {
    let live = true;
    setLabels([]);
    void onduraFor(email).then(async (o) => {
      if (!o || !o.mail) return;
      const r = await onduraApi<{ labels: SensitivityLabel[] }>(o.key, "GET", "/labels").catch(() => null);
      if (live && r) setLabels(r.labels);
    });
    return () => {
      live = false;
    };
  }, [email]);
  return labels;
}

/** Toolbar button of the message editor: the message's sensitivity label. */
export function LabelPicker({ labels, value, onChange }: { labels: SensitivityLabel[]; value: string | null; onChange: (label: SensitivityLabel | null) => void }) {
  if (!labels.length) return null;
  const current = labels.find((l) => l.name === value) ?? null;
  return (
    <Menu checkedValues={{ label: [current ? String(current.id) : ""] }} onCheckedValueChange={(_, d) => onChange(labels.find((l) => String(l.id) === d.checkedItems[0]) ?? null)}>
      <MenuTrigger disableButtonEnhancement>
        <Tooltip content={current?.description || tl("Vertraulichkeit der Nachricht")} relationship="description">
          <Button appearance="subtle" icon={<Tag20Regular style={current?.color ? { color: current.color } : undefined} />}>
            {current ? current.name : tl("Vertraulichkeit")}
          </Button>
        </Tooltip>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <MenuItemRadio name="label" value="">
            {tl("Keine Bezeichnung")}
          </MenuItemRadio>
          {labels.map((l) => (
            <MenuItemRadio key={l.id} name="label" value={String(l.id)} secondaryContent={[l.internalOnly && tl("nur intern"), l.encrypt && tl("verschlüsselt")].filter(Boolean).join(" · ")}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span style={{ width: 10, height: 10, borderRadius: 5, background: l.color || tokens.colorNeutralForeground3 }} />
                {l.name}
              </span>
            </MenuItemRadio>
          ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}

// ---------------------------------------------------------- templates --

export interface MailTemplate {
  id: number;
  name: string;
  subject: string;
  html: string;
}

/** "My templates" of the Ondura Server of a mail account (shared with its web app). */
export function TemplatesButton({ email, subject, html, onInsert }: { email: string | undefined; subject: () => string; html: () => string; onInsert: (t: MailTemplate) => void }) {
  const [ondura, setOndura] = useState<OnduraAccount | null>(null);
  const [list, setList] = useState<MailTemplate[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (o: OnduraAccount) => {
    const r = await onduraApi<{ templates: MailTemplate[] }>(o.key, "GET", "/templates").catch(() => null);
    if (r) setList(r.templates);
  }, []);
  useEffect(() => {
    let live = true;
    setOndura(null);
    setList([]);
    void onduraFor(email).then((o) => {
      if (!live || !o?.mail) return;
      setOndura(o);
      void load(o);
    });
    return () => {
      live = false;
    };
  }, [email, load]);
  if (!ondura) return null;

  const save = async () => {
    if (!saving?.trim()) return;
    setError(null);
    try {
      // A template of the same name is replaced.
      const same = list.find((t) => t.name.toLowerCase() === saving.trim().toLowerCase());
      await onduraApi(ondura.key, "POST", "/template", {}, { id: same?.id, name: saving.trim(), subject: subject(), html: html() });
      setSaving(null);
      void load(ondura);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const remove = async (t: MailTemplate) => {
    await onduraApi(ondura.key, "POST", "/template/delete", {}, { id: t.id }).catch(() => {});
    void load(ondura);
  };

  return (
    <>
      <Menu onOpenChange={(_, d) => d.open && void load(ondura)}>
        <MenuTrigger disableButtonEnhancement>
          <Button appearance="subtle" icon={<DocumentText20Regular />}>{tl("Vorlagen")}</Button>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {list.length === 0 && <MenuItem disabled>{tl("Noch keine Vorlagen")}</MenuItem>}
            {list.map((t) => (
              <MenuItem key={t.id} secondaryContent={t.subject} onClick={() => onInsert(t)}>
                {t.name}
              </MenuItem>
            ))}
            <MenuDivider />
            <MenuItem icon={<Save20Regular />} onClick={() => setSaving(subject() || tl("Vorlage"))}>
              {tl("Nachricht als Vorlage speichern …")}
            </MenuItem>
            {list.length > 0 && (
              <Menu>
                <MenuTrigger disableButtonEnhancement>
                  <MenuItem icon={<Delete20Regular />}>{tl("Vorlage löschen")}</MenuItem>
                </MenuTrigger>
                <MenuPopover>
                  <MenuList>
                    {list.map((t) => (
                      <MenuItem key={t.id} onClick={() => void remove(t)}>
                        {t.name}
                      </MenuItem>
                    ))}
                  </MenuList>
                </MenuPopover>
              </Menu>
            )}
          </MenuList>
        </MenuPopover>
      </Menu>
      <Dialog open={saving !== null} onOpenChange={(_, d) => !d.open && setSaving(null)}>
        <DialogSurface style={{ maxWidth: 420 }}>
          <DialogBody>
            <DialogTitle>{tl("Als Vorlage speichern")}</DialogTitle>
            <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <Text size={200}>{tl("Betreff und Text dieser Nachricht werden auf Ihrem Ondura Server gespeichert; die Web-App zeigt dieselben Vorlagen.")}</Text>
              <Field label={tl("Name der Vorlage")} required>
                <Input value={saving ?? ""} autoFocus onChange={(_, d) => setSaving(d.value)} onKeyDown={(e) => e.key === "Enter" && void save()} />
              </Field>
              {list.some((t) => t.name.toLowerCase() === saving?.trim().toLowerCase()) && <Text size={200}>{tl("Die Vorlage mit diesem Namen wird ersetzt.")}</Text>}
              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
            </DialogContent>
            <DialogActions>
              <Button appearance="primary" disabled={!saving?.trim()} onClick={() => void save()}>{tl("Speichern")}</Button>
              <Button onClick={() => setSaving(null)}>{tl("Abbrechen")}</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
}

// ---------------------------------------------------- focused senders --

/** The senders an Ondura Server keeps in Focused or Other ("always move"), per account; also set in its web app. */
export function FocusedSendersDialog({ accounts, onClose }: { accounts: Account[]; onClose: () => void }) {
  const [items, setItems] = useState<{ account: Account; key: string; senders: { sender: string; focused: boolean }[] }[] | null>(null);
  const [email, setEmail] = useState("");
  const [other, setOther] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const list = await Promise.all(
      accounts.map(async (account) => {
        const o = await onduraFor(account.email).catch(() => null);
        if (!o?.mail) return null;
        const r = await onduraApi<{ senders: { sender: string; focused: boolean }[] }>(o.key, "GET", "/focused/senders").catch(() => null);
        return r ? { account, key: o.key, senders: r.senders } : null;
      }),
    );
    setItems(list.filter((x): x is NonNullable<typeof x> => !!x));
  }, [accounts]);
  useEffect(() => void load(), [load]);
  const set = async (key: string, sender: string, focused: boolean | null) => {
    setError(null);
    try {
      await onduraApi(key, "POST", "/focused/sender", {}, { sender, focused });
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>{tl("Absender für „Relevant“ und „Sonstige“")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Text size={200}>{tl("Nachrichten dieser Absender landen immer im gewählten Bereich – auf dem Server, also auch in der Web-App und auf dem Telefon.")}</Text>
            {!items && <Spinner size="small" />}
            {items?.map((it) => (
              <div key={it.account.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {items.length > 1 && <Text weight="semibold">{it.account.email}</Text>}
                <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
                  <Field label={tl("Absender")} style={{ flex: 1 }}>
                    <RecipientInput single appearance="outline" value={email} placeholder={tl("Name oder E-Mail-Adresse")} onChange={setEmail} />
                  </Field>
                  <Button appearance={other ? "subtle" : "primary"} onClick={() => setOther(false)}>{tl("Relevant")}</Button>
                  <Button appearance={other ? "primary" : "subtle"} onClick={() => setOther(true)}>{tl("Sonstige")}</Button>
                  <Button disabled={!/^[^@\s]+@[^@\s]+$/.test(email.trim())} onClick={() => void set(it.key, email.trim(), !other).then(() => setEmail(""))}>
                    {tl("Hinzufügen")}
                  </Button>
                </div>
                {it.senders.length === 0 && <Text size={200}>{tl("Noch keine Absender festgelegt.")}</Text>}
                {it.senders.map((x) => (
                  <div key={x.sender} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Text style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{x.sender}</Text>
                    <Badge appearance="tint" color={x.focused ? "brand" : "informative"}>{x.focused ? tl("Relevant") : tl("Sonstige")}</Badge>
                    <Button size="small" appearance="subtle" onClick={() => void set(it.key, x.sender, !x.focused)}>{tl("Wechseln")}</Button>
                    <Button size="small" appearance="subtle" onClick={() => void set(it.key, x.sender, null)}>{tl("Entfernen")}</Button>
                  </div>
                ))}
              </div>
            ))}
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{tl("Schließen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

// ------------------------------------------------------ read receipts --

interface ReceiptInfo {
  /** Asked for: where the receipt goes, and the account's setting (`ask`, `always`, `never`). */
  asked?: string;
  toSender?: boolean;
  mode?: string;
  /** Own sent message: the receipts that came back. */
  receipts?: { recipient: string; disposition: string; at: number }[];
}

/** Read receipts of a message of an Ondura Server account: the request to answer (as the account's
 *  setting says, or asking), or for one's own message who read it. The server answers each request once. */
export function ReceiptBar({ detail, accounts }: { detail: MessageDetail; accounts: Account[] }) {
  const [info, setInfo] = useState<{ ondura: OnduraAccount; r: ReceiptInfo } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const m = detail.summary;
  useEffect(() => {
    let live = true;
    setInfo(null);
    setDone(null);
    // Ondura Server accounts (added as Exchange-type accounts) use the server's ids.
    const account = accounts.find((a) => a.id === m.accountId);
    if (!/^\d+$/.test(m.remoteId) || account?.kind.type !== "ews") return;
    void onduraFor(account.email).then(async (o) => {
      if (!o?.mail) return;
      const r = await onduraApi<{ receipt: ReceiptInfo | null }>(o.key, "GET", `/message/${m.remoteId}`).catch(() => null);
      if (!live || !r?.receipt) return;
      const receipt = r.receipt;
      // Answered without asking, as the account is set up (always only back to the sender).
      if (receipt.asked && (receipt.mode === "never" || (receipt.mode === "always" && receipt.toSender))) {
        await onduraApi(o.key, "POST", "/message/receipt", {}, { id: Number(m.remoteId), send: receipt.mode === "always" }).catch(() => {});
        return;
      }
      setInfo({ ondura: o, r: receipt });
    });
    return () => {
      live = false;
    };
  }, [m.accountId, m.remoteId, accounts]);
  if (!info) return null;
  const answer = async (send: boolean) => {
    try {
      await onduraApi(info.ondura.key, "POST", "/message/receipt", {}, { id: Number(m.remoteId), send });
      setDone(send ? tl("Lesebestätigung gesendet.") : "");
    } catch (e) {
      setDone(errorMessage(e));
    }
  };
  if (info.r.receipts?.length)
    return (
      <MessageBar intent="success" style={{ marginBottom: 12 }}>
        <MessageBarBody>
          <b>{tl("Gelesen:")}</b>{" "}
          {info.r.receipts.map((x) => `${x.recipient} (${new Date(x.at * 1000).toLocaleString(LOCALE, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })})`).join(" · ")}
        </MessageBarBody>
      </MessageBar>
    );
  if (!info.r.asked || done === "") return null;
  return (
    <MessageBar intent="info" style={{ marginBottom: 12 }}>
      <MessageBarBody>{done ?? (info.r.toSender ? tl("Der Absender bittet um eine Lesebestätigung.") : tl("Der Absender bittet um eine Lesebestätigung an {0}.", info.r.asked))}</MessageBarBody>
      {done === null && (
        <MessageBarActions>
          <Button size="small" onClick={() => void answer(true)}>{tl("Senden")}</Button>
          <Button size="small" appearance="subtle" onClick={() => void answer(false)}>{tl("Nicht senden")}</Button>
        </MessageBarActions>
      )}
    </MessageBar>
  );
}

// -------------------------------------------------------- quick steps --

interface ServerAction {
  type: string;
  folder?: number;
  category?: string;
  to?: string;
}

/** A quick step of the server as one of this app's (`null` when an action has no counterpart here). */
export function quickStepOfServer(step: { id: number; name: string; actions: ServerAction[] }, folders: Folder[]): QuickStep | null {
  const actions: QuickAction[] = [];
  for (const a of step.actions) {
    switch (a.type) {
      case "move": {
        const f = folders.find((x) => x.remoteId === String(a.folder));
        if (!f) return null;
        actions.push({ type: "move", folderId: f.id });
        break;
      }
      case "categorize":
        actions.push({ type: "category", name: a.category ?? "" });
        break;
      case "forward":
        actions.push({ type: "forward", to: a.to ?? "" });
        break;
      case "archive":
      case "delete":
      case "markRead":
      case "markUnread":
      case "flag":
      case "unflag":
      case "reply":
      case "replyAll":
        actions.push({ type: a.type });
        break;
      default:
        return null;
    }
  }
  return { id: `server:${step.id}`, name: step.name, actions };
}

/** The quick steps that Ondura Server accounts keep on the server (made in its web app), per mail account. */
export function useServerQuickSteps(accounts: Account[] | null, onduraIds: Set<string>, folders: Record<string, Folder[]>): Record<string, QuickStep[]> {
  const [raw, setRaw] = useState<Record<string, { id: number; name: string; actions: ServerAction[] }[]>>({});
  useEffect(() => {
    let live = true;
    for (const a of accounts ?? []) {
      if (!onduraIds.has(a.id)) continue;
      void onduraFor(a.email).then(async (o) => {
        if (!o?.mail) return;
        const r = await onduraApi<{ steps: { id: number; name: string; actions: ServerAction[] }[] }>(o.key, "GET", "/quick-steps").catch(() => null);
        if (live && r) setRaw((m) => ({ ...m, [a.id]: r.steps }));
      });
    }
    return () => {
      live = false;
    };
  }, [accounts, onduraIds]);
  return useMemo(
    () => Object.fromEntries(Object.entries(raw).map(([id, steps]) => [id, steps.map((s) => quickStepOfServer(s, folders[id] ?? [])).filter((s): s is QuickStep => !!s)])),
    [raw, folders],
  );
}

// ------------------------------------------------------------- recall --

/** The Ondura account through which a message of this mail account can be
 *  recalled: sent from an Ondura Server account over its native API (the
 *  message's remote id is the server's id). */
export async function recallAccount(m: MessageSummary, account: Account | undefined): Promise<OnduraAccount | null> {
  if (!account || !/^\d+$/.test(m.remoteId)) return null;
  const o = await onduraFor(account.email);
  return o?.mail ? o : null;
}

interface RecallOutcome {
  email: string;
  name: string;
  status: "removed" | "read" | "outside";
}

const useStyles = makeStyles({
  list: { display: "flex", flexDirection: "column", gap: "6px" },
  row: { display: "flex", gap: "10px", alignItems: "center", padding: "6px 8px", borderRadius: tokens.borderRadiusMedium, border: `1px solid ${tokens.colorNeutralStroke2}` },
  grow: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column" },
  muted: { color: tokens.colorNeutralForeground3 },
  preview: { whiteSpace: "pre-wrap", maxHeight: "320px", overflowY: "auto", padding: "10px", borderRadius: tokens.borderRadiusMedium, backgroundColor: tokens.colorNeutralBackground2, fontSize: tokens.fontSizeBase200, fontFamily: tokens.fontFamilyMonospace },
});

/** Asks, recalls the message and shows what happened to each recipient. */
export function RecallDialog({ message, ondura, onClose }: { message: MessageSummary; ondura: OnduraAccount; onClose: () => void }) {
  const s = useStyles();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<RecallOutcome[] | null>(null);
  const recall = async () => {
    setBusy(true);
    try {
      const r = await onduraApi<{ results: RecallOutcome[] }>(ondura.key, "POST", "/message/recall", {}, { id: Number(message.remoteId) });
      setResults(r.results);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const status = (o: RecallOutcome) => (o.status === "removed" ? tl("Zurückgerufen") : o.status === "read" ? tl("Schon gelesen – bleibt") : tl("Anderer Server – nicht erreichbar"));
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>{tl("Nachricht zurückrufen")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Text weight="semibold">{message.subject || tl("(Kein Betreff)")}</Text>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {results ? (
              <>
                <Text>{tl("Ein Bericht liegt außerdem in Ihrem Posteingang.")}</Text>
                <div className={s.list}>
                  {results.map((o) => (
                    <div key={o.email} className={s.row}>
                      <div className={s.grow}>
                        <Text>{o.name || o.email}</Text>
                        {o.name && (
                          <Text size={200} className={s.muted}>
                            {o.email}
                          </Text>
                        )}
                      </div>
                      <Badge appearance="tint" color={o.status === "removed" ? "success" : o.status === "read" ? "warning" : "informative"}>
                        {status(o)}
                      </Badge>
                    </div>
                  ))}
                  {!results.length && <Text className={s.muted}>{tl("Es gab keine Empfänger auf diesem Server.")}</Text>}
                </div>
              </>
            ) : (
              <Text>{tl("Ungelesene Kopien bei Empfängern Ihrer Organisation werden gelöscht. Wer die Nachricht schon gelesen hat, behält sie; an andere Server Gesendetes lässt sich nicht zurückholen.")}</Text>
            )}
          </DialogContent>
          <DialogActions>
            {results ? (
              <Button appearance="primary" onClick={onClose}>
                {tl("Schließen")}
              </Button>
            ) : (
              <>
                <Button onClick={onClose}>{tl("Abbrechen")}</Button>
                <Button appearance="primary" disabled={busy} icon={busy ? <Spinner size="extra-tiny" /> : undefined} onClick={() => void recall()}>
                  {tl("Zurückrufen")}
                </Button>
              </>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

// --------------------------------------------------------- quarantine --

export interface QuarantineEntry {
  id: number;
  received: number;
  sender: string;
  subject: string;
  /** `spam <score>` or `rule <name>`. */
  reason: string;
  size: number;
}

/** Why the server held a message, in words. */
export function heldBecause(reason: string): string {
  if (reason.startsWith("spam ")) return tl("Spam (Bewertung {0})", reason.slice(5));
  if (reason.startsWith("rule ")) return tl("Regel „{0}“", reason.slice(5));
  return reason;
}

interface Held {
  entry: QuarantineEntry;
  from?: { name: string; email: string } | null;
  to: { name: string; email: string }[];
  text: string;
  attachments: { name: string; size: number }[];
}

/** Mail held in quarantine for each mail account on an Ondura Server (by account id). */
export function useQuarantine(accounts: Account[]): { counts: Record<string, number>; reload: () => void } {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const emails = useMemo(() => accounts.map((a) => `${a.id}|${a.email}`).join(","), [accounts]);
  const reload = useCallback(() => {
    void (async () => {
      const out: Record<string, number> = {};
      for (const pair of emails.split(",").filter(Boolean)) {
        const [id, email] = pair.split("|");
        const o = await onduraFor(email).catch(() => null);
        if (!o?.mail) continue;
        const r = await onduraApi<{ items: QuarantineEntry[] }>(o.key, "GET", "/quarantine").catch(() => null);
        if (r?.items?.length) out[id] = r.items.length;
      }
      setCounts(out);
    })();
  }, [emails]);
  useEffect(() => {
    reload();
    const t = setInterval(reload, 5 * 60_000);
    return () => clearInterval(t);
  }, [reload]);
  return { counts, reload };
}

/** The held mail of one account: read it as plain text, release or delete. */
export function QuarantineDialog({ account, onClose, onChanged }: { account: Account; onClose: () => void; onChanged: () => void }) {
  const s = useStyles();
  const [ondura, setOndura] = useState<OnduraAccount | null>(null);
  const [items, setItems] = useState<QuarantineEntry[] | null>(null);
  const [days, setDays] = useState(30);
  const [open, setOpen] = useState<Held | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (o: OnduraAccount) => {
    try {
      const r = await onduraApi<{ items: QuarantineEntry[]; days: number }>(o.key, "GET", "/quarantine");
      setItems(r.items);
      setDays(r.days);
    } catch (e) {
      setError(errorMessage(e));
      setItems([]);
    }
  }, []);
  useEffect(() => {
    void onduraFor(account.email).then((o) => {
      setOndura(o);
      if (o) void load(o);
      else setItems([]);
    });
  }, [account.email, load]);
  const act = async (e: QuarantineEntry, release: boolean) => {
    if (!ondura) return;
    if (!release && !(await askUser(tl("Die Nachricht „{0}“ endgültig löschen?", e.subject || tl("(Kein Betreff)"))))) return;
    try {
      await onduraApi(ondura.key, "POST", release ? "/quarantine/release" : "/quarantine/delete", {}, { id: e.id });
      setOpen(null);
      onChanged();
      await load(ondura);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const show = async (e: QuarantineEntry) => {
    if (!ondura) return;
    try {
      setOpen(await onduraApi<Held>(ondura.key, "GET", `/quarantine/${e.id}`));
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const when = (t: number) => new Date(t * 1000).toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" });
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 720, width: "95vw" }}>
        <DialogBody>
          <DialogTitle>{tl("Quarantäne – {0}", account.email)}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10, maxHeight: "70vh", overflowY: "auto" }}>
            {error && (
              <MessageBar intent="error">
                <MessageBarBody>{error}</MessageBarBody>
              </MessageBar>
            )}
            {open ? (
              <>
                <Text weight="semibold" size={400}>
                  {open.entry.subject || tl("(Kein Betreff)")}
                </Text>
                <Text size={200} className={s.muted}>
                  {tl("Von {0}", open.from ? `${open.from.name} <${open.from.email}>` : open.entry.sender)} · {when(open.entry.received)} · {heldBecause(open.entry.reason)}
                </Text>
                {open.attachments.length > 0 && (
                  <Text size={200}>
                    {tl("Anlagen:")} {open.attachments.map((a) => a.name).join(", ")}
                  </Text>
                )}
                <Text size={200} className={s.muted}>
                  {tl("Nur als Text gezeigt – Bilder, Links und Anlagen bleiben zu, bis Sie die Nachricht freigeben.")}
                </Text>
                <div className={s.preview}>{open.text || tl("(Kein Text)")}</div>
              </>
            ) : !items ? (
              <Spinner />
            ) : (
              <>
                <Text className={s.muted}>{tl("Der Server hat diese Nachrichten als Spam oder nach einer Regel zurückgehalten. Freigegebene landen im Posteingang; nach {0} Tagen werden sie gelöscht.", days)}</Text>
                {!items.length && <Text>{tl("Keine Nachrichten in Quarantäne.")}</Text>}
                <div className={s.list}>
                  {items.map((e) => (
                    <div key={e.id} className={s.row}>
                      <div className={s.grow} style={{ cursor: "pointer" }} onClick={() => void show(e)}>
                        <Text weight="semibold" truncate wrap={false}>
                          {e.subject || tl("(Kein Betreff)")}
                        </Text>
                        <Text size={200} className={s.muted} truncate wrap={false}>
                          {e.sender} · {when(e.received)} · {heldBecause(e.reason)}
                        </Text>
                      </div>
                      <Button size="small" onClick={() => void show(e)}>
                        {tl("Ansehen")}
                      </Button>
                      <Button size="small" appearance="primary" onClick={() => void act(e, true)}>
                        {tl("Zustellen")}
                      </Button>
                      <Button size="small" onClick={() => void act(e, false)}>
                        {tl("Löschen")}
                      </Button>
                    </div>
                  ))}
                </div>
              </>
            )}
          </DialogContent>
          <DialogActions>
            {open ? (
              <>
                <Button onClick={() => setOpen(null)}>{tl("Zurück")}</Button>
                <Button onClick={() => void act(open.entry, false)}>{tl("Löschen")}</Button>
                <Button appearance="primary" onClick={() => void act(open.entry, true)}>
                  {tl("Zustellen")}
                </Button>
              </>
            ) : (
              <Button appearance="primary" onClick={onClose}>
                {tl("Schließen")}
              </Button>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

// Side panels of a shared document: comment threads (anchored to a range
// of the text, with replies, resolve and delete) and the version history
// (look at an earlier revision, restore it).

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Checkbox, MessageBar, MessageBarBody, Spinner, Text, Textarea, tokens } from "@fluentui/react-components";
import { CheckmarkCircle16Regular, Delete16Regular, ArrowUndo16Regular } from "@fluentui/react-icons";
import { errorMessage } from "../../lib/api";
import { tl } from "../../lib/i18n";
import type { DocComment, DocRevision, SitesApi } from "./api";
import { fmtDateTime, Markdown, useSiteStyles } from "./ui";
import { suggestOnduraPeople } from "../../lib/onduraPeople";
import { PersonAvatar } from "../mail/personPhoto";

/** A comment field where "@" plus a few letters suggests people of the
 * server; picking one writes "@address". */
function MentionField({ accountKey, value, onChange, placeholder }: { accountKey: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [items, setItems] = useState<{ name: string; email: string; detail?: string }[]>([]);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  const seq = useRef(0);
  const tokenAt = (text: string, caret: number) => /(^|\s)@([^\s@]{1,40})$/.exec(text.slice(0, caret));
  const look = (text: string) => {
    const m = tokenAt(text, ref.current?.selectionStart ?? text.length);
    const n = ++seq.current;
    if (!m) return setItems([]);
    void suggestOnduraPeople(accountKey, m[2], 6).then((r) => n === seq.current && (setItems(r), setActive(0)));
  };
  const pick = (email: string) => {
    const el = ref.current;
    const caret = el?.selectionStart ?? value.length;
    const m = tokenAt(value, caret);
    if (!m) return;
    const start = caret - m[2].length - 1;
    const next = `${value.slice(0, start)}@${email} ${value.slice(caret)}`;
    onChange(next);
    setItems([]);
    setTimeout(() => {
      const pos = start + email.length + 2;
      el?.focus();
      el?.setSelectionRange(pos, pos);
    }, 0);
  };
  return (
    <div style={{ position: "relative", display: "flex", flexDirection: "column" }}>
      <Textarea
        textarea={{ ref }}
        value={value}
        placeholder={placeholder}
        resize="vertical"
        onChange={(_, d) => (onChange(d.value), look(d.value))}
        onBlur={() => setTimeout(() => setItems([]), 150)}
        onKeyDown={(e) => {
          if (!items.length) return;
          if (e.key === "ArrowDown") (e.preventDefault(), setActive((a) => (a + 1) % items.length));
          else if (e.key === "ArrowUp") (e.preventDefault(), setActive((a) => (a - 1 + items.length) % items.length));
          else if (e.key === "Enter" || e.key === "Tab") (e.preventDefault(), pick(items[active].email));
          else if (e.key === "Escape") setItems([]);
        }}
      />
      {items.length > 0 && (
        <div
          role="listbox"
          data-surface="menu"
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            right: 0,
            zIndex: 20,
            marginTop: 2,
            background: tokens.colorNeutralBackground1,
            border: `1px solid ${tokens.colorNeutralStroke2}`,
            borderRadius: tokens.borderRadiusMedium,
            boxShadow: tokens.shadow16,
            padding: 4,
          }}
        >
          {items.map((it, i) => (
            <div
              key={it.email}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => (e.preventDefault(), pick(it.email))}
              style={{ display: "flex", gap: 8, alignItems: "center", padding: "5px 8px", borderRadius: 4, cursor: "pointer", background: i === active ? tokens.colorSubtleBackgroundHover : undefined }}
            >
              <PersonAvatar email={it.email} name={it.name} size={24} />
              <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                <span>{it.name}</span>
                <span style={{ fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 }}>{it.detail ?? it.email}</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function CommentsPane({
  api,
  docId,
  me,
  canEdit,
  revision,
  selection,
  onShow,
  account,
}: {
  api: SitesApi;
  docId: number;
  me: string;
  canEdit: boolean;
  revision: number;
  selection: () => { start: number; end: number; quote: string } | null;
  onShow: (start: number, end: number) => void;
  account: string;
}) {
  const s = useSiteStyles();
  const [comments, setComments] = useState<DocComment[] | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [draft, setDraft] = useState("");
  const [replies, setReplies] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  void account;

  const load = useCallback(
    () =>
      api.comments(docId).then(
        (c) => (setComments(c), setError(null)),
        (e) => setError(errorMessage(e)),
      ),
    [api, docId],
  );
  // Anchors move with the text: reload when the document changes.
  useEffect(() => void load(), [load, revision]);
  const run = async (f: () => Promise<unknown>) => {
    try {
      await f();
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const add = async () => {
    const sel = selection();
    if (!sel || sel.end <= sel.start) {
      setHint(tl("Markieren Sie zuerst den Text, zu dem Sie etwas schreiben möchten."));
      return;
    }
    setHint(null);
    await run(async () => {
      const r = await api.addComment(docId, { start: sel.start, end: sel.end, body: draft.trim() });
      setDraft("");
      if (r.noAccess?.length) setHint(tl("{0} kann das Dokument nicht öffnen und wurde nicht benachrichtigt.", r.noAccess.join(", ")));
    });
  };

  const threads = (comments ?? []).filter((c) => c.parent_id === null && (showResolved || !c.resolved)).sort((a, b) => a.start - b.start);
  return (
    <div className={s.card} data-list="comments" style={{ overflowY: "auto", minHeight: 400, gap: 12 }}>
      <Text className={s.cardTitle}>{tl("Kommentare")}</Text>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <MentionField accountKey={api.key} value={draft} onChange={setDraft} placeholder={tl("Text markieren, dann kommentieren. Mit @ erwähnen Sie jemanden.")} />
      <div className={s.row}>
        <Button appearance="primary" size="small" disabled={!draft.trim()} onClick={() => void add()}>
          {tl("Kommentieren")}
        </Button>
        <Checkbox checked={showResolved} onChange={(_, d) => setShowResolved(!!d.checked)} label={tl("Erledigte zeigen")} />
      </div>
      {hint && (
        <Text size={200} className={s.muted}>
          {hint}
        </Text>
      )}
      {!comments && <Spinner size="tiny" />}
      {comments && threads.length === 0 && <Text className={s.muted}>{tl("Noch keine Kommentare.")}</Text>}
      {threads.map((t) => {
        const thread = [t, ...(comments ?? []).filter((c) => c.parent_id === t.id).sort((a, b) => a.created - b.created)];
        return (
          <div key={t.id} data-row={t.id} style={{ border: "1px solid var(--colorNeutralStroke2)", borderRadius: 8, padding: "8px 10px", opacity: t.resolved ? 0.65 : 1, display: "flex", flexDirection: "column", gap: 6 }}>
            {t.quote && (
              <div className={s.rowLink} onClick={() => onShow(t.start, t.end)} style={{ borderLeft: "3px solid #c19c00", paddingLeft: 8, fontStyle: "italic" }} title={tl("Im Text zeigen")}>
                <Text size={200} className={s.ellipsis} block>
                  {t.quote}
                </Text>
              </div>
            )}
            {thread.map((c) => (
              <div key={c.id} data-row={`c${c.id}`}>
                <div className={s.row} style={{ flexWrap: "nowrap" }}>
                  <Text weight="semibold" size={200} className={s.grow}>
                    {c.author || c.email}
                  </Text>
                  <Text size={100} className={s.muted}>
                    {fmtDateTime(c.created)}
                  </Text>
                  {c.email === me && <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={tl("Löschen")} onClick={() => void run(() => api.deleteDocComment(docId, c.id))} />}
                </div>
                <div style={{ fontSize: 13 }}>
                  <Markdown text={c.body} account={api.key} server="" />
                </div>
              </div>
            ))}
            <div className={s.row} style={{ flexWrap: "nowrap" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <MentionField accountKey={api.key} value={replies[t.id] ?? ""} onChange={(v) => setReplies((r) => ({ ...r, [t.id]: v }))} placeholder={tl("Antworten …")} />
              </div>
              <Button size="small" disabled={!(replies[t.id] ?? "").trim()} onClick={() => void run(() => api.addComment(docId, { start: 0, end: 0, body: (replies[t.id] ?? "").trim(), parent: t.id })).then(() => setReplies((r) => ({ ...r, [t.id]: "" })))}>
                {tl("Senden")}
              </Button>
            </div>
            {(canEdit || t.email === me) && (
              <div>
                <Button size="small" appearance="subtle" icon={t.resolved ? <ArrowUndo16Regular /> : <CheckmarkCircle16Regular />} onClick={() => void run(() => api.resolveComment(docId, t.id, !t.resolved))}>
                  {t.resolved ? tl("Wieder öffnen") : tl("Erledigt")}
                </Button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function HistoryPane({ api, docId, canEdit, revision, onRestore, account, server }: { api: SitesApi; docId: number; canEdit: boolean; revision: number; onRestore: (content: string) => void; account: string; server: string }) {
  const s = useSiteStyles();
  const [list, setList] = useState<DocRevision[] | null>(null);
  const [open, setOpen] = useState<{ rev: number; content: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.history(docId).then(
      (h) => setList([...h].sort((a, b) => b.rev - a.rev)),
      (e) => setError(errorMessage(e)),
    );
  }, [api, docId, revision]);
  return (
    <div className={s.card} data-list="history" style={{ overflowY: "auto", minHeight: 400, gap: 8 }}>
      <Text className={s.cardTitle}>{tl("Versionsverlauf")}</Text>
      {error && (
        <MessageBar intent="error">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      {!list && !error && <Spinner size="tiny" />}
      {open && (
        <div data-row="open" data-frame={open.rev} style={{ border: "1px solid var(--colorNeutralStroke2)", borderRadius: 8, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
          <div className={s.row}>
            <Text weight="semibold" className={s.grow}>
              {tl("Version {0}", open.rev)}
            </Text>
            {canEdit && (
              <Button size="small" appearance="primary" onClick={() => (onRestore(open.content), setOpen(null))}>
                {tl("Wiederherstellen")}
              </Button>
            )}
            <Button size="small" onClick={() => setOpen(null)}>
              {tl("Schließen")}
            </Button>
          </div>
          <div style={{ maxHeight: 300, overflowY: "auto", fontSize: 13 }}>
            <Markdown text={open.content} account={account} server={server} />
          </div>
        </div>
      )}
      {list?.map((r, i) => (
        <div
          key={r.rev}
          data-row={r.rev}
          className={s.rowLink}
          style={{ padding: "4px 2px" }}
          onClick={() =>
            void api.contentAt(docId, r.rev).then(
              (content) => setOpen({ rev: r.rev, content }),
              (e) => setError(errorMessage(e)),
            )
          }
        >
          <Text weight={i === 0 ? "semibold" : "regular"} block>
            {fmtDateTime(r.ts)} {i === 0 ? `· ${tl("Aktuelle Version")}` : ""}
          </Text>
          <Text size={200} className={s.muted}>
            {r.name || r.email} · +{r.added} −{r.removed}
          </Text>
        </div>
      ))}
      {list?.length === 0 && <Text className={s.muted}>{tl("Keine früheren Versionen.")}</Text>}
    </div>
  );
}

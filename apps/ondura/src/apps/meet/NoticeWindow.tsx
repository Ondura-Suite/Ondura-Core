// A notice of Ondura Meet in the corner of the screen
// (src-tauri/src/meet_notice.rs), in the style of the call window: a new
// message (picture, name, text; a click opens the conversation, "Reply"
// answers right there) or a meeting that started ("Join", "Message").
// It closes by itself after a while, not while the pointer is on it or
// one is writing a reply.

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Button, Input, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { ArrowReply20Regular, CalendarLtr28Regular, Chat20Regular, Send20Filled, Video20Regular } from "@fluentui/react-icons";
import { invoke } from "@tauri-apps/api/core";
import { PersonAvatar } from "../mail/personPhoto";
import { errorMessage } from "../../lib/api";
import { tl } from "../../lib/i18n";
import { CardHead, useCardStyles } from "./cornerCard";

type Notice = { id: number; kind: "message" | "meeting"; chat: number; call: number; name: string; email: string; title: string; text: string; room: string; video: boolean };

/** How long a notice stays (ms). */
const STAY = { message: 8000, meeting: 30000 };

const useStyles = makeStyles({
  body: { flex: 1, minHeight: 0, display: "flex", alignItems: "center", gap: "12px", padding: "2px 16px 8px 16px", cursor: "pointer" },
  who: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px" },
  text: { display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", wordBreak: "break-word", color: tokens.colorNeutralForeground2 },
  foot: { height: "44px", flexShrink: 0, display: "flex", alignItems: "center", gap: "6px", padding: "0 8px", backgroundColor: tokens.colorNeutralBackground3, borderTop: `1px solid ${tokens.colorNeutralStroke3}` },
  reply: { flex: 1, justifyContent: "flex-start" },
  input: { flex: 1 },
  send: { color: tokens.colorBrandForeground1 },
  meeting: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "4px", padding: "0 16px", textAlign: "center", minWidth: 0 },
  badge: { width: "56px", height: "56px", borderRadius: "28px", backgroundColor: tokens.colorBrandBackground2, display: "flex", alignItems: "center", justifyContent: "center", marginBottom: "6px", color: tokens.colorBrandForeground1 },
  line: { maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  buttons: { display: "flex", gap: "10px", padding: "12px 16px 14px 16px" },
  big: { "& .fui-Button__icon": { color: "inherit" }, ":hover .fui-Button__icon": { color: "inherit" }, ":hover:active .fui-Button__icon": { color: "inherit" }, flex: 1, height: "36px" },
  join: { backgroundColor: tokens.colorBrandBackground, color: tokens.colorNeutralForegroundOnBrand, ":hover": { backgroundColor: tokens.colorBrandBackgroundHover, color: tokens.colorNeutralForegroundOnBrand }, ":hover:active": { backgroundColor: tokens.colorBrandBackgroundPressed, color: tokens.colorNeutralForegroundOnBrand } },
  outline: { backgroundColor: "transparent", color: tokens.colorNeutralForeground1, border: `1px solid ${tokens.colorNeutralStroke1}`, ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover, color: tokens.colorNeutralForeground1 }, ":hover:active": { backgroundColor: tokens.colorNeutralBackground1Pressed, color: tokens.colorNeutralForeground1 } },
  error: { color: tokens.colorPaletteRedForeground1, fontWeight: 600, padding: "0 8px", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
});

export function NoticeWindow() {
  const c = useCardStyles();
  const s = useStyles();
  const n = (window as { __ONDURA_NOTICE__?: Notice }).__ONDURA_NOTICE__;
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [hover, setHover] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const close = () => n && void invoke("meet_note_close", { id: n.id }).catch(console.warn);
  const open = () => n && void invoke("meet_note_open", { id: n.id }).catch(console.warn);
  const join = () => n && void invoke("meet_note_join", { id: n.id }).catch(console.warn);

  // Gone after a while, unless one is on it or writing.
  useEffect(() => {
    if (!n || hover || replying) return;
    const t = setTimeout(close, STAY[n.kind] ?? 8000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hover, replying]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (replying) setReplying(false);
      else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replying]);

  if (!n) return null;

  const startReply = () => {
    setReplying(true);
    setError("");
    // The window takes the keyboard only now.
    void invoke("meet_note_height", { id: n.id, height: window.innerHeight, focus: true })
      .catch(() => {})
      .finally(() => setTimeout(() => input.current?.focus(), 50));
  };
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await invoke("meet_note_reply", { id: n.id, text });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const hoverProps = { onMouseEnter: () => setHover(true), onMouseLeave: () => setHover(false) };

  if (n.kind === "meeting") {
    return (
      <div className={c.root} role="alert" {...hoverProps}>
        <CardHead onClose={close} />
        <div className={mergeClasses("nx-in", s.meeting)}>
          <div className={s.badge}>
            <CalendarLtr28Regular />
          </div>
          <Text weight="semibold" size={400} className={s.line}>
            {n.title || tl("Besprechung")}
          </Text>
          <Text size={300} className={mergeClasses(c.muted, s.line)}>
            {tl("{0} hat die Besprechung gestartet", n.name)}
          </Text>
        </div>
        <div className={mergeClasses("nx-in", s.buttons)} style={{ "--wait": "90ms" } as CSSProperties}>
          <Button appearance="transparent" className={mergeClasses(s.big, s.join)} icon={<Video20Regular />} onClick={join}>
            {tl("Teilnehmen")}
          </Button>
          <Button appearance="transparent" className={mergeClasses(s.big, s.outline)} icon={<Chat20Regular />} onClick={open}>
            {tl("Nachricht")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className={c.root} role="alert" {...hoverProps}>
      <CardHead onClose={close} />
      <div className={mergeClasses("nx-in", s.body)} onClick={open}>
        <PersonAvatar email={n.email || null} name={n.name} size={40} />
        <div className={s.who}>
          <Text weight="semibold" size={300} truncate wrap={false} block>
            {n.title ? `${n.name} · ${n.title}` : n.name}
          </Text>
          <Text size={300} className={s.text}>
            {n.text}
          </Text>
        </div>
      </div>
      <div className={s.foot} data-frame={!replying ? "read" : error ? "error" : "write"}>
        {!replying ? (
          <Button appearance="subtle" className={s.reply} icon={<ArrowReply20Regular />} onClick={startReply}>
            {tl("Antworten")}
          </Button>
        ) : error ? (
          <Text size={200} className={s.error} title={error} onClick={() => setError("")}>
            {error}
          </Text>
        ) : (
          <>
            <Input
              ref={input}
              className={s.input}
              size="small"
              value={text}
              disabled={busy}
              placeholder={tl("Antwort schreiben …")}
              onChange={(_, d) => setText(d.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <Button appearance="subtle" className={s.send} icon={<Send20Filled />} aria-label={tl("Senden")} disabled={busy || !text.trim()} onClick={() => void send()} />
          </>
        )}
      </div>
    </div>
  );
}

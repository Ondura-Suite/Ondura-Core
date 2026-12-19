// The notes of a meeting chat (Teams: the "Notes" tab): one shared text that
// everyone in the meeting's conversation can edit. It is saved a moment
// after typing stops; when someone else saved in between, their version is
// loaded and one's own text goes to the clipboard.

import { useEffect, useRef, useState } from "react";
import { Spinner, Text, Textarea, makeStyles, tokens } from "@fluentui/react-components";
import { Note20Regular } from "@fluentui/react-icons";
import type { ChatNotes, MeetApi } from "./api";
import { LOCALE, tl } from "../../lib/i18n";

const useStyles = makeStyles({
  box: { flex: 1, display: "flex", flexDirection: "column", gap: "8px", padding: "12px 18px", minHeight: 0 },
  head: { display: "flex", alignItems: "center", gap: "8px" },
  state: { marginLeft: "auto", color: tokens.colorNeutralForeground3 },
  area: { flex: 1, minHeight: 0, "& textarea": { maxHeight: "none", height: "100%", lineHeight: "1.55", padding: "12px 14px" } },
});

const stamp = (n: ChatNotes) =>
  n.updated ? tl("Zuletzt bearbeitet von {0}, {1}", n.by, new Date(n.updated * 1000).toLocaleString(LOCALE, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })) : "";

export function MeetingNotes({ api, chat, report }: { api: MeetApi; chat: number; report: (e: unknown) => void }) {
  const s = useStyles();
  const [text, setText] = useState<string | null>(null);
  const [state, setState] = useState("");
  const base = useRef(0);
  const saved = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busy = useRef(false);
  const current = useRef("");
  useEffect(() => {
    let live = true;
    api.chatNotes(chat).then((n) => {
      if (!live) return;
      base.current = n.updated;
      saved.current = current.current = n.text;
      setText(n.text);
      setState(stamp(n));
    }, report);
    return () => {
      live = false;
    };
  }, [api, chat, report]);
  const save = async () => {
    if (busy.current) {
      timer.current = setTimeout(() => void save(), 400);
      return;
    }
    const t = current.current;
    if (t === saved.current) return;
    busy.current = true;
    setState(tl("Wird gespeichert …"));
    try {
      const r = await api.setChatNotes(chat, t, base.current);
      if (r.conflict) {
        await navigator.clipboard.writeText(t).catch(() => {});
        saved.current = current.current = r.text;
        setText(r.text);
        report(tl("{0} hat die Notizen gleichzeitig geändert. Deren Fassung ist geladen, Ihr Text liegt in der Zwischenablage.", r.by));
      }
      saved.current = r.text;
      base.current = r.updated;
      setState(r.conflict ? stamp(r) : `${tl("Gespeichert")} · ${stamp(r)}`);
    } catch (e) {
      setState("");
      report(e);
    } finally {
      busy.current = false;
    }
  };
  // Saved when leaving the tab too.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (current.current !== saved.current) void api.setChatNotes(chat, current.current, base.current).catch(() => {});
    },
    [api, chat],
  );
  if (text === null) return <Spinner size="small" style={{ margin: 24 }} />;
  return (
    <div className={s.box}>
      <div className={s.head}>
        <Note20Regular />
        <Text weight="semibold">{tl("Besprechungsnotizen")}</Text>
        <Text size={200} className={s.state}>
          {state}
        </Text>
      </div>
      <Textarea
        className={s.area}
        resize="none"
        value={text}
        placeholder={tl("Noch keine Notizen. Schreiben Sie hier Agenda, Beschlüsse und Aufgaben auf. Alle im Besprechungschat können bearbeiten.")}
        onChange={(_, d) => {
          setText(d.value);
          current.current = d.value;
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => void save(), 1200);
        }}
        onBlur={() => {
          if (timer.current) clearTimeout(timer.current);
          void save();
        }}
      />
    </div>
  );
}

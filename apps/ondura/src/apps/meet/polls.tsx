// Polls in Ondura Meet: asked in a conversation (kept on the server, see
// `/chat/poll`) or during a call (sent to everyone in it). One card shows
// the question, the options with their votes and who voted, unless the poll
// is anonymous.

import { useState, type CSSProperties } from "react";
import { Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Text, Textarea, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { tl } from "../../lib/i18n";
import { askUser } from "../../shell/confirm";

export interface PollView {
  question: string;
  opts: string[];
  multi: boolean;
  anon: boolean;
  closed: boolean;
  /** Votes per option. */
  counts: number[];
  /** People who voted. */
  voters: number;
  /** The options I chose. */
  mine: number[];
  /** Who chose each option (not for anonymous polls). */
  who?: number[][];
}

export interface NewPoll {
  question: string;
  options: string[];
  multi: boolean;
  anon: boolean;
}

/** What a click on option `i` makes of my choices. */
export function pollChoose(p: Pick<PollView, "multi" | "mine">, i: number): number[] {
  if (p.multi) return p.mine.includes(i) ? p.mine.filter((x) => x !== i) : [...p.mine, i].sort((a, b) => a - b);
  return p.mine.includes(i) ? [] : [i];
}

const useStyles = makeStyles({
  card: { display: "flex", flexDirection: "column", gap: "6px", minWidth: "240px", maxWidth: "420px" },
  opt: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "6px 10px",
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    cursor: "pointer",
    overflow: "hidden",
    textAlign: "left",
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase300,
    ":disabled": { cursor: "default" },
  },
  on: { border: `1px solid ${tokens.colorBrandStroke1}` },
  bar: { position: "absolute", inset: 0, backgroundColor: tokens.colorBrandBackground2, zIndex: 0 },
  text: { position: "relative", zIndex: 1, flex: 1, minWidth: 0 },
  count: { position: "relative", zIndex: 1, fontWeight: tokens.fontWeightSemibold },
  foot: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" },
  muted: { color: tokens.colorNeutralForeground3 },
});

export function PollCard({ poll, names, canEnd, onVote, onEnd }: { poll: PollView; names: (id: number) => string; canEnd: boolean; onVote: (choices: number[]) => void; onEnd: () => void }) {
  const s = useStyles();
  const top = Math.max(1, ...poll.counts);
  const notes = [poll.multi && tl("Mehrere Antworten möglich"), poll.anon && tl("Anonym"), poll.closed && tl("Beendet")].filter(Boolean).join(" · ");
  return (
    <div className={s.card}>
      <Text weight="semibold">📊 {poll.question}</Text>
      {notes && (
        <Text size={200} className={s.muted}>
          {notes}
        </Text>
      )}
      {poll.opts.map((o, i) => {
        const who = poll.who?.[i]?.map(names).filter(Boolean).join(", ");
        const button = (
          <button key={i} className={mergeClasses("nx-press", s.opt, poll.mine.includes(i) && s.on)} disabled={poll.closed} onClick={() => onVote(pollChoose(poll, i))}>
            <span className={mergeClasses("nx-fill", s.bar)} style={{ "--n": (poll.counts[i] ?? 0) / top } as CSSProperties} />
            <span className={s.text}>
              {poll.multi ? (poll.mine.includes(i) ? "☑ " : "☐ ") : poll.mine.includes(i) ? "◉ " : "○ "}
              {o}
            </span>
            <span className={s.count}>{poll.counts[i] ?? 0}</span>
          </button>
        );
        return who ? (
          <Tooltip key={i} content={who} relationship="description">
            {button}
          </Tooltip>
        ) : (
          button
        );
      })}
      <div className={s.foot}>
        <Text size={200} className={s.muted}>
          {poll.voters === 1 ? tl("1 Stimme") : tl("{0} Stimmen", poll.voters)}
        </Text>
        {canEnd && !poll.closed && (
          <Button size="small" onClick={() => void askUser(tl("Die Umfrage beenden? Danach kann niemand mehr abstimmen."), tl("Umfrage beenden")).then((yes) => yes && onEnd())}>
            {tl("Umfrage beenden")}
          </Button>
        )}
      </div>
    </div>
  );
}

export function PollDialog({ open, onClose, onCreate }: { open: boolean; onClose: () => void; onCreate: (p: NewPoll) => void }) {
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState("");
  const [multi, setMulti] = useState(false);
  const [anon, setAnon] = useState(false);
  const opts = [...new Set(options.split("\n").map((x) => x.trim()).filter(Boolean))].slice(0, 12);
  const ok = !!question.trim() && opts.length >= 2;
  const create = () => {
    if (!ok) return;
    onCreate({ question: question.trim(), options: opts, multi, anon });
    setQuestion("");
    setOptions("");
    setMulti(false);
    setAnon(false);
  };
  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <DialogBody>
          <DialogTitle>{tl("Umfrage")}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Field label={tl("Frage")} required>
              <Input value={question} maxLength={500} onChange={(_, d) => setQuestion(d.value)} autoFocus />
            </Field>
            <Field label={tl("Antworten, eine pro Zeile (2 bis 12)")} required>
              <Textarea rows={4} value={options} onChange={(_, d) => setOptions(d.value)} />
            </Field>
            <Checkbox checked={multi} label={tl("Mehrere Antworten erlauben")} onChange={(_, d) => setMulti(!!d.checked)} />
            <Checkbox checked={anon} label={tl("Anonym (niemand sieht, wer was gewählt hat)")} onChange={(_, d) => setAnon(!!d.checked)} />
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{tl("Abbrechen")}</Button>
            <Button appearance="primary" disabled={!ok} onClick={create}>
              {tl("Umfrage starten")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

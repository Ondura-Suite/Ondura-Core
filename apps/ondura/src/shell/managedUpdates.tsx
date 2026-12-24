// Ondura on this computer managed by the organisation's Ondura server (see
// src-tauri/src/managed_updates.rs): the one-time question whether it may,
// and the dialog in the account menu to take it back. Asked once per server,
// in the window that has the focus; the Microsoft Store app and installations
// that can't update themselves are never asked.

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Spinner, Switch, Text, makeStyles, tokens } from "@fluentui/react-components";
import { ArrowSync20Regular, DesktopPulse20Regular, EyeOff20Regular } from "@fluentui/react-icons";
import { errorMessage, isTauri } from "../lib/api";
import { tl } from "../lib/i18n";
import { useNotify } from "./notify";

export interface Question {
  server: string;
  organization: string;
  host: string;
  /** The background service runs here once it is allowed. */
  agent: boolean;
}

export interface Management {
  server: string;
  organization: string;
  host: string;
  allowed: boolean;
  agent: boolean;
}

const useStyles = makeStyles({
  content: { display: "flex", flexDirection: "column", gap: "12px" },
  points: { display: "flex", flexDirection: "column", gap: "10px", margin: 0, padding: 0, listStyleType: "none" },
  point: { display: "flex", gap: "10px", alignItems: "flex-start", "& > svg": { flexShrink: 0, color: "var(--nx-tint)" } },
  muted: { color: tokens.colorNeutralForeground3 },
  server: { display: "flex", flexDirection: "column", gap: "4px", padding: "10px 12px", borderRadius: tokens.borderRadiusLarge, backgroundColor: tokens.colorNeutralBackground2 },
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" },
  name: { display: "flex", flexDirection: "column", minWidth: 0 },
});

/** What the organisation can do and see, and what it can't. */
function Points() {
  const s = useStyles();
  return (
    <ul className={s.points}>
      <li className={s.point}>
        <ArrowSync20Regular />
        <Text>{tl("Sie kann Ondura auf eine bestimmte Version aktualisieren. Updates kommen weiter direkt von Ondura und werden vor der Installation geprüft.")}</Text>
      </li>
      <li className={s.point}>
        <DesktopPulse20Regular />
        <Text>{tl("Sie sieht Computername, Betriebssystem, Modell, Seriennummer und Hardware (Prozessor, Arbeitsspeicher, Laufwerke, Grafikkarte).")}</Text>
      </li>
      <li className={s.point}>
        <EyeOff20Regular />
        <Text>{tl("Sie sieht nicht, welche Dateien und Programme auf dem Computer sind, und kann dort nichts löschen.")}</Text>
      </li>
    </ul>
  );
}

export function QuestionDialog({ q, onAnswer }: { q: Question; onAnswer: (allow: boolean) => void }) {
  const s = useStyles();
  const later = <Text className={s.muted}>{tl("Sie können das jederzeit ändern: im Konto-Menü oben rechts unter „Verwaltung dieses Computers“.")}</Text>;
  let title = tl("Updates durch Ihre Organisation verwalten?");
  let text = (
    <>
      <Text>{tl("„{0}“ ({1}) möchte die Updates von Ondura auf diesem Gerät verwalten. Die Organisation kann dann ein Update auf eine bestimmte Version anstoßen, das Ondura im Hintergrund installiert.", q.organization, q.host)}</Text>
      <Text>{tl("Die Updates selbst kommen weiter direkt von Ondura und werden vor der Installation wie immer geprüft. Wenn Sie ablehnen, kann die Organisation keine Updates anstoßen, und Ondura aktualisiert sich weiter selbst.")}</Text>
    </>
  );
  if (q.agent) {
    title = tl("Verwaltung durch Ihre Organisation erlauben?");
    text = (
      <>
        <Text>{tl("„{0}“ ({1}) möchte Ondura auf diesem Computer verwalten. Dafür läuft ein kleiner Dienst im Hintergrund, auch wenn Ondura geschlossen ist. Das bedeutet für Ihre Organisation:", q.organization, q.host)}</Text>
        <Points />
        {later}
      </>
    );
  }
  return (
    <Dialog open modalType="alert">
      <DialogSurface style={{ maxWidth: 540 }}>
        <DialogBody>
          <DialogTitle>{title}</DialogTitle>
          <DialogContent className={s.content}>{text}</DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={() => onAnswer(true)}>
              {tl("Erlauben")}
            </Button>
            <Button onClick={() => onAnswer(false)}>{tl("Nicht erlauben")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export function ManagedUpdatesQuestion() {
  const [q, setQ] = useState<Question | null>(null);
  useEffect(() => {
    if (!isTauri) return;
    let stop = false;
    const look = async () => {
      if (stop || !document.hasFocus()) return;
      const open = await invoke<Question[]>("managed_updates_pending").catch(() => []);
      // Answered meanwhile (in another window): gone here too.
      if (!stop) setQ((cur) => open.find((o) => o.server === cur?.server) ?? open[0] ?? null);
    };
    // Not in the middle of the start.
    const t = setTimeout(() => void look(), 4000);
    window.addEventListener("focus", look);
    return () => {
      stop = true;
      clearTimeout(t);
      window.removeEventListener("focus", look);
    };
  }, []);
  if (!q) return null;
  const answer = async (allow: boolean) => {
    await invoke("managed_updates_answer", { server: q.server, allow }).catch(() => {});
    const rest = await invoke<Question[]>("managed_updates_pending").catch(() => []);
    setQ(rest[0] ?? null);
  };
  return <QuestionDialog q={q} onAnswer={(allow) => void answer(allow)} />;
}

/** The servers that may manage Ondura here, each with a switch. */
export function ManagementList({ list, onChange }: { list: Management[]; onChange: (m: Management, allow: boolean) => void }) {
  const s = useStyles();
  if (!list.length) return <Text className={s.muted}>{tl("Hier gibt es nichts zu verwalten: Ihr Server bietet es nicht an, oder Ondura wird auf diesem Gerät auf anderem Weg aktualisiert.")}</Text>;
  return (
    <>
      <Text>{tl("Wenn Sie es erlauben, verwaltet Ihre Organisation Ondura auf diesem Computer. Das bedeutet:")}</Text>
      <Points />
      {list.map((m) => (
        <div key={m.server} className={s.server}>
          <div className={s.head}>
            <span className={s.name}>
              <Text weight="semibold">{m.organization}</Text>
              <Text size={200} className={s.muted}>{m.host}</Text>
            </span>
            <Switch checked={m.allowed} aria-label={tl("Verwaltung durch „{0}“ erlauben", m.organization)} onChange={(_, d) => onChange(m, d.checked)} />
          </div>
          {!m.agent && <Text size={200} className={s.muted}>{tl("Hier geht es nur um Updates: Der Dienst im Hintergrund ist auf diesem Gerät nicht verfügbar, Gerätedaten werden nicht gezeigt.")}</Text>}
        </div>
      ))}
    </>
  );
}

export function ManagementDialog({ onClose }: { onClose: () => void }) {
  const s = useStyles();
  const notify = useNotify();
  const [list, setList] = useState<Management[] | null>(null);
  useEffect(() => {
    invoke<Management[]>("managed_updates_overview")
      .then(setList)
      .catch(() => setList([]));
  }, []);
  const change = async (m: Management, allow: boolean) => {
    try {
      await invoke("managed_updates_answer", { server: m.server, allow });
      setList((l) => l?.map((o) => (o.server === m.server ? { ...o, allowed: allow } : o)) ?? l);
    } catch (e) {
      notify(tl("Verwaltung dieses Computers"), errorMessage(e), "error");
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 540 }}>
        <DialogBody>
          <DialogTitle>{tl("Verwaltung dieses Computers")}</DialogTitle>
          <DialogContent className={s.content}>{list ? <ManagementList list={list} onChange={(m, allow) => void change(m, allow)} /> : <Spinner />}</DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{tl("Schließen")}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

// Meet → Settings, like Teams: General, Notifications and activity, Devices,
// Calls, Privacy (read receipts, blocked people) and Keyboard shortcuts.
// Notifications, sound and privacy are kept by the server for all devices
// (GET/POST /settings `meet`, POST /chat/block); the rest on this computer.

import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Input,
  Option,
  Radio,
  RadioGroup,
  Spinner,
  Switch,
  Text,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import { Alert20Regular, Call20Regular, Dismiss20Regular, Keyboard20Regular, LockClosed20Regular, Mic20Regular, Play20Regular, Prohibited20Regular, Settings20Regular, Video20Regular } from "@fluentui/react-icons";
import { tl } from "../../lib/i18n";
import { suggestOnduraPeople } from "../../lib/onduraPeople";
import { RecipientInput } from "../mail/RecipientInput";
import { PersonAvatar } from "../mail/personPhoto";
import { PANE } from "../../shell/theme";
import { NOISE_MODES, type NoiseMode } from "./denoise";
import { canChooseSpeaker, devices, listDevices, rememberDevice, videoConstraints } from "./devices";
import { callSound } from "./sounds";
import type { MeetApi, MeetPrefs } from "./api";

// ------------------------------------------------------ on this computer --

export type LocalKey = "density" | "noPreviews" | "ctrlEnter" | "joinMuted" | "joinCamOff";

export function meetLocal(k: LocalKey): string {
  try {
    return localStorage.getItem("ondura.meet." + k) ?? "";
  } catch {
    return "";
  }
}

export function setMeetLocal(k: LocalKey, v: string) {
  try {
    if (v) localStorage.setItem("ondura.meet." + k, v);
    else localStorage.removeItem("ondura.meet." + k);
  } catch {
    /* not kept */
  }
  window.dispatchEvent(new Event("ondura-meet-local"));
}

/** Re-renders when a setting kept on this computer changes. */
export function useMeetLocal(k: LocalKey): string {
  const [v, setV] = useState(() => meetLocal(k));
  useEffect(() => {
    const on = () => setV(meetLocal(k));
    window.addEventListener("ondura-meet-local", on);
    return () => window.removeEventListener("ondura-meet-local", on);
  }, [k]);
  return v;
}

/** The server-kept settings this window follows (the ring's sound). */
export const meetPrefs: { sound: boolean; blocked: string[] } = { sound: true, blocked: [] };

export async function loadMeetPrefs(api: MeetApi) {
  try {
    const r = await api.prefs();
    meetPrefs.sound = r.meet?.sound !== false;
    meetPrefs.blocked = (r.meetBlocked ?? []).map((x) => x.email.toLowerCase());
  } catch {
    /* keep the last */
  }
}

const DEFAULTS: MeetPrefs = { readReceipts: true, messages: true, previews: true, mentions: true, replies: true, reactions: true, meetingStarted: true, sound: true };

// ------------------------------------------------------------ shortcuts --

const KEYS: [string, [string, () => string][]][] = [
  [
    "Allgemein",
    [
      ["Strg+.", () => tl("Tastenkombinationen anzeigen")],
      ["Strg+,", () => tl("Einstellungen öffnen")],
      ["Strg+E", () => tl("Chats durchsuchen")],
      ["Strg+N", () => tl("Neuen Chat beginnen")],
      ["Strg+Alt+M", () => tl("Besprechung planen")],
      ["Strg+Umschalt+F", () => tl("Chatliste filtern")],
      ["Strg+1", () => tl("Aktivität")],
      ["Strg+2", () => tl("Chat")],
      ["Strg+4", () => tl("Kalender")],
      ["Strg+5", () => tl("Anrufe")],
    ],
  ],
  [
    "Nachrichten",
    [
      ["Enter", () => tl("Nachricht senden")],
      ["Umschalt+Enter", () => tl("Neue Zeile")],
      ["Strg+Umschalt+X", () => tl("Eingabefeld erweitern (Formatieren)")],
      ["Strg+Enter", () => tl("Senden (erweitertes Eingabefeld)")],
      ["Strg+B", () => tl("Fett")],
      ["Strg+I", () => tl("Kursiv")],
      ["Strg+U", () => tl("Unterstrichen")],
      ["Strg+K", () => tl("Link einfügen")],
      ["@", () => tl("Jemanden erwähnen")],
      ["Esc", () => tl("Bearbeiten oder Antworten abbrechen")],
    ],
  ],
  [
    "Anrufe und Besprechungen",
    [
      ["Strg+Umschalt+S", () => tl("Anruf mit Audio annehmen")],
      ["Strg+Umschalt+A", () => tl("Anruf mit Video annehmen")],
      ["Strg+Umschalt+D", () => tl("Anruf ablehnen")],
      ["Strg+Umschalt+M", () => tl("Stummschalten ein/aus")],
      ["Strg+Umschalt+O", () => tl("Kamera ein/aus")],
      ["Strg+Umschalt+K", () => tl("Hand heben oder senken")],
      ["Strg+Umschalt+E", () => tl("Bildschirm freigeben")],
      ["Strg+Umschalt+H", () => tl("Anruf verlassen")],
    ],
  ],
];

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || "");
const keyName = (p: string) => (p === "Strg" ? (isMac ? "⌘" : tl("Strg")) : p === "Umschalt" ? (isMac ? "⇧" : tl("Umschalt")) : p === "Alt" && isMac ? "⌥" : p);

function KeyList({ filter }: { filter: string }) {
  const s = useStyles();
  const q = filter.trim().toLowerCase();
  const groups = KEYS.map(([g, rows]) => [g, rows.filter(([k, l]) => !q || l().toLowerCase().includes(q) || k.toLowerCase().includes(q))] as const).filter(([, r]) => r.length);
  if (!groups.length) return <Text className={s.muted}>{tl("Keine Treffer")}</Text>;
  return (
    <>
      {groups.map(([g, rows]) => (
        <div key={g}>
          <Text block weight="semibold" className={s.h3}>
            {tl(g)}
          </Text>
          {rows.map(([k, l]) => (
            <div key={k} className={s.keyRow}>
              <span>{l()}</span>
              <span>
                {k.split("+").map((p, i) => (
                  <span key={i}>
                    {i > 0 && " + "}
                    <kbd className={s.kbd}>{keyName(p)}</kbd>
                  </span>
                ))}
              </span>
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

/** Ctrl+. anywhere in Meet. */
export function KeysDialog({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState("");
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle action={<Button appearance="subtle" icon={<Dismiss20Regular />} aria-label={tl("Schließen")} onClick={onClose} />}>{tl("Tastenkombinationen")}</DialogTitle>
          <DialogContent style={{ maxHeight: "65vh", overflowY: "auto" }}>
            <Input autoFocus value={q} onChange={(_, d) => setQ(d.value)} placeholder={tl("Tastenkombinationen suchen")} style={{ width: "100%", marginBottom: 8 }} />
            <KeyList filter={q} />
          </DialogContent>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

// -------------------------------------------------------------- the page --

type Tab = "general" | "notify" | "devices" | "calls" | "privacy" | "keys";

export function MeetSettings({ api, rulesReceipts, onOpenCalls, report, notify }: { api: MeetApi; rulesReceipts: boolean; onOpenCalls: () => void; report: (e: unknown) => void; notify: (text: string) => void }) {
  const s = useStyles();
  const [tab, setTab] = useState<Tab>(() => (sessionStorage.getItem("ondura.meet.setTab") as Tab) || "general");
  useEffect(() => sessionStorage.setItem("ondura.meet.setTab", tab), [tab]);
  const [prefs, setPrefs] = useState<MeetPrefs | null>(null);
  const [blocked, setBlocked] = useState<{ id: number; name: string; email: string }[]>([]);
  const load = useMemo(
    () => async () => {
      try {
        const r = await api.prefs();
        setPrefs({ ...DEFAULTS, ...(r.meet ?? {}) });
        setBlocked(r.meetBlocked ?? []);
        await loadMeetPrefs(api);
      } catch (e) {
        report(e);
      }
    },
    [api, report],
  );
  useEffect(() => void load(), [load]);
  const save = async (patch: Partial<MeetPrefs>) => {
    if (!prefs) return;
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try {
      await api.savePrefs(next);
      meetPrefs.sound = next.sound;
      notify(tl("Gespeichert"));
    } catch (e) {
      report(e);
      setPrefs(prefs);
    }
  };
  const tabs: [Tab, ReactElement, string][] = [
    ["general", <Settings20Regular key="g" />, tl("Allgemein")],
    ["notify", <Alert20Regular key="n" />, tl("Benachrichtigungen und Aktivität")],
    ["devices", <Mic20Regular key="d" />, tl("Geräte")],
    ["calls", <Call20Regular key="c" />, tl("Anrufe")],
    ["privacy", <LockClosed20Regular key="p" />, tl("Datenschutz")],
    ["keys", <Keyboard20Regular key="k" />, tl("Tastenkombinationen")],
  ];
  const row = (label: string, hint: string | undefined, control: ReactElement) => (
    <div className={s.row}>
      <span className={s.rowText}>
        <Text weight="semibold">{label}</Text>
        {hint && <Text size={200} className={s.muted}>{hint}</Text>}
      </span>
      {control}
    </div>
  );
  const sw = (k: keyof MeetPrefs, label: string, hint?: string, disabled?: boolean) => row(label, hint, <Switch checked={!!prefs?.[k] && !disabled} disabled={!prefs || disabled} onChange={(_, d) => void save({ [k]: d.checked })} />);
  const local = (k: LocalKey, label: string, hint: string | undefined, onWhen: boolean) => row(label, hint, <LocalSwitch k={k} onWhen={onWhen} onSaved={() => notify(tl("Gespeichert"))} />);
  return (
    <section className={s.page} aria-label={tl("Einstellungen")}>
      <nav className={s.nav} data-mark="::after">
        <Text size={500} weight="semibold" className={s.navTitle}>
          {tl("Einstellungen")}
        </Text>
        {tabs.map(([k, ic, l]) => (
          <button key={k} data-on={tab === k || undefined} className={mergeClasses(s.navBtn, tab === k && s.navOn)} onClick={() => setTab(k)} aria-current={tab === k}>
            {ic}
            <span>{l}</span>
          </button>
        ))}
      </nav>
      <div className={s.pane} data-frame={prefs || tab === "keys" || tab === "devices" || tab === "general" ? tab : ""} data-step={16}>
        <Text size={500} weight="semibold" block style={{ marginBottom: 12 }}>
          {tabs.find((x) => x[0] === tab)![2]}
        </Text>
        {tab !== "keys" && tab !== "devices" && tab !== "general" && !prefs && <Spinner size="small" />}
        {tab === "general" && (
          <>
            <Text block weight="semibold" className={s.h3}>
              {tl("Design und Sprache")}
            </Text>
            <Text block size={200} className={s.muted}>
              {tl("Hell oder dunkel, Akzentfarbe und Sprache gelten für alle Ondura-Apps und werden in den Einstellungen der App festgelegt.")}
            </Text>
            <Text block weight="semibold" className={s.h3}>
              {tl("Chatdichte")}
            </Text>
            <Density onSaved={() => notify(tl("Gespeichert"))} />
            <Text block weight="semibold" className={s.h3}>
              {tl("Chat")}
            </Text>
            {local("noPreviews", tl("Linkvorschauen anzeigen"), tl("Eine Karte mit Titel und Bild unter Nachrichten mit Link"), false)}
            {local("ctrlEnter", tl("Mit Eingabetaste senden"), tl("Aus: Eingabe beginnt eine neue Zeile, Strg+Eingabe sendet"), false)}
          </>
        )}
        {tab === "notify" && prefs && (
          <>
            <Text block size={200} className={s.muted}>
              {tl("Legen Sie fest, was Sie als Benachrichtigung und in der Aktivität erreicht.")}
            </Text>
            <Text block weight="semibold" className={s.h3}>
              {tl("Chat")}
            </Text>
            {sw("messages", tl("Chatnachrichten"), tl("Eine Benachrichtigung für neue Nachrichten (Erwähnungen und dringende Nachrichten kommen immer)"))}
            {sw("previews", tl("Nachrichtenvorschau anzeigen"), tl("Aus: Benachrichtigungen nennen nur den Absender, nicht den Text"))}
            <Text block weight="semibold" className={s.h3}>
              {tl("Aktivität")}
            </Text>
            {sw("mentions", tl("@Erwähnungen"), tl("Wenn jemand Sie oder alle erwähnt"))}
            {sw("replies", tl("Antworten auf meine Nachrichten"))}
            {sw("reactions", tl("Reaktionen auf meine Nachrichten"))}
            <Text block weight="semibold" className={s.h3}>
              {tl("Besprechungen")}
            </Text>
            {sw("meetingStarted", tl("Besprechung gestartet"), tl("Ein Hinweis mit „Teilnehmen“, wenn eine Ihrer Besprechungen beginnt"))}
            <Text block weight="semibold" className={s.h3}>
              {tl("Ton")}
            </Text>
            {sw("sound", tl("Ton bei Benachrichtigungen und eingehenden Anrufen"), tl("Gilt für die Ondura-Apps auf all Ihren Geräten"))}
            <Text block size={200} className={s.muted} style={{ marginTop: 12 }}>
              {tl("Jeder Chat lässt sich außerdem über sein …-Menü auf Alle, Nur @Erwähnungen oder Aus stellen.")}
            </Text>
          </>
        )}
        {tab === "devices" && <Devices />}
        {tab === "calls" && prefs && (
          <>
            <Text block weight="semibold" className={s.h3}>
              {tl("Eingehende Anrufe")}
            </Text>
            {sw("sound", tl("Bei eingehenden Anrufen klingeln"), tl("Wie die Ton-Einstellung unter Benachrichtigungen"))}
            {row(
              tl("Klingelton"),
              tl("Hören Sie sich an, wie eingehende Anrufe klingen"),
              <Button
                icon={<Play20Regular />}
                onClick={() => {
                  const stop = callSound("ring", 0.8);
                  setTimeout(stop, 4200);
                }}
              >
                {tl("Abspielen")}
              </Button>,
            )}
            <Text block weight="semibold" className={s.h3}>
              {tl("Besprechungen beitreten")}
            </Text>
            {local("joinMuted", tl("Mit ausgeschaltetem Mikrofon beitreten"), tl("Auf diesem Computer"), true)}
            {local("joinCamOff", tl("Mit ausgeschalteter Kamera beitreten"), tl("Auf diesem Computer"), true)}
            <Text block weight="semibold" className={s.h3}>
              {tl("Kurzwahl")}
            </Text>
            <Button icon={<Call20Regular />} onClick={onOpenCalls}>
              {tl("In Anrufe verwalten")}
            </Button>
          </>
        )}
        {tab === "privacy" && prefs && (
          <>
            <Text block weight="semibold" className={s.h3}>
              {tl("Lesebestätigungen")}
            </Text>
            {sw("readReceipts", tl("Lesebestätigungen senden und anzeigen"), rulesReceipts ? tl("Aus: Andere sehen nicht, wann Sie ihre Nachrichten gelesen haben, und Sie sehen es bei ihnen auch nicht") : tl("Für Ihre Organisation ausgeschaltet"), !rulesReceipts)}
            <Text block weight="semibold" className={s.h3}>
              {tl("Blockierte Kontakte")}
            </Text>
            <Text block size={200} className={s.muted}>
              {tl("Blockierte Personen können Ihnen keine Einzelnachrichten senden und Sie nicht anrufen. Für sie sind Sie offline.")}
            </Text>
            <BlockAdd
              api={api}
              onBlock={async (email) => {
                try {
                  await api.block(email, true);
                  notify(tl("Blockiert"));
                  await load();
                } catch (e) {
                  report(e);
                }
              }}
            />
            {blocked.length ? (
              blocked.map((b) => (
                <div key={b.email} className={s.row}>
                  <PersonAvatar email={b.email} name={b.name || b.email} size={28} />
                  <span className={s.rowText}>
                    <Text weight="semibold">{b.name || b.email}</Text>
                    <Text size={200} className={s.muted}>
                      {b.email}
                    </Text>
                  </span>
                  <Button
                    onClick={async () => {
                      try {
                        await api.block(b.email, false);
                        notify(tl("Blockierung aufgehoben"));
                        await load();
                      } catch (e) {
                        report(e);
                      }
                    }}
                  >
                    {tl("Blockierung aufheben")}
                  </Button>
                </div>
              ))
            ) : (
              <Text block size={200} className={s.muted} style={{ marginTop: 8 }}>
                {tl("Sie haben niemanden blockiert.")}
              </Text>
            )}
          </>
        )}
        {tab === "keys" && (
          <>
            <Text block size={200} className={s.muted}>
              {tl("Auch überall in Meet mit Strg+. zu öffnen.")}
            </Text>
            <KeyList filter="" />
          </>
        )}
      </div>
    </section>
  );
}

function LocalSwitch({ k, onWhen, onSaved }: { k: LocalKey; onWhen: boolean; onSaved: () => void }) {
  const v = useMeetLocal(k) === "1";
  return <Switch checked={onWhen ? v : !v} onChange={(_, d) => (setMeetLocal(k, d.checked === onWhen ? "1" : ""), onSaved())} />;
}

function Density({ onSaved }: { onSaved: () => void }) {
  const v = useMeetLocal("density") || "comfy";
  return (
    <RadioGroup layout="horizontal" value={v} onChange={(_, d) => (setMeetLocal("density", d.value === "compact" ? "compact" : ""), onSaved())}>
      <Radio value="comfy" label={tl("Komfortabel")} />
      <Radio value="compact" label={tl("Kompakt")} />
    </RadioGroup>
  );
}

function BlockAdd({ api, onBlock }: { api: MeetApi; onBlock: (email: string) => Promise<void> }) {
  const s = useStyles();
  const [who, setWho] = useState("");
  const addr = who.replace(/^.*<([^>]+)>.*$/, "$1").replace(/[,;\s]+$/, "").trim();
  const go = () => addr.includes("@") && void onBlock(addr).then(() => setWho(""));
  return (
    <div className={s.blockAdd}>
      <RecipientInput value={who} onChange={setWho} single suggest={(q) => suggestOnduraPeople(api.key, q)} minChars={1} appearance="outline" placeholder={tl("Name oder E-Mail-Adresse")} onEnter={go} style={{ flex: 1 }} />
      <Button icon={<Prohibited20Regular />} disabled={!addr.includes("@")} onClick={go}>
        {tl("Blockieren")}
      </Button>
    </div>
  );
}

function Devices() {
  const s = useStyles();
  const [lists, setLists] = useState<Record<"audioinput" | "videoinput" | "audiooutput", MediaDeviceInfo[]> | null>(null);
  const [choice, setChoice] = useState(devices);
  const [cam, setCam] = useState<MediaStream | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    void Promise.all([listDevices("audioinput"), listDevices("videoinput"), listDevices("audiooutput")]).then(([a, v, o]) => setLists({ audioinput: a, videoinput: v, audiooutput: o }));
  }, []);
  useEffect(() => {
    if (video.current) video.current.srcObject = cam;
    return () => cam?.getTracks().forEach((t) => t.stop());
  }, [cam]);
  const pick = (kind: "audioinput" | "videoinput" | "audiooutput", key: "mic" | "cam" | "speaker", label: string) => {
    const list = lists?.[kind] ?? [];
    const sel = list.find((d) => d.deviceId === choice[key]);
    const name = (d: MediaDeviceInfo, i: number) => d.label || tl("Gerät {0}", i + 1);
    return (
      <div className={s.row}>
        <span className={s.rowText}>
          <Text weight="semibold">{label}</Text>
        </span>
        <Dropdown
          style={{ minWidth: 260 }}
          value={sel ? name(sel, list.indexOf(sel)) : tl("Systemstandard")}
          selectedOptions={[sel?.deviceId ?? ""]}
          onOptionSelect={(_, d) => (rememberDevice(key, d.optionValue ?? ""), setChoice(devices()))}
        >
          <Option value="">{tl("Systemstandard")}</Option>
          {list.map((d, i) => (
            <Option key={d.deviceId} value={d.deviceId}>
              {name(d, i)}
            </Option>
          ))}
        </Dropdown>
      </div>
    );
  };
  const noiseName = (m: NoiseMode) => ({ auto: tl("Automatisch"), off: tl("Aus"), low: tl("Niedrig"), high: tl("Hoch") })[m];
  return (
    <>
      <Text block size={200} className={s.muted}>
        {tl("Wird für Anrufe und Besprechungen auf diesem Computer verwendet.")}
      </Text>
      {pick("audioinput", "mic", tl("Mikrofon"))}
      <div className={s.row}>
        <span className={s.rowText}>
          <Text weight="semibold">{tl("Rauschunterdrückung")}</Text>
          <Text size={200} className={s.muted}>
            {tl("Filtert Hintergrundgeräusche aus Ihrem Mikrofon")}
          </Text>
        </span>
        <Dropdown style={{ minWidth: 260 }} value={noiseName(choice.noise)} selectedOptions={[choice.noise]} onOptionSelect={(_, d) => (rememberDevice("noise", (d.optionValue as NoiseMode) ?? "auto"), setChoice(devices()))}>
          {NOISE_MODES.map((m) => (
            <Option key={m} value={m}>
              {noiseName(m)}
            </Option>
          ))}
        </Dropdown>
      </div>
      {canChooseSpeaker && pick("audiooutput", "speaker", tl("Lautsprecher"))}
      <div className={s.row}>
        <span className={s.rowText}>
          <Text weight="semibold">{tl("Lautsprecher testen")}</Text>
          <Text size={200} className={s.muted}>
            {tl("Spielt einen kurzen Ton ab")}
          </Text>
        </span>
        <Button icon={<Play20Regular />} onClick={() => callSound("joined", 1, true)}>
          {tl("Abspielen")}
        </Button>
      </div>
      {pick("videoinput", "cam", tl("Kamera"))}
      <div className={s.row}>
        <span className={s.rowText}>
          <Text weight="semibold">{tl("Kameravorschau")}</Text>
          <Text size={200} className={s.muted}>
            {tl("Sehen Sie sich vor einem Anruf an, wie Sie aussehen")}
          </Text>
        </span>
        <Button
          icon={<Video20Regular />}
          onClick={async () => {
            if (cam) return setCam(null);
            try {
              setCam(await navigator.mediaDevices.getUserMedia({ video: videoConstraints() }));
            } catch {
              /* no camera */
            }
          }}
        >
          {cam ? tl("Beenden") : tl("Vorschau")}
        </Button>
      </div>
      {cam && <video ref={video} autoPlay muted playsInline className={s.preview} />}
    </>
  );
}

const useStyles = makeStyles({
  page: { ...PANE, flex: 1, minWidth: 0, display: "grid", gridTemplateColumns: "250px minmax(0, 1fr)", minHeight: 0 },
  nav: { borderRight: `1px solid ${tokens.colorNeutralStroke2}`, padding: "14px 10px", display: "flex", flexDirection: "column", gap: "2px", overflowY: "auto" },
  navTitle: { margin: "0 8px 12px" },
  navBtn: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: "10px",
    border: "none",
    background: "transparent",
    color: tokens.colorNeutralForeground1,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase300,
    textAlign: "left",
    padding: "8px 10px",
    borderRadius: tokens.borderRadiusMedium,
    cursor: "pointer",
    "& svg": { flexShrink: 0, color: tokens.colorNeutralForeground3 },
    ":hover": { backgroundColor: tokens.colorSubtleBackgroundHover },
  },
  // The pane behind the open page glides there (shell/motion.ts).
  navOn: {
    color: tokens.colorBrandForeground1,
    fontWeight: tokens.fontWeightSemibold,
    "& svg": { color: tokens.colorBrandForeground1 },
    ":hover": { backgroundColor: "transparent" },
    "::after": { content: '""', position: "absolute", inset: 0, zIndex: -1, borderRadius: "inherit", backgroundColor: tokens.colorBrandBackground2 },
  },
  pane: { overflowY: "auto", padding: "18px 28px 40px", maxWidth: "760px" },
  h3: { marginTop: "20px", marginBottom: "6px" },
  row: { display: "flex", alignItems: "center", gap: "14px", padding: "10px 0", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  rowText: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px" },
  muted: { color: tokens.colorNeutralForeground3 },
  keyRow: { display: "flex", justifyContent: "space-between", gap: "12px", padding: "6px 2px", borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  kbd: { fontFamily: "inherit", fontSize: tokens.fontSizeBase200, padding: "2px 6px", border: `1px solid ${tokens.colorNeutralStroke1}`, borderBottomWidth: "2px", borderRadius: "4px", backgroundColor: tokens.colorNeutralBackground2 },
  blockAdd: { display: "flex", gap: "8px", alignItems: "flex-start", margin: "8px 0" },
  preview: { width: "320px", borderRadius: tokens.borderRadiusLarge, marginTop: "8px", transform: "scaleX(-1)" },
});

// The call window of Ondura Meet: video tiles, the controls, the chat
// beside the call, the lobby of a meeting; shrinks to a small window while
// people keep working.

import { forwardRef, useCallback, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import {
  Avatar,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  Menu,
  MenuDivider,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Input,
  MessageBar,
  MessageBarBody,
  Option,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Spinner,
  Text,
  Tooltip,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import {
  CallEnd24Filled,
  Chat24Regular,
  ClosedCaption24Regular,
  GroupList24Regular,
  HandRight24Regular,
  Mic24Regular,
  MicOff24Regular,
  PersonChat24Regular,
  Record24Regular,
  Settings24Regular,
  ShareScreenStart24Regular,
  ShareScreenStop24Regular,
  Video24Regular,
  VideoBackgroundEffect24Regular,
  VideoOff24Regular,
  Whiteboard24Regular,
  ArrowMaximize20Regular,
  ArrowMinimize20Regular,
  CallEnd20Filled,
  HandRight16Filled,
  Link20Regular,
  Mic20Regular,
  MicOff16Filled,
  MicOff20Regular,
  PinOff16Regular,
  Poll20Regular,
  ArrowDownload16Regular,
  ArrowDownload20Regular,
  ArrowForward20Regular,
  Emoji24Regular,
  FullScreenMaximize20Regular,
  FullScreenMinimize20Regular,
  Grid20Regular,
  Info20Regular,
  MoreHorizontal16Regular,
  MoreHorizontal24Regular,
  Note20Regular,
  Pause20Regular,
  People24Regular,
  Person20Regular,
  Play20Regular,
  Settings20Regular,
  ShareScreenStart20Regular,
  VideoBackgroundEffect20Regular,
  LayoutColumnTwo20Regular,
  Dismiss16Regular,
} from "@fluentui/react-icons";
import { CALL_REACTIONS, CallSession, type CallPoll } from "./call";
import { EffectsDialog, InfoDialog, OptionsDialog, PeoplePanel, PersonMenu, saveAttendance } from "./meeting";
import { callSound } from "./sounds";
import { PollCard, PollDialog, type PollView } from "./polls";
import { RoomsDialog } from "./rooms";
import { QaPanel } from "./webinar";
import type { MeetApi } from "./api";
import { boardUrl, callBoard } from "./board";
import { api } from "../../lib/api";
import { saveFile } from "../../lib/files";
import { CallRecorder } from "./record";
import { PersonAvatar } from "../mail/personPhoto";
import { NOISE_MODES, type NoiseMode } from "./denoise";
import { canChooseSpeaker, devices, listDevices } from "./devices";
import { LANG, tl } from "../../lib/i18n";
import { errorMessage, isTauri } from "../../lib/api";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { IS_MAC } from "../../lib/platform";
import { WindowControls } from "../../shell/SuiteHeader";
import { resize } from "../../shell/motion";
import { RecipientInput } from "../mail/RecipientInput";
import { addressesIn, suggestOnduraPeople } from "../../lib/onduraPeople";

const useStyles = makeStyles({
  full: { position: "fixed", inset: 0, zIndex: 1000, display: "flex", flexDirection: "column", backgroundColor: "#16161d", color: "#fff" },
  // The window has no title bar of its own (see SuiteHeader): this one is
  // dragged by its empty parts and carries the window buttons.
  top: { display: "flex", alignItems: "center", gap: "6px", height: "48px", flexShrink: 0, padding: "0 0 0 16px", userSelect: "none" },
  title: { flex: 1, fontWeight: tokens.fontWeightSemibold, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  body: { flex: 1, display: "flex", minHeight: 0, position: "relative" },
  grid: { flex: 1, display: "grid", gap: "10px", padding: "10px", alignContent: "center", justifyContent: "center", minWidth: 0, minHeight: 0, overflow: "hidden" },
  tile: { position: "relative", "&:hover button": { opacity: 1 }, borderRadius: "12px", overflow: "hidden", backgroundColor: "#24242e", aspectRatio: "16 / 9", display: "flex", alignItems: "center", justifyContent: "center", outline: "3px solid transparent", transition: "outline-color 0.15s" },
  speaking: { outlineColor: "#4ade80" },
  stage: { flex: 1, display: "flex", flexDirection: "column", gap: "10px", padding: "10px", minWidth: 0, minHeight: 0 },
  strip: { display: "flex", gap: "10px", height: "120px", flexShrink: 0, overflowX: "auto", "& > *": { height: "100%", flexShrink: 0 } },
  bigTile: { flex: 1, minHeight: 0, aspectRatio: "auto" },
  contain: { objectFit: "contain" },
  pin: { position: "absolute", top: "6px", left: "6px", color: "#fff", backgroundColor: "rgba(0,0,0,0.45)", opacity: 0, ":focus-visible": { opacity: 1 }, ":hover": { backgroundColor: "rgba(0,0,0,0.7)", color: "#fff" } },
  video: { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", backgroundColor: "#000" },
  mirror: { transform: "scaleX(-1)" },
  label: { position: "absolute", left: "10px", bottom: "8px", display: "flex", alignItems: "center", gap: "6px", padding: "2px 8px", borderRadius: "6px", backgroundColor: "rgba(0,0,0,0.55)", fontSize: tokens.fontSizeBase200 },
  hand: { position: "absolute", top: "8px", right: "10px", fontSize: "22px" },
  side: { width: "300px", display: "flex", flexDirection: "column", borderLeft: "1px solid #33333f", backgroundColor: "#1d1d26" },
  sideHead: { padding: "10px 12px", fontWeight: tokens.fontWeightSemibold },
  talk: { flex: 1, overflowY: "auto", padding: "0 12px", display: "flex", flexDirection: "column", gap: "8px" },
  talkLine: { fontSize: tokens.fontSizeBase200, lineHeight: "1.4", wordBreak: "break-word" },
  talkForm: { padding: "10px 12px", display: "flex", gap: "6px" },
  pollBox: { padding: "8px 10px", borderRadius: "10px", backgroundColor: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1 },
  captions: { position: "absolute", left: "50%", bottom: "16px", transform: "translateX(-50%)", maxWidth: "80%", display: "flex", flexDirection: "column", gap: "4px", pointerEvents: "none", zIndex: 2 },
  caption: { padding: "6px 12px", borderRadius: "8px", backgroundColor: "rgba(0,0,0,0.72)", fontSize: tokens.fontSizeBase400, lineHeight: "1.35" },
  banner: { display: "flex", alignItems: "center", gap: "10px", padding: "6px 16px", backgroundColor: "#2b3a67" },
  sideTools: { display: "flex", gap: "4px", alignItems: "center" },
  lobbyRow: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 12px" },
  bar: { display: "flex", justifyContent: "center", padding: "8px 12px 14px" },
  // The controls like in Teams: icon over a short label, in groups.
  tools: { display: "flex", alignItems: "center", gap: "2px", padding: "6px", borderRadius: "14px", backgroundColor: "#22222c", border: "1px solid #30303c", boxShadow: "0 10px 30px -12px rgba(0,0,0,0.6)", maxWidth: "100%", overflowX: "auto" },
  tool: {
    width: "72px",
    height: "54px",
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "3px",
    border: "none",
    borderRadius: "10px",
    backgroundColor: "transparent",
    color: "#e6e6ee",
    fontFamily: "inherit",
    fontSize: "11px",
    lineHeight: "13px",
    cursor: "pointer",
    ":hover": { backgroundColor: "rgba(255,255,255,0.08)", color: "#fff" },
    ":active": { backgroundColor: "rgba(255,255,255,0.12)" },
    ":focus-visible": { outline: "2px solid #8b8cf0", outlineOffset: "-2px" },
    "@media (max-width: 1100px)": { width: "48px", "& > span": { display: "none" } },
  },
  toolOn: { backgroundColor: "rgba(255,255,255,0.16)", color: "#fff", ":hover": { backgroundColor: "rgba(255,255,255,0.2)" } },
  toolLabel: { maxWidth: "68px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  sep: { width: "1px", height: "34px", backgroundColor: "#3a3a48", margin: "0 6px", flexShrink: 0 },
  leave: {
    height: "40px",
    padding: "0 16px",
    marginLeft: "6px",
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: "8px",
    border: "none",
    borderRadius: "8px",
    backgroundColor: "#c4314b",
    color: "#fff",
    fontFamily: "inherit",
    fontSize: tokens.fontSizeBase300,
    fontWeight: tokens.fontWeightSemibold,
    cursor: "pointer",
    ":hover": { backgroundColor: "#a5283f" },
    ":active": { backgroundColor: "#8f2236" },
  },
  // Buttons in the title bar: flat like the window buttons beside them (Teams).
  hdBtn: {
    height: "32px",
    minWidth: "32px",
    padding: "0 8px",
    borderRadius: "6px",
    border: "none",
    backgroundColor: "transparent",
    color: "#e6e6ee",
    fontWeight: tokens.fontWeightRegular,
    ":hover": { backgroundColor: "rgba(255,255,255,0.08)", color: "#fff" },
    ":hover:active": { backgroundColor: "rgba(255,255,255,0.14)", color: "#fff" },
  },
  hdSep: { width: "1px", height: "20px", backgroundColor: "#3a3a48", margin: "0 2px", flexShrink: 0 },
  btn: { minWidth: "48px", height: "44px", borderRadius: "22px", color: "#fff", backgroundColor: "#2f2f3a", border: "none", ":hover": { backgroundColor: "#3d3d4a", color: "#fff" } },
  on: { backgroundColor: "#ffffff", color: "#16161d", ":hover": { backgroundColor: "#e6e6e6", color: "#16161d" } },
  end: { backgroundColor: "#c4314b", ":hover": { backgroundColor: "#a5283f", color: "#fff" } },
  mini: { position: "fixed", right: "20px", bottom: "20px", zIndex: 1000, width: "300px", borderRadius: "12px", overflow: "hidden", backgroundColor: "#16161d", color: "#fff", boxShadow: tokens.shadow28 },
  miniVideo: { height: "150px", position: "relative", display: "flex", alignItems: "center", justifyContent: "center" },
  miniBar: { display: "flex", alignItems: "center", gap: "6px", padding: "8px 10px" },
  tileMore: { position: "absolute", top: "6px", right: "6px", color: "#fff", backgroundColor: "rgba(0,0,0,0.45)", opacity: 0, ":focus-visible": { opacity: 1 }, ":hover": { backgroundColor: "rgba(0,0,0,0.7)", color: "#fff" } },
  flag: { position: "absolute", top: "8px", left: "10px", display: "flex", alignItems: "center", gap: "4px", padding: "2px 8px", borderRadius: "6px", backgroundColor: "rgba(0,0,0,0.55)", fontSize: tokens.fontSizeBase200 },
  held: { position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", backgroundColor: "rgba(10,10,16,0.72)", fontWeight: tokens.fontWeightSemibold, zIndex: 1 },
  float: { position: "absolute", bottom: "30px", fontSize: "34px", pointerEvents: "none", zIndex: 2, animationName: { "0%": { transform: "translateY(0) scale(0.6)", opacity: 0 }, "15%": { transform: "translateY(-20px) scale(1.1)", opacity: 1 }, "100%": { transform: "translateY(-180px) scale(1)", opacity: 0 } }, animationDuration: "2.6s", animationTimingFunction: "ease-out", animationFillMode: "forwards" },
  reacts: { display: "flex", gap: "2px", alignItems: "center", "& button": { fontSize: "24px", width: "44px", height: "44px", border: "none", borderRadius: "10px", backgroundColor: "transparent", cursor: "pointer", ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover, transform: "scale(1.15)" } } },
  reactSep: { width: "1px", height: "28px", backgroundColor: tokens.colorNeutralStroke2, margin: "0 4px" },
  off: { opacity: 0.45 },
});

function Video({ stream, muted, mirror, className }: { stream: MediaStream; muted?: boolean; mirror?: boolean; className: string }) {
  const s = useStyles();
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  return <video ref={ref} className={mergeClasses(className, mirror && s.mirror)} autoPlay playsInline muted={muted} />;
}

/** Plays a stream's audio (video tiles without video still need it). */
function Audio({ stream, sink, muted }: { stream: MediaStream; sink: string; muted?: boolean }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  useEffect(() => {
    const el = ref.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (canChooseSpeaker && el?.setSinkId) void el.setSinkId(sink).catch(() => {});
  }, [sink]);
  return <audio ref={ref} autoPlay muted={muted} />;
}

/** A control of the call bar: icon over a short label (like Teams). */
const ToolButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { icon: ReactNode; label: string; on?: boolean }>(function ToolButton({ icon, label, on, className, ...rest }, ref) {
  const s = useStyles();
  return (
    <button ref={ref} type="button" aria-pressed={on} data-sign {...rest} className={mergeClasses("nx-press", s.tool, on && s.toolOn, className)}>
      {icon}
      <span className={s.toolLabel}>{label}</span>
    </button>
  );
});

/** Someone in the call rings for more people (Teams' "Add people"). */
function AddPeopleDialog({ open, onClose, onAdd, peopleKey, title, hint, action }: { open: boolean; onClose: () => void; onAdd: (emails: string[]) => Promise<void>; peopleKey: string; title?: string; hint?: string; action?: string }) {
  const suggest = useCallback((q: string) => suggestOnduraPeople(peopleKey, q), [peopleKey]);
  const [who, setWho] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) (setWho(""), setError(null));
  }, [open]);
  const emails = addressesIn(who);
  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && !busy && onClose()}>
      <DialogSurface style={{ maxWidth: 460 }}>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              await onAdd(emails);
              onClose();
            } catch (x) {
              setError(errorMessage(x));
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogBody>
            <DialogTitle>{title ?? tl("Personen hinzufügen")}</DialogTitle>
            <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <Field hint={hint ?? tl("Namen oder Adressen von Personen Ihres Ondura Servers. Bei ihnen klingelt es.")}>
                <RecipientInput value={who} onChange={setWho} suggest={suggest} minChars={1} appearance="outline" autoFocus placeholder={tl("Name oder Adresse")} />
              </Field>
              {error && (
                <MessageBar intent="error">
                  <MessageBarBody>{error}</MessageBarBody>
                </MessageBar>
              )}
            </DialogContent>
            <DialogActions>
              <Button onClick={onClose} disabled={busy}>
                {tl("Abbrechen")}
              </Button>
              <Button appearance="primary" type="submit" disabled={busy || emails.length === 0}>
                {busy ? <Spinner size="tiny" /> : (action ?? tl("Anrufen"))}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

/** Microphone, camera and speaker of the call (the bar's popover and the dialog of "More"). */
function DeviceFields({ call, onError }: { call: CallSession; onError: (e: unknown) => void }) {
  const [lists, setLists] = useState<Record<"audioinput" | "videoinput" | "audiooutput", MediaDeviceInfo[]> | null>(null);
  useEffect(() => {
    void Promise.all([listDevices("audioinput"), listDevices("videoinput"), listDevices("audiooutput")]).then(([a, v, o]) => setLists({ audioinput: a, videoinput: v, audiooutput: o }));
  }, []);
  const current = (kind: MediaDeviceKind) => {
    const track = kind === "audioinput" ? call.local.getAudioTracks()[0] : kind === "videoinput" ? call.cam : null;
    return (kind === "audiooutput" ? call.speaker : track?.getSettings().deviceId) || devices()[kind === "audioinput" ? "mic" : kind === "videoinput" ? "cam" : "speaker"];
  };
  const pick = (kind: MediaDeviceKind, label: string, choose: (id: string) => unknown) => {
    const list = lists?.[kind as keyof typeof lists] ?? [];
    const id = current(kind);
    const name = (d: MediaDeviceInfo, i: number) => d.label || tl("Gerät {0}", i + 1);
    const selected = list.find((d) => d.deviceId === id);
    return (
      <Field label={label}>
        <Dropdown
          value={selected ? name(selected, list.indexOf(selected)) : tl("Systemstandard")}
          selectedOptions={[selected?.deviceId ?? ""]}
          onOptionSelect={(_, d) => {
            try {
              const r = choose(d.optionValue ?? "");
              if (r instanceof Promise) r.catch(onError);
            } catch (e) {
              onError(e);
            }
          }}
        >
          <Option value="">{tl("Systemstandard")}</Option>
          {list.map((d, i) => (
            <Option key={d.deviceId} value={d.deviceId}>
              {name(d, i)}
            </Option>
          ))}
        </Dropdown>
      </Field>
    );
  };
  return (
    <>
      {pick("audioinput", tl("Mikrofon"), (id) => call.setMic(id))}
      <NoiseSetting call={call} onError={onError} />
      {canChooseSpeaker && pick("audiooutput", tl("Lautsprecher"), (id) => call.setSpeaker(id))}
      {pick("videoinput", tl("Kamera"), (id) => call.setCamera(id))}
    </>
  );
}

function DeviceSettings({ call, onError }: { call: CallSession; onError: (e: unknown) => void }) {
  return (
    <Popover positioning="above">
      <PopoverTrigger disableButtonEnhancement>
        <Tooltip content={tl("Geräteeinstellungen")} relationship="label">
          <ToolButton icon={<Settings24Regular />} label={tl("Geräte")} />
        </Tooltip>
      </PopoverTrigger>
      <PopoverSurface style={{ width: 320, display: "flex", flexDirection: "column", gap: 10 }}>
        <DeviceFields call={call} onError={onError} />
      </PopoverSurface>
    </Popover>
  );
}

/** Noise suppression of one's own microphone (Teams' Auto / Off / Low / High). */
function NoiseSetting({ call, onError }: { call: CallSession; onError: (e: unknown) => void }) {
  const [mode, setMode] = useState<NoiseMode>(() => devices().noise);
  const names: Record<NoiseMode, string> = { auto: tl("Automatisch"), off: tl("Aus"), low: tl("Niedrig"), high: tl("Hoch") };
  const hints: Record<NoiseMode, string> = {
    auto: tl("Filtert Hintergrundgeräusche heraus und lässt etwas Raumklang."),
    off: tl("Das Mikrofon wird unverändert gesendet, gut für Musik."),
    low: tl("Unterdrückt gleichmäßige Geräusche wie Lüfter oder Klimaanlage."),
    high: tl("Unterdrückt alles außer Ihrer Stimme, auch Tippen und Stimmen im Hintergrund."),
  };
  return (
    <Field label={tl("Rauschunterdrückung")} hint={hints[mode]}>
      <Dropdown
        value={names[mode]}
        selectedOptions={[mode]}
        onOptionSelect={(_, d) => {
          const m = d.optionValue as NoiseMode;
          setMode(m);
          call.setNoise(m).catch(onError);
        }}
      >
        {NOISE_MODES.map((m) => (
          <Option key={m} value={m}>
            {names[m]}
          </Option>
        ))}
      </Dropdown>
    </Field>
  );
}

const hasVideo = (stream: MediaStream) => stream.getVideoTracks().some((t) => t.readyState === "live" && !t.muted);

function duration(ms: number) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m % 60)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

export function CallView({ call, myName, meetingUrl, onLeave, onAdmit, onError, recordKey, onNotice, meet, onOpenChat, onProfile, direct }: { call: CallSession; myName: string; meetingUrl: string | null; onLeave: () => void; onAdmit: (guest: number, admit: boolean) => void; onError: (e: unknown) => void; /** The Ondura account the recording is saved with. */ recordKey?: string; onNotice?: (text: string) => void; /** The server's call API (breakout rooms). */ meet?: MeetApi; /** Opens a conversation of the main window (a meeting's notes). */ onOpenChat?: (chat: number, tab?: "notes") => void; onProfile?: (email: string) => void; /** A call of a direct (one-to-one) conversation: hold and transfer. */ direct?: boolean }) {
  const s = useStyles();
  const recorder = useRef<CallRecorder | null>(null);
  useEffect(() => () => recorder.current?.stop(), []);
  const toggleRecording = async () => {
    if (recorder.current) {
      recorder.current.stop();
      recorder.current = null;
      return;
    }
    if (!recordKey) return;
    if (!CallRecorder.supported()) return onError(tl("Dieses Programm kann Anrufe hier nicht aufzeichnen."));
    const r = new CallRecorder(recordKey, call, myName, onError, (folder) => onNotice?.(tl("Die Aufzeichnung liegt in Ihren Dateien unter „{0}“.", folder)));
    recorder.current = r;
    try {
      await r.start();
      onNotice?.(tl("Aufzeichnung läuft. Alle im Anruf sehen, dass aufgezeichnet wird."));
    } catch (e) {
      recorder.current = null;
      onError(e);
    }
  };
  const [mini, showMini] = useState(false);
  // The window goes into its corner and comes back from there (shell/motion.ts).
  const root = useRef<HTMLDivElement>(null);
  const before = useRef<DOMRect | null>(null);
  const setMini = (v: boolean) => {
    before.current = root.current?.getBoundingClientRect() ?? null;
    showMini(v);
  };
  useLayoutEffect(() => {
    if (root.current && before.current) resize(root.current, before.current);
    before.current = null;
  }, [mini]);
  const [adding, setAdding] = useState(false);
  // The grid's size, so the 16:9 tiles fit without scrolling.
  const [area, setArea] = useState({ w: 0, h: 0 });
  const observer = useRef<ResizeObserver | null>(null);
  const grid = useRef<HTMLDivElement | null>(null);
  const gridRef = (el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    grid.current = el;
    if (!el) return;
    observer.current = new ResizeObserver(([e]) => setArea({ w: e.contentRect.width, h: e.contentRect.height }));
    observer.current.observe(el);
  };
  /** Pinned person (`-1`: nobody, not even a shared screen). */
  const [pinned, setPinnedState] = useState<number | null>(null);
  const setPinned = (id: number | null) => setPinnedState(id ?? -1);
  const [talkOpen, setTalkOpen] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const [roomsOpen, setRoomsOpen] = useState(false);
  const [qaOpen, setQaOpen] = useState(false);
  const [peopleOpen, setPeopleOpen] = useState(false);
  const [dialog, setDialog] = useState<null | "info" | "options" | "effects" | "devices" | "transfer">(null);
  // Teams' views: gallery, speaker (who spoke last large), content (a shared screen large).
  const [layout, setLayoutState] = useState<"gallery" | "speaker" | "content">(() => {
    const v = localStorage.getItem("ondura.meet.callLayout");
    return v === "speaker" || v === "content" ? v : "gallery";
  });
  const setLayout = (v: typeof layout) => {
    setLayoutState(v);
    localStorage.setItem("ondura.meet.callLayout", v);
  };
  const lastSpeaker = useRef<number | null>(null);
  const [fullScreen, setFullScreen] = useState(!!document.fullscreenElement);
  useEffect(() => {
    const f = () => setFullScreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, []);
  const toggleFullScreen = () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
  const watching = call.attendee;
  const [text, setText] = useState("");
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const talkEnd = useRef<HTMLDivElement>(null);
  // Newer engines return a promise from scrollIntoView; an effect must return nothing.
  useLayoutEffect(() => {
    talkEnd.current?.scrollIntoView({ block: "end" });
  }, [call.talk.length, talkOpen]);
  const me = call.myState;
  const peers = call.peerList;
  // A pinned person, else the one in the spotlight, else by the view: who spoke
  // last (speaker) or someone sharing their screen fills the stage.
  for (const p of peers) if (p.speaking) lastSpeaker.current = p.id;
  const inCall = (id: number | null) => (id !== null && peers.some((p) => p.id === id) ? id : null);
  const spot = inCall(call.spot);
  const auto = layout === "speaker" ? (inCall(lastSpeaker.current) ?? (peers.length > 1 ? peers[0].id : null)) : (peers.find((p) => p.state?.screen)?.id ?? null);
  const focus = inCall(pinned) ?? (pinned === -1 ? spot : (spot ?? auto));
  const myRole = call.role(call.me);
  const chatOff = call.opts.chat === false && myRole !== "organizer";
  const floats = (who: number) => call.floats.filter((f) => f.who === who).map((f, i) => <span key={f.key} className={s.float} style={{ left: `${25 + ((f.key * 7 + i * 13) % 50)}%` }}>{f.emoji}</span>);
  const lobby = Object.entries(call.lobby);
  const side = talkOpen || qaOpen || peopleOpen || lobby.length > 0;
  // The pane at the side takes room from the pictures: they are fitted before the next one is drawn, not after it.
  useLayoutEffect(() => {
    const el = grid.current;
    if (el) setArea({ w: el.clientWidth - 20, h: el.clientHeight - 20 });
  }, [side]);
  const status = !call.answered && !peers.length ? tl("Es klingelt …") : duration(Date.now() - call.started);
  // One's own call (not a meeting) rings at the other side: the ringback,
  // for at most 45 seconds like the ringing there.
  const ringingOut = !call.answered && !peers.length && !call.room && !watching && Date.now() - call.started < 45_000;
  useEffect(() => (ringingOut ? callSound("ringback", 1) : undefined), [ringingOut]);
  const run = (f: () => unknown) => () => {
    try {
      const r = f();
      if (r instanceof Promise) r.catch(onError);
    } catch (e) {
      onError(e);
    }
  };  // Teams' keys: Ctrl+Shift+M microphone, O camera, K hand, E share, H hang up.
  const keys = useRef<Record<string, () => void>>({});
  keys.current = {
    m: run(() => call.toggleMic()),
    o: run(() => call.toggleCam()),
    k: run(() => call.toggleHand()),
    e: run(() => "getDisplayMedia" in (navigator.mediaDevices ?? {}) && call.toggleScreen()),
    h: onLeave,
  };
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey) return;
      const k = keys.current[e.key.toLowerCase()];
      if (!k || call.attendee) return;
      e.preventDefault();
      k();
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [call]);

  // While sharing the screen: the bar at the top of the screen (share_bar.rs),
  // whose buttons come back here.
  const shareSince = useRef(0);
  if (me.screen && !shareSince.current) shareSince.current = Date.now();
  if (!me.screen) shareSince.current = 0;
  useEffect(() => {
    if (!isTauri) return;
    const share = me.screen ? { title: call.title, mic: me.mic, since: shareSince.current } : null;
    void invoke("meet_share_bar", { share }).catch(console.warn);
  }, [me.screen, me.mic, call.title]);
  useEffect(() => () => void (isTauri && invoke("meet_share_bar", { share: null }).catch(() => {})), []);
  const actions = useRef({ stop: () => {}, mic: () => {}, show: () => {}, leave: () => {} });
  actions.current = {
    stop: run(() => call.screen && call.toggleScreen()),
    mic: run(() => call.toggleMic()),
    show: () => setMini(false),
    leave: onLeave,
  };
  useEffect(() => {
    if (!isTauri) return;
    const off = listen<string>("meet-share-action", (e) => actions.current[e.payload as keyof typeof actions.current]?.());
    return () => void off.then((f) => f());
  }, []);
  const saveTranscript = async () => {
    const d = new Date();
    const name = `${tl("Mitschrift")} ${call.title.replace(/[\\/:*?"<>|]/g, " ").trim()} ${d.toISOString().slice(0, 10)}`;
    await saveFile(null, name, { name: tl("Textdatei"), extensions: ["txt"] }, call.transcriptText(), "text/plain");
  };
  const openBoard = async () => {
    if (!recordKey) return;
    const board = await callBoard(recordKey, call);
    await api.openExternal(await boardUrl(recordKey, board));
  };
  // Every remote stream plays, also in the small window.
  const audio = peers.map((p) => <Audio key={`a${p.id}`} stream={p.stream} sink={call.speaker} muted={call.hold} />);

  if (mini) {
    const first = peers.find((p) => hasVideo(p.stream));
    return (
      <div ref={root} className={s.mini} data-surface="note" role="dialog" aria-label={call.title}>
        {audio}
        <div className={s.miniVideo}>{first ? <Video stream={first.stream} className={s.video} muted /> : <PersonAvatar email={peers[0] && call.emails[peers[0].id]} name={peers[0]?.name || call.title} size={56} />}</div>
        <div className={s.miniBar}>
          <span style={{ flex: 1, minWidth: 0 }}>
            <Text block truncate wrap={false} weight="semibold" style={{ color: "#fff" }}>
              {call.title}
            </Text>
            <Text size={200} style={{ color: "#bbb" }}>
              {status}
            </Text>
          </span>
          <Tooltip content={me.mic ? tl("Stummschalten") : tl("Stummschaltung aufheben")} relationship="label">
            <Button className={mergeClasses(s.btn, !me.mic && s.on)} icon={me.mic ? <Mic20Regular /> : <MicOff20Regular />} onClick={run(() => call.toggleMic())} />
          </Tooltip>
          <Tooltip content={tl("Vergrößern")} relationship="label">
            <Button className={s.btn} icon={<ArrowMaximize20Regular />} onClick={() => setMini(false)} />
          </Tooltip>
          <Tooltip content={tl("Auflegen")} relationship="label">
            <Button className={mergeClasses(s.btn, s.end)} icon={<CallEnd20Filled />} onClick={onLeave} />
          </Tooltip>
        </div>
      </div>
    );
  }

  const count = Math.max(1, peers.length + (watching ? 0 : 1));
  const cols = count <= 1 ? 1 : count <= 4 ? 2 : 3;
  const rows = Math.ceil(count / cols);
  const tileW = area.w ? Math.max(120, Math.min((area.w - (cols - 1) * 10) / cols, ((area.h - (rows - 1) * 10) / rows) * (16 / 9))) : 0;
  return (
    <div ref={root} className={s.full} data-surface="full" role="dialog" aria-label={call.title}>
      {audio}
      <div className={s.top} data-tauri-drag-region style={IS_MAC && isTauri ? { paddingLeft: 80 } : undefined}>
        <span className={s.title} data-tauri-drag-region>
          {call.title}
        </span>
        <Text style={{ color: "#bbb" }} data-tauri-drag-region>
          {status}
        </Text>
        {call.anyoneRecording && <Text style={{ color: "#ff6b6b", fontWeight: 600 }}>● {tl("Aufzeichnung")}</Text>}
        {call.webinar && !watching && <Text style={{ color: "#bbb" }}>{call.audience === 1 ? tl("1 Zuschauer") : tl("{0} Zuschauer", call.audience)}</Text>}
        {watching && <Text style={{ color: "#bbb" }}>{tl("Sie sehen und hören zu")}</Text>}
        {meetingUrl && (
          <Tooltip content={tl("Besprechungslink kopieren")} relationship="label">
            <Button className={s.hdBtn} icon={<Link20Regular />} onClick={run(() => navigator.clipboard.writeText(meetingUrl))} />
          </Tooltip>
        )}
        <Menu positioning="below-end">
          <MenuTrigger disableButtonEnhancement>
            <Tooltip content={tl("Ansicht")} relationship="label">
              <Button className={s.hdBtn} icon={<LayoutColumnTwo20Regular />}>
                {tl("Ansicht")}
              </Button>
            </Tooltip>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem icon={<Grid20Regular />} onClick={() => setLayout("gallery")}>{tl("Katalog") + (layout === "gallery" ? " ✓" : "")}</MenuItem>
              <MenuItem icon={<Person20Regular />} onClick={() => setLayout("speaker")}>{tl("Sprecher") + (layout === "speaker" ? " ✓" : "")}</MenuItem>
              <MenuItem icon={<ShareScreenStart20Regular />} onClick={() => setLayout("content")}>{tl("Fokus auf Inhalte") + (layout === "content" ? " ✓" : "")}</MenuItem>
              {focus !== null && pinned !== null && pinned !== -1 && (
                <MenuItem icon={<PinOff16Regular />} onClick={() => setPinnedState(null)}>
                  {tl("Lösen")}
                </MenuItem>
              )}
              <MenuDivider />
              <MenuItem icon={fullScreen ? <FullScreenMinimize20Regular /> : <FullScreenMaximize20Regular />} onClick={toggleFullScreen}>
                {fullScreen ? tl("Vollbild beenden") : tl("Vollbild")}
              </MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
        <Tooltip content={tl("Verkleinern")} relationship="label">
          <Button className={s.hdBtn} icon={<ArrowMinimize20Regular />} onClick={() => setMini(true)} />
        </Tooltip>
        {isTauri && !IS_MAC ? (
          <>
            <span className={s.hdSep} />
            <WindowControls onDark />
          </>
        ) : (
          <span style={{ width: 8 }} />
        )}
      </div>
      {(call.breakout || call.roomsLive) && (
        <div className={s.banner} data-surface="bar">
          <span style={{ flex: 1 }}>
            {call.breakout ? tl("Breakout-Raum „{0}“", call.breakout.name) : tl("Breakout-Räume sind offen")}
            {call.breakout?.until ? ` · ${tl("noch {0}", left(call.breakout.until))}` : ""}
          </span>
          {call.breakout && meet ? (
            <Button size="small" onClick={run(() => meet.moveTo(call.id, call.breakout!.main))}>
              {tl("Zurück zum Hauptanruf")}
            </Button>
          ) : (
            meet && (
              <Button size="small" onClick={() => setRoomsOpen(true)}>
                {tl("Anzeigen")}
              </Button>
            )
          )}
        </div>
      )}
      <div className={s.body} data-list="call" data-moves="grid quiet sizes">
        {(() => {
          const mine = (
            <div key="me" data-row="me" className={mergeClasses(s.tile, call.meSpeaking && s.speaking)}>
              {me.cam || me.screen ? <Video stream={me.screen ? call.local : (call.selfView ?? call.local)} muted mirror={!me.screen} className={s.video} /> : <PersonAvatar email={call.emails[call.me]} name={myName} size={96} />}
              {call.hold && <span className={s.held} data-surface="veil">{tl("Sie haben den Anruf gehalten")}</span>}
              {(myRole === "organizer" && peers.length > 0) || call.spot === call.me ? <span className={s.flag}>{[call.spot === call.me && tl("Hervorgehoben"), myRole === "organizer" && peers.length > 0 && tl("Organisator")].filter(Boolean).join(" · ")}</span> : null}
              {floats(call.me)}
              {me.hand && <span className={s.hand} data-pop="1">✋</span>}
              <span className={s.label}>
                {!me.mic && <MicOff16Filled />}
                {tl("Sie")}
              </span>
            </div>
          );
          const tile = (p: (typeof peers)[number], big: boolean) => (
            <div key={p.id} data-row={p.id} className={mergeClasses(s.tile, p.speaking && s.speaking, big && s.bigTile)} onDoubleClick={() => setPinned(focus === p.id ? null : p.id)}>
              {hasVideo(p.stream) && (p.state?.cam !== false || p.state?.screen) ? <Video stream={p.stream} muted className={mergeClasses(s.video, p.state?.screen && s.contain)} /> : <PersonAvatar email={call.emails[p.id]} name={p.name} size={96} />}
              {p.state?.hold && <span className={s.held} data-surface="veil">{tl("Gehalten")}</span>}
              {(() => {
                const flags = [call.spot === p.id ? tl("Hervorgehoben") : pinned === p.id ? tl("Angeheftet") : "", call.role(p.id) === "organizer" ? tl("Organisator") : ""].filter(Boolean);
                return flags.length ? <span className={s.flag}>{flags.join(" · ")}</span> : null;
              })()}
              {floats(p.id)}
              {p.state?.hand && (
                <span className={s.hand} data-pop="1">
                  <HandRight16Filled />
                </span>
              )}
              <PersonMenu call={call} uid={p.id} pinned={pinned === p.id} onPin={() => setPinned(pinned === p.id ? null : p.id)} meet={meet} onProfile={onProfile}>
                <Button className={s.tileMore} size="small" appearance="subtle" icon={<MoreHorizontal16Regular />} aria-label={tl("Weitere Optionen")} />
              </PersonMenu>
              <span className={s.label}>
                {p.state?.mic === false && <MicOff16Filled />}
                {p.name}
                {p.connection !== "connected" && p.connection !== "new" ? ` · ${p.connection === "failed" || p.connection === "disconnected" ? tl("Verbindung wird wiederhergestellt …") : tl("Verbindet …")}` : ""}
              </span>
            </div>
          );
          const big = peers.find((p) => p.id === focus);
          if (big)
            return (
              <div className={s.stage}>
                {tile(big, true)}
                <div className={s.strip}>
                  {!watching && mine}
                  {peers.filter((p) => p !== big).map((p) => tile(p, false))}
                </div>
              </div>
            );
          return (
            <div ref={gridRef} className={s.grid} style={{ gridTemplateColumns: tileW ? `repeat(${cols}, ${Math.floor(tileW)}px)` : `repeat(${cols}, minmax(0, 1fr))` }}>
              {!watching && mine}
              {peers.map((p) => tile(p, false))}
            </div>
          );
        })()}
        {side && (
          <aside className={s.side} data-surface="side" data-frame={peopleOpen ? "people" : qaOpen ? "qa" : talkOpen ? "talk" : "lobby"}>
            {peopleOpen && (
              <>
                <div className={s.sideHead} style={{ display: "flex", alignItems: "center" }}>
                  <span style={{ flex: 1 }}>{tl("Personen")}</span>
                  <Button size="small" appearance="transparent" style={{ color: "#fff", minWidth: 28 }} icon={<Dismiss16Regular />} aria-label={tl("Schließen")} onClick={() => setPeopleOpen(false)} />
                </div>
                <PeoplePanel call={call} myName={myName} meet={meet} pinned={pinned} onPin={(id) => setPinned(pinned === id ? null : id)} onAdd={meet && recordKey && !call.webinar && !watching ? () => setAdding(true) : undefined} onAdmit={onAdmit} onProfile={onProfile} />
              </>
            )}
            {qaOpen && call.room && meet && (
              <>
                <div className={s.sideHead}>{tl("Fragen und Antworten")}</div>
                <QaPanel api={meet} token={call.room} onError={onError} />
              </>
            )}
            {lobby.length > 0 && !peopleOpen && (
              <>
                <div className={s.sideHead}>{tl("Im Wartebereich")}</div>
                {lobby.map(([id, name]) => (
                  <div key={id} className={s.lobbyRow}>
                    <Avatar name={name} size={28} color="colorful" />
                    <Text style={{ flex: 1, color: "#fff" }} truncate wrap={false}>
                      {name}
                    </Text>
                    <Button size="small" appearance="primary" onClick={() => onAdmit(+id, true)}>
                      {tl("Zulassen")}
                    </Button>
                    <Button size="small" onClick={() => onAdmit(+id, false)}>
                      {tl("Ablehnen")}
                    </Button>
                  </div>
                ))}
              </>
            )}
            {talkOpen && !qaOpen && !peopleOpen && (
              <>
                <div className={s.sideHead} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span style={{ flex: 1 }}>{tl("Chat im Anruf")}</span>
                  <span className={s.sideTools}>
                    {call.transcript.length > 0 && (
                      <Tooltip content={tl("Mitschrift speichern")} relationship="label">
                        <Button size="small" className={s.btn} style={{ height: 30, minWidth: 30 }} icon={<ArrowDownload16Regular />} onClick={run(() => saveTranscript())} />
                      </Tooltip>
                    )}
                    <Tooltip content={tl("Umfrage")} relationship="label">
                      <Button size="small" className={s.btn} style={{ height: 30, minWidth: 30 }} icon={<Poll20Regular />} onClick={() => setPollOpen(true)} />
                    </Tooltip>
                  </span>
                </div>
                <div className={s.talk} data-list="talk" data-moves="talk quiet">
                  {call.talk.length === 0 && <Text style={{ color: "#999" }}>{tl("Nachrichten sehen nur die Personen im Anruf, solange er läuft.")}</Text>}
                  {call.talk.map((l, i) => {
                    const poll = l.poll ? call.polls.find((x) => x.id === l.poll) : undefined;
                    if (l.poll && !poll) return null;
                    return poll ? (
                      <div key={i} data-row={i} className={s.talkLine}>
                        <b>{l.from === call.me ? tl("Sie") : l.name}</b>
                        <div className={s.pollBox}>
                          <PollCard poll={pollView(poll, call.me)} names={(u) => (u === call.me ? myName : (call.names[u] ?? ""))} canEnd={poll.from === call.me} onVote={(c) => call.vote(poll.id, c)} onEnd={() => call.endPoll(poll.id)} />
                        </div>
                      </div>
                    ) : (
                      <div key={i} data-row={i} className={s.talkLine}>
                        <b>{l.from === call.me ? tl("Sie") : l.name}</b> {l.text}
                      </div>
                    );
                  })}
                  <div ref={talkEnd} />
                </div>
                <form
                  className={s.talkForm}
                  onSubmit={(e) => {
                    e.preventDefault();
                    call.say(text, myName);
                    setText("");
                  }}
                >
                  <Input value={text} onChange={(_, d) => setText(d.value)} placeholder={tl("Nachricht")} style={{ flex: 1 }} />
                </form>
              </>
            )}
          </aside>
        )}
        {(call.ccView || call.captioning) && (
          <div className={s.captions} aria-live="polite">
            {Object.entries(call.caps)
              .filter(([, c]) => Date.now() - c.at < 5000 && c.text)
              .slice(-3)
              .map(([uid, c]) => (
                <div key={uid} className={s.caption} data-surface="bar">
                  <b>{+uid === call.me ? tl("Sie") : c.name}:</b> {c.text}
                </div>
              ))}
          </div>
        )}
      </div>
      {roomsOpen && meet && <RoomsDialog api={meet} call={call} me={call.me} onClose={() => setRoomsOpen(false)} />}
      <PollDialog
        open={pollOpen}
        onClose={() => setPollOpen(false)}
        onCreate={(p) => {
          setPollOpen(false);
          setTalkOpen(true);
          call.askPoll(p.question, p.options, p.multi, p.anon, myName);
        }}
      />
      {dialog === "info" && <InfoDialog call={call} meetingUrl={meetingUrl} myName={myName} onClose={() => setDialog(null)} />}
      {dialog === "options" && <OptionsDialog call={call} onClose={() => setDialog(null)} />}
      {dialog === "effects" && <EffectsDialog call={call} onClose={() => setDialog(null)} onError={onError} />}
      {dialog === "devices" && (
        <Dialog open onOpenChange={(_, d) => !d.open && setDialog(null)}>
          <DialogSurface style={{ maxWidth: 420 }}>
            <DialogBody>
              <DialogTitle>{tl("Geräteeinstellungen")}</DialogTitle>
              <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <DeviceFields call={call} onError={onError} />
              </DialogContent>
              <DialogActions>
                <Button appearance="primary" onClick={() => setDialog(null)}>
                  {tl("Schließen")}
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
      {dialog === "transfer" && recordKey && meet && (
        <AddPeopleDialog
          open
          peopleKey={recordKey}
          title={tl("Weiterleiten")}
          hint={tl("Übergeben Sie diesen Anruf an jemand anderen. Sie verlassen den Anruf, sobald die Person eingeladen ist.")}
          action={tl("Weiterleiten")}
          onClose={() => setDialog(null)}
          onAdd={async (emails) => {
            await meet.inviteToCall(call.id, emails.slice(0, 1));
            call.say(tl("Anruf wird an {0} weitergeleitet …", emails[0]), myName);
            onNotice?.(tl("Anruf an {0} weitergeleitet", emails[0]));
            setTimeout(onLeave, 1200);
          }}
        />
      )}
      {adding && recordKey && meet && (
        <AddPeopleDialog
          open
          peopleKey={recordKey}
          onClose={() => setAdding(false)}
          onAdd={async (emails) => {
            const r = await meet.inviteToCall(call.id, emails);
            for (const p of r.call.ringing) (call.names[p.id] = p.name), p.email && (call.emails[p.id] = p.email);
            onNotice?.(tl("{0} wird angerufen …", r.call.ringing.map((p) => p.name || p.email).join(", ")));
          }}
        />
      )}
      <div className={s.bar}>
        <div className={s.tools} role="toolbar" aria-label={tl("Anruf")}>
          {!watching && (
            <Tooltip content={tl("Chat im Anruf")} relationship="label">
              <ToolButton icon={<Chat24Regular />} label={tl("Chat")} on={talkOpen && !qaOpen && !peopleOpen} className={chatOff ? s.off : undefined} onClick={() => (chatOff ? onError(tl("Der Organisator hat den Besprechungschat deaktiviert.")) : (setQaOpen(false), setPeopleOpen(false), setTalkOpen((o) => !o || qaOpen || peopleOpen)))} />
            </Tooltip>
          )}
          {!watching && (
            <Tooltip content={tl("Personen anzeigen")} relationship="label">
              <ToolButton icon={<People24Regular />} label={tl("Personen")} on={peopleOpen} onClick={() => (setQaOpen(false), setPeopleOpen((o) => !o))} />
            </Tooltip>
          )}
          {call.webinar?.qa && meet && call.room && (
            <Tooltip content={tl("Fragen und Antworten")} relationship="label">
              <ToolButton icon={<PersonChat24Regular />} label={tl("Q&A")} on={qaOpen} onClick={() => setQaOpen((o) => !o)} />
            </Tooltip>
          )}
          {!watching && call.opts.reactions !== false && (
            <Popover positioning="above">
              <PopoverTrigger disableButtonEnhancement>
                <Tooltip content={tl("Reagieren")} relationship="label">
                  <ToolButton icon={<Emoji24Regular />} label={tl("Reagieren")} />
                </Tooltip>
              </PopoverTrigger>
              <PopoverSurface>
                <div className={s.reacts}>
                  {CALL_REACTIONS.map((e) => (
                    <Tooltip key={e} content={tl("Mit {0} reagieren", e)} relationship="label">
                      <button type="button" onClick={() => call.react(e)}>
                        {e}
                      </button>
                    </Tooltip>
                  ))}
                  <span className={s.reactSep} />
                  <Tooltip content={`${me.hand ? tl("Hand senken") : tl("Hand heben")} (Strg+Umschalt+K)`} relationship="label">
                    <button type="button" onClick={run(() => call.toggleHand())}>
                      ✋
                    </button>
                  </Tooltip>
                </div>
              </PopoverSurface>
            </Popover>
          )}
          {!watching && (
            <Tooltip content={`${me.hand ? tl("Hand senken") : tl("Hand heben")} (Strg+Umschalt+K)`} relationship="label">
              <ToolButton icon={<HandRight24Regular />} label={tl("Hand")} on={me.hand} onClick={run(() => call.toggleHand())} />
            </Tooltip>
          )}
          <Tooltip content={call.captioning || call.ccView ? tl("Live-Untertitel ausschalten") : CallSession.canCaption ? tl("Live-Untertitel einschalten") : tl("Untertitel der anderen zeigen (eigene Sprache erkennt dieses System nicht)")} relationship="label">
            <ToolButton icon={<ClosedCaption24Regular />} label={tl("Untertitel")} on={call.captioning || call.ccView} onClick={() => call.toggleCaptions(LANG, myName, onError)} />
          </Tooltip>
          {meet && !watching && !call.webinar && (
            <Tooltip content={tl("Breakout-Räume")} relationship="label">
              <ToolButton icon={<GroupList24Regular />} label={tl("Räume")} on={roomsOpen} onClick={() => setRoomsOpen(true)} />
            </Tooltip>
          )}
          {recordKey && (!watching || call.board) && (
            <Tooltip content={call.board ? tl("Whiteboard des Anrufs öffnen") : tl("Whiteboard für den Anruf anlegen")} relationship="label">
              <ToolButton icon={<Whiteboard24Regular />} label={tl("Whiteboard")} onClick={run(() => openBoard())} />
            </Tooltip>
          )}
          {recordKey && !watching && (
            <Tooltip content={call.recording ? tl("Aufzeichnung beenden") : tl("Anruf aufzeichnen")} relationship="label">
              <ToolButton icon={<Record24Regular style={call.recording ? { color: "#ff5a5a" } : undefined} />} label={call.recording ? tl("Beenden") : tl("Aufnehmen")} on={call.recording} onClick={() => void toggleRecording()} />
            </Tooltip>
          )}
          <DeviceSettings call={call} onError={onError} />
          {!watching && (
            <>
              <span className={s.sep} />
              <Tooltip content={`${me.cam ? tl("Kamera ausschalten") : tl("Kamera einschalten")} (Strg+Umschalt+O)`} relationship="label">
                <ToolButton icon={me.cam ? <Video24Regular /> : <VideoOff24Regular />} label={tl("Kamera")} onClick={run(() => call.toggleCam())} />
              </Tooltip>
              {me.cam && (
                <Tooltip content={call.blur ? tl("Hintergrund nicht mehr weichzeichnen") : tl("Hintergrund weichzeichnen")} relationship="label">
                  <ToolButton icon={<VideoBackgroundEffect24Regular />} label={tl("Hintergrund")} on={call.blur} onClick={run(() => call.toggleBlur())} />
                </Tooltip>
              )}
              <Tooltip content={`${me.mic ? tl("Stummschalten") : tl("Stummschaltung aufheben")} (Strg+Umschalt+M)`} relationship="label">
                <ToolButton icon={me.mic ? <Mic24Regular /> : <MicOff24Regular />} label={tl("Mikrofon")} onClick={run(() => call.toggleMic())} />
              </Tooltip>
              {"getDisplayMedia" in (navigator.mediaDevices ?? {}) && (
                <Tooltip content={`${me.screen ? tl("Freigabe beenden") : tl("Bildschirm freigeben")} (Strg+Umschalt+E)`} relationship="label">
                  <ToolButton icon={me.screen ? <ShareScreenStop24Regular /> : <ShareScreenStart24Regular />} label={me.screen ? tl("Beenden") : tl("Freigeben")} on={me.screen} onClick={run(() => call.toggleScreen())} />
                </Tooltip>
              )}
            </>
          )}
          <Menu positioning="above-end">
            <MenuTrigger disableButtonEnhancement>
              <Tooltip content={tl("Weitere Aktionen")} relationship="label">
                <ToolButton icon={<MoreHorizontal24Regular />} label={tl("Mehr")} />
              </Tooltip>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem icon={<Info20Regular />} onClick={() => setDialog("info")}>
                  {tl("Besprechungsinformationen")}
                </MenuItem>
                {!watching && (
                  <MenuItem icon={<Settings20Regular />} onClick={() => (myRole === "organizer" ? setDialog("options") : onError(tl("Nur der Organisator kann das ändern.")))}>
                    {tl("Besprechungsoptionen")}
                  </MenuItem>
                )}
                <MenuItem icon={<Mic20Regular />} onClick={() => setDialog("devices")}>
                  {tl("Geräteeinstellungen")}
                </MenuItem>
                {!watching && (
                  <MenuItem icon={<VideoBackgroundEffect20Regular />} onClick={() => setDialog("effects")}>
                    {tl("Videoeffekte")}
                  </MenuItem>
                )}
                <MenuDivider />
                {call.chatId > 0 && onOpenChat && (
                  <MenuItem icon={<Note20Regular />} onClick={() => (setMini(true), onOpenChat(call.chatId, call.room ? "notes" : undefined))}>
                    {call.room ? tl("Besprechungsnotizen") : tl("Chat öffnen")}
                  </MenuItem>
                )}
                {meet && (
                  <MenuItem icon={<ArrowDownload20Regular />} onClick={run(() => saveAttendance(call, meet, myName))}>
                    {tl("Teilnehmerliste herunterladen")}
                  </MenuItem>
                )}
                {direct && !call.room && !watching && (
                  <>
                    <MenuDivider />
                    <MenuItem icon={call.hold ? <Play20Regular /> : <Pause20Regular />} onClick={() => call.setHold(!call.hold)}>
                      {call.hold ? tl("Fortsetzen") : tl("Halten")}
                    </MenuItem>
                    {meet && recordKey && (
                      <MenuItem icon={<ArrowForward20Regular />} onClick={() => setDialog("transfer")}>
                        {tl("Weiterleiten")}
                      </MenuItem>
                    )}
                  </>
                )}
                <MenuDivider />
                <MenuItem icon={fullScreen ? <FullScreenMinimize20Regular /> : <FullScreenMaximize20Regular />} onClick={toggleFullScreen}>
                  {fullScreen ? tl("Vollbild beenden") : tl("Vollbild")}
                </MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
          <Tooltip content={`${tl("Auflegen")} (Strg+Umschalt+H)`} relationship="label">
            <button type="button" className={s.leave} onClick={onLeave}>
              <CallEnd24Filled />
              {tl("Verlassen")}
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

/** A poll of the call as the card shows it. */
function pollView(p: CallPoll, me: number): PollView {
  const counts = p.opts.map(() => 0);
  const who: number[][] = p.opts.map(() => []);
  let voters = 0;
  for (const [uid, choices] of Object.entries(p.votes)) {
    if (!choices.length) continue;
    voters++;
    for (const c of choices)
      if (c >= 0 && c < counts.length) {
        counts[c]++;
        who[c].push(+uid);
      }
  }
  return { question: p.q, opts: p.opts, multi: p.multi, anon: p.anon, closed: p.closed, counts, voters, mine: p.votes[me] ?? [], who: p.anon ? undefined : who };
}

/** Minutes and seconds until `until` (unix seconds). */
function left(until: number): string {
  const sec = Math.max(0, until - Math.floor(Date.now() / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

// The call window of Ondura Meet: video tiles, the controls, the chat
// beside the call, the lobby of a meeting; shrinks to a small window while
// people keep working.

import { useEffect, useRef, useState } from "react";
import { Avatar, Button, Dropdown, Field, Input, Option, Popover, PopoverSurface, PopoverTrigger, Text, Tooltip, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import {
  ArrowMaximize20Regular,
  ArrowMinimize20Regular,
  CallEnd20Filled,
  Chat20Regular,
  HandRight16Filled,
  HandRight20Regular,
  Link20Regular,
  Mic20Regular,
  MicOff16Filled,
  MicOff20Regular,
  ShareScreenStart20Regular,
  ShareScreenStop20Regular,
  Video20Regular,
  VideoBackgroundEffect20Regular,
  VideoOff20Regular,
  Record20Regular,
  Pin16Regular,
  PinOff16Regular,
  Settings20Regular,
} from "@fluentui/react-icons";
import type { CallSession } from "./call";
import { CallRecorder } from "./record";
import { canChooseSpeaker, devices, listDevices } from "./devices";
import { tl } from "../../lib/i18n";

const useStyles = makeStyles({
  full: { position: "fixed", inset: 0, zIndex: 1000, display: "flex", flexDirection: "column", backgroundColor: "#16161d", color: "#fff" },
  top: { display: "flex", alignItems: "center", gap: "12px", padding: "10px 16px" },
  title: { flex: 1, fontWeight: tokens.fontWeightSemibold, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  body: { flex: 1, display: "flex", minHeight: 0 },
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
  lobbyRow: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 12px" },
  bar: { display: "flex", justifyContent: "center", gap: "10px", padding: "12px" },
  btn: { minWidth: "48px", height: "44px", borderRadius: "22px", color: "#fff", backgroundColor: "#2f2f3a", border: "none", ":hover": { backgroundColor: "#3d3d4a", color: "#fff" } },
  on: { backgroundColor: "#ffffff", color: "#16161d", ":hover": { backgroundColor: "#e6e6e6", color: "#16161d" } },
  end: { backgroundColor: "#c4314b", ":hover": { backgroundColor: "#a5283f", color: "#fff" } },
  mini: { position: "fixed", right: "20px", bottom: "20px", zIndex: 1000, width: "300px", borderRadius: "12px", overflow: "hidden", backgroundColor: "#16161d", color: "#fff", boxShadow: tokens.shadow28 },
  miniVideo: { height: "150px", position: "relative", display: "flex", alignItems: "center", justifyContent: "center" },
  miniBar: { display: "flex", alignItems: "center", gap: "6px", padding: "8px 10px" },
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
function Audio({ stream, sink }: { stream: MediaStream; sink: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  useEffect(() => {
    const el = ref.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (canChooseSpeaker && el?.setSinkId) void el.setSinkId(sink).catch(() => {});
  }, [sink]);
  return <audio ref={ref} autoPlay />;
}

/** Microphone, camera and speaker of the call. */
function DeviceSettings({ call, onError }: { call: CallSession; onError: (e: unknown) => void }) {
  const s = useStyles();
  const [lists, setLists] = useState<Record<"audioinput" | "videoinput" | "audiooutput", MediaDeviceInfo[]> | null>(null);
  const load = () =>
    void Promise.all([listDevices("audioinput"), listDevices("videoinput"), listDevices("audiooutput")]).then(([a, v, o]) => setLists({ audioinput: a, videoinput: v, audiooutput: o }));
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
    <Popover positioning="above" onOpenChange={(_, d) => d.open && load()}>
      <PopoverTrigger disableButtonEnhancement>
        <Tooltip content={tl("Geräteeinstellungen")} relationship="label">
          <Button className={s.btn} icon={<Settings20Regular />} />
        </Tooltip>
      </PopoverTrigger>
      <PopoverSurface style={{ width: 320, display: "flex", flexDirection: "column", gap: 10 }}>
        {pick("audioinput", tl("Mikrofon"), (id) => call.setMic(id))}
        {canChooseSpeaker && pick("audiooutput", tl("Lautsprecher"), (id) => call.setSpeaker(id))}
        {pick("videoinput", tl("Kamera"), (id) => call.setCamera(id))}
      </PopoverSurface>
    </Popover>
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

export function CallView({ call, myName, meetingUrl, onLeave, onAdmit, onError, recordKey, onNotice }: { call: CallSession; myName: string; meetingUrl: string | null; onLeave: () => void; onAdmit: (guest: number, admit: boolean) => void; onError: (e: unknown) => void; /** The Ondura account the recording is saved with. */ recordKey?: string; onNotice?: (text: string) => void }) {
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
  const [mini, setMini] = useState(false);
  // The grid's size, so the 16:9 tiles fit without scrolling.
  const [area, setArea] = useState({ w: 0, h: 0 });
  const observer = useRef<ResizeObserver | null>(null);
  const gridRef = (el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!el) return;
    observer.current = new ResizeObserver(([e]) => setArea({ w: e.contentRect.width, h: e.contentRect.height }));
    observer.current.observe(el);
  };
  /** Pinned person (`-1`: nobody, not even a shared screen). */
  const [pinned, setPinnedState] = useState<number | null>(null);
  const setPinned = (id: number | null) => setPinnedState(id ?? -1);
  const [talkOpen, setTalkOpen] = useState(false);
  const [text, setText] = useState("");
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const talkEnd = useRef<HTMLDivElement>(null);
  useEffect(() => talkEnd.current?.scrollIntoView({ block: "end" }), [call.talk.length, talkOpen]);
  const me = call.myState;
  const peers = call.peerList;
  // A pinned person, else someone sharing their screen, fills the stage.
  const focus = (pinned !== null && peers.some((p) => p.id === pinned) ? pinned : null) ?? (pinned === -1 ? null : (peers.find((p) => p.state?.screen)?.id ?? null));
  const lobby = Object.entries(call.lobby);
  const status = !call.answered && !peers.length ? tl("Es klingelt …") : duration(Date.now() - call.started);
  const run = (f: () => unknown) => () => {
    try {
      const r = f();
      if (r instanceof Promise) r.catch(onError);
    } catch (e) {
      onError(e);
    }
  };
  // Every remote stream plays, also in the small window.
  const audio = peers.map((p) => <Audio key={`a${p.id}`} stream={p.stream} sink={call.speaker} />);

  if (mini) {
    const first = peers.find((p) => hasVideo(p.stream));
    return (
      <div className={s.mini} role="dialog" aria-label={call.title}>
        {audio}
        <div className={s.miniVideo}>{first ? <Video stream={first.stream} className={s.video} muted /> : <Avatar name={peers[0]?.name || call.title} size={56} color="colorful" />}</div>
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

  const count = peers.length + 1;
  const cols = count <= 1 ? 1 : count <= 4 ? 2 : 3;
  const rows = Math.ceil(count / cols);
  const tileW = area.w ? Math.max(120, Math.min((area.w - (cols - 1) * 10) / cols, ((area.h - (rows - 1) * 10) / rows) * (16 / 9))) : 0;
  return (
    <div className={s.full} role="dialog" aria-label={call.title}>
      {audio}
      <div className={s.top}>
        <span className={s.title}>{call.title}</span>
        <Text style={{ color: "#bbb" }}>{status}</Text>
        {call.anyoneRecording && <Text style={{ color: "#ff6b6b", fontWeight: 600 }}>● {tl("Aufzeichnung")}</Text>}
        {meetingUrl && (
          <Tooltip content={tl("Besprechungslink kopieren")} relationship="label">
            <Button className={s.btn} icon={<Link20Regular />} onClick={run(() => navigator.clipboard.writeText(meetingUrl))} />
          </Tooltip>
        )}
        <Tooltip content={tl("Verkleinern")} relationship="label">
          <Button className={s.btn} icon={<ArrowMinimize20Regular />} onClick={() => setMini(true)} />
        </Tooltip>
      </div>
      <div className={s.body}>
        {(() => {
          const mine = (
            <div key="me" className={mergeClasses(s.tile, call.meSpeaking && s.speaking)}>
              {me.cam || me.screen ? <Video stream={me.screen ? call.local : (call.selfView ?? call.local)} muted mirror={!me.screen} className={s.video} /> : <Avatar name={myName} size={96} color="colorful" />}
              {me.hand && <span className={s.hand}>✋</span>}
              <span className={s.label}>
                {!me.mic && <MicOff16Filled />}
                {tl("Sie")}
              </span>
            </div>
          );
          const tile = (p: (typeof peers)[number], big: boolean) => (
            <div key={p.id} className={mergeClasses(s.tile, p.speaking && s.speaking, big && s.bigTile)} onDoubleClick={() => setPinned(focus === p.id ? null : p.id)}>
              {hasVideo(p.stream) && p.state?.cam !== false ? <Video stream={p.stream} muted className={mergeClasses(s.video, p.state?.screen && s.contain)} /> : <Avatar name={p.name} size={96} color="colorful" />}
              {p.state?.hand && (
                <span className={s.hand}>
                  <HandRight16Filled />
                </span>
              )}
              {peers.length > 1 && (
                <Tooltip content={focus === p.id ? tl("Nicht mehr anheften") : tl("Anheften")} relationship="label">
                  <Button className={s.pin} size="small" appearance="subtle" icon={focus === p.id ? <PinOff16Regular /> : <Pin16Regular />} onClick={() => setPinned(focus === p.id ? null : p.id)} />
                </Tooltip>
              )}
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
                  {mine}
                  {peers.filter((p) => p !== big).map((p) => tile(p, false))}
                </div>
              </div>
            );
          return (
            <div ref={gridRef} className={s.grid} style={{ gridTemplateColumns: tileW ? `repeat(${cols}, ${Math.floor(tileW)}px)` : `repeat(${cols}, minmax(0, 1fr))` }}>
              {mine}
              {peers.map((p) => tile(p, false))}
            </div>
          );
        })()}
        {(talkOpen || lobby.length > 0) && (
          <aside className={s.side}>
            {lobby.length > 0 && (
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
            {talkOpen && (
              <>
                <div className={s.sideHead}>{tl("Chat im Anruf")}</div>
                <div className={s.talk}>
                  {call.talk.length === 0 && <Text style={{ color: "#999" }}>{tl("Nachrichten sehen nur die Personen im Anruf, solange er läuft.")}</Text>}
                  {call.talk.map((l, i) => (
                    <div key={i} className={s.talkLine}>
                      <b>{l.from === call.me ? tl("Sie") : l.name}</b> {l.text}
                    </div>
                  ))}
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
      </div>
      <div className={s.bar}>
        <Tooltip content={me.mic ? tl("Stummschalten") : tl("Stummschaltung aufheben")} relationship="label">
          <Button className={mergeClasses(s.btn, !me.mic && s.on)} icon={me.mic ? <Mic20Regular /> : <MicOff20Regular />} onClick={run(() => call.toggleMic())} />
        </Tooltip>
        <Tooltip content={me.cam ? tl("Kamera ausschalten") : tl("Kamera einschalten")} relationship="label">
          <Button className={s.btn} icon={me.cam ? <Video20Regular /> : <VideoOff20Regular />} onClick={run(() => call.toggleCam())} />
        </Tooltip>
        {me.cam && (
          <Tooltip content={call.blur ? tl("Hintergrund nicht mehr weichzeichnen") : tl("Hintergrund weichzeichnen")} relationship="label">
            <Button className={mergeClasses(s.btn, call.blur && s.on)} icon={<VideoBackgroundEffect20Regular />} onClick={run(() => call.toggleBlur())} />
          </Tooltip>
        )}
        {"getDisplayMedia" in (navigator.mediaDevices ?? {}) && (
          <Tooltip content={me.screen ? tl("Freigabe beenden") : tl("Bildschirm freigeben")} relationship="label">
            <Button className={mergeClasses(s.btn, me.screen && s.on)} icon={me.screen ? <ShareScreenStop20Regular /> : <ShareScreenStart20Regular />} onClick={run(() => call.toggleScreen())} />
          </Tooltip>
        )}
        {recordKey && (
          <Tooltip content={call.recording ? tl("Aufzeichnung beenden") : tl("Anruf aufzeichnen")} relationship="label">
            <Button className={mergeClasses(s.btn, call.recording && s.on)} icon={<Record20Regular />} onClick={() => void toggleRecording()} />
          </Tooltip>
        )}
        <Tooltip content={me.hand ? tl("Hand senken") : tl("Hand heben")} relationship="label">
          <Button className={mergeClasses(s.btn, me.hand && s.on)} icon={<HandRight20Regular />} onClick={run(() => call.toggleHand())} />
        </Tooltip>
        <Tooltip content={tl("Chat im Anruf")} relationship="label">
          <Button className={mergeClasses(s.btn, talkOpen && s.on)} icon={<Chat20Regular />} onClick={() => setTalkOpen((o) => !o)} />
        </Tooltip>
        <DeviceSettings call={call} onError={onError} />
        <Tooltip content={tl("Auflegen")} relationship="label">
          <Button className={mergeClasses(s.btn, s.end)} icon={<CallEnd20Filled />} onClick={onLeave} style={{ minWidth: 72 }} />
        </Tooltip>
      </div>
    </div>
  );
}

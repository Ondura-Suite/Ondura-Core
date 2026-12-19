// Audio and video calls of Ondura Meet: one WebRTC connection between every
// two people in the call (up to 8), each with one audio and one video line.
// The server rings and passes the connection messages along; media goes
// directly between the computers. The messages are those of the server's
// web app, so Ondura and the browser talk to each other:
//
//   { sdp, state? }        offer or answer (`restart: true` reconnects)
//   { ice }                a network candidate
//   { state }              mic, camera, screen, raised hand
//   { say, sid }           a line in the chat beside the call
//   { history, polls }     the call's chat and polls so far, for someone who joins
//   { poll } { vote } { pollEnd }   a poll asked, a vote, the asker ending it
//   { cap, cf?, cid? }     a live caption (`cf`: a finished sentence)
//   { lines }              the transcript so far, for someone who joins
//   { board }              the whiteboard of the call (a share link)
//   { react }              a reaction flying over one's picture
//   { opts } { roles }     the organizer's meeting options and who presents
//   { spot }               the organizer puts someone in the spotlight (null: nobody)
//   { cmd: "mute" | "lowerHand" }   an organizer or presenter mutes someone or lowers their hand
//
// The side that called first offers; a dropped connection (new network,
// sleep) is reconnected by it with fresh candidates.

import { tl } from "../../lib/i18n";
import { BlurredCamera } from "./blur";
import { cleanMic, type NoiseMode } from "./denoise";
import { audioConstraints, devices, rememberDevice, videoConstraints } from "./devices";
import type { Call, MeetApi } from "./api";

export interface PeerState {
  mic: boolean;
  cam: boolean;
  screen: boolean;
  hand: boolean;
  /** The call is on hold at their side. */
  hold?: boolean;
  /** Recording the call. */
  rec?: boolean;
  /** Live captions of their speech are on. */
  cc?: boolean;
}

/** A poll asked during the call; nothing of it is kept after the call. */
export interface CallPoll {
  id: string;
  from: number;
  q: string;
  opts: string[];
  multi: boolean;
  anon: boolean;
  closed: boolean;
  /** Choices by person. */
  votes: Record<string, number[]>;
}

/** A line of the call's transcript (live captions). */
export interface CaptionLine {
  from: number;
  name: string;
  text: string;
  at: number;
  id?: string;
}

/** The whiteboard shared in the call: an edit link to a board in someone's files. */
export interface CallBoard {
  token: string;
  item: number;
}

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
type RecognitionClass = new () => Recognition;
const SpeechRec = (globalThis as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass }).SpeechRecognition ?? (globalThis as { webkitSpeechRecognition?: RecognitionClass }).webkitSpeechRecognition;

const newId = (n = 6) => Date.now().toString(36) + Math.random().toString(36).slice(2, 2 + n);

export interface Peer {
  id: number;
  name: string;
  stream: MediaStream;
  state: PeerState | null;
  connection: RTCPeerConnectionState;
  speaking: boolean;
}

export interface TalkLine {
  from: number;
  name: string;
  text: string;
  at: number;
  /** Set by the sender, so a line handed on twice shows once. */
  id?: string;
  /** The line is a poll (its id). */
  poll?: string;
}

interface PeerConn {
  pc: RTCPeerConnection;
  stream: MediaStream;
  pending: RTCIceCandidateInit[];
  initiator: boolean;
  retry?: ReturnType<typeof setTimeout>;
  level?: { an: AnalyserNode; buf: Uint8Array<ArrayBuffer>; on: boolean };
}

/** The organizer's options for a meeting (Teams: Meeting options). */
export interface CallOpts {
  presenters?: "all" | "organizer";
  mic?: boolean;
  cam?: boolean;
  reactions?: boolean;
  chat?: boolean;
}
export type CallRole = "organizer" | "presenter" | "attendee";
export const CALL_REACTIONS = ["👍", "❤️", "👏", "😂", "😮"];

/** Video effects: none, blur, a picture behind oneself. */
export const CALL_BACKGROUNDS: [string, [string, string]][] = [
  ["dawn", ["#f6d365", "#fda085"]],
  ["sea", ["#2193b0", "#6dd5ed"]],
  ["forest", ["#134e5e", "#71b280"]],
  ["dusk", ["#42275a", "#734b6d"]],
  ["office", ["#e0e5ec", "#b8c6db"]],
  ["night", ["#0f2027", "#2c5364"]],
];
const EFFECT_KEY = "ondura.meet.effect";
export const OWN_BG_KEY = "ondura.meet.bgOwn";

export class CallSession {
  /** The call one is in: the main call, or a breakout room of it. */
  id: number;
  /** In a breakout room: its name, the main call and when the rooms close (unix seconds, 0 = by hand). */
  breakout: { name: string; main: number; until: number } | null = null;
  /** The host opened breakout rooms. */
  roomsLive = false;
  /** A webinar: whether it has questions and answers, and whether I present. */
  webinar: { qa: boolean; presenter: boolean } | null = null;
  /** A webinar: I only watch and listen (no microphone or camera). */
  readonly attendee: boolean;
  /** A webinar's attendees: they are not shown as pictures. */
  attendees = new Set<number>();
  readonly chat: number;
  readonly me: number;
  /** A meeting room: its token (guests can be let in). */
  readonly room: string | null;
  title: string;
  local: MediaStream;
  cam: MediaStreamTrack | null;
  screen: MediaStreamTrack | null = null;
  hand = false;
  answered: boolean;
  readonly started = Date.now();
  names: Record<number, string> = {};
  /** Addresses of the people in the call (for their pictures). */
  emails: Record<number, string> = {};
  states: Record<number, PeerState> = {};
  lobby: Record<number, string> = {};
  talk: TalkLine[] = [];
  polls: CallPoll[] = [];
  transcript: CaptionLine[] = [];
  /** What each person is saying now (the newest caption). */
  caps: Record<number, { name: string; text: string; at: number }> = {};
  /** Captions are shown (without recognition of one's own speech, where the system has none). */
  ccView = false;
  board: CallBoard | null = null;
  private recognition: Recognition | null = null;
  private peers: Record<number, PeerConn> = {};
  private early: Record<number, RTCIceCandidateInit[]> = {};
  private sendQueue: Promise<unknown> = Promise.resolve();
  private audio: AudioContext | null = null;
  private myLevel: PeerConn["level"];
  private levelTimer: ReturnType<typeof setInterval> | null = null;
  private ended = false;

  private constructor(
    private api: MeetApi,
    call: Call,
    me: number,
    local: MediaStream,
    private ice: RTCIceServer[],
    title: string,
    room: string | null,
    /** Something changed: draw again. */
    private changed: () => void,
    attendee = false,
  ) {
    this.attendee = attendee;
    for (const id of call.attendees ?? []) this.attendees.add(id);
    this.id = call.id;
    this.chat = call.chat;
    this.me = me;
    this.local = local;
    this.cam = local.getVideoTracks()[0] ?? null;
    this.title = title;
    this.room = room;
    this.answered = call.members.length > 1;
    this.organizer = call.startedBy || 0;
    for (const p of [...call.members, ...call.ringing]) (this.names[p.id] = p.name), p.email && (this.emails[p.id] = p.email);
    for (const p of call.lobby ?? []) this.lobby[p.id] = p.name;
  }

  /** Enters `call` (already started or joined on the server). */
  static async enter(api: MeetApi, call: Call, me: number, video: boolean, title: string, room: string | null, changed: () => void, mic = true, attendee = false): Promise<CallSession> {
    if (!window.RTCPeerConnection || (!attendee && !navigator.mediaDevices?.getUserMedia)) {
      await api.leaveCall(call.id).catch(() => {});
      throw new Error("unsupported");
    }
    if (attendee) {
      // Webinar attendees watch and listen: they connect to the presenters only.
      let ice: RTCIceServer[] = [];
      try {
        ice = (await api.ice()).iceServers ?? [];
      } catch {
        /* direct connections only */
      }
      const s = new CallSession(api, call, me, new MediaStream(), ice, title, room, changed, true);
      s.answered = true;
      s.levelTimer = setInterval(() => s.measure(), 200);
      for (const m of call.members) if (m.id !== me && !s.attendees.has(m.id)) await s.connect(m.id);
      return s;
    }
    let ice: RTCIceServer[] = [];
    try {
      ice = (await api.ice()).iceServers ?? [];
    } catch {
      /* direct connections only */
    }
    let local: MediaStream | null = null;
    try {
      local = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(), video: video ? videoConstraints() : false });
    } catch {
      if (video)
        try {
          local = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() });
        } catch {
          /* no microphone either */
        }
    }
    if (!local) {
      await api.leaveCall(call.id).catch(() => {});
      throw new Error("nomic");
    }
    // The microphone goes out with the noise taken out (as set in the device settings).
    const raw = local.getAudioTracks()[0];
    if (raw) {
      const clean = await cleanMic(raw, devices().noise);
      if (clean !== raw) {
        local.removeTrack(raw);
        local.addTrack(clean);
      }
    }
    const s = new CallSession(api, call, me, local, ice, title, room, changed);
    if (!mic) local.getAudioTracks().forEach((t) => (t.enabled = false));
    s.myLevel = s.listen(new MediaStream(local.getAudioTracks()));
    s.levelTimer = setInterval(() => s.measure(), 200);
    if (s.cam && effectNow() !== "none") await s.startBlur().catch(() => {});
    for (const m of call.members) if (m.id !== me) await s.connect(m.id);
    return s;
  }

  get myState(): PeerState {
    const a = this.local.getAudioTracks()[0];
    return { mic: !!a && a.enabled, cam: !!this.cam, screen: !!this.screen, hand: this.hand, rec: this.recording, cc: !!this.recognition, hold: this.hold };
  }

  /** This window records the call. */
  recording = false;

  setRecording(on: boolean) {
    this.recording = on;
    this.shareState();
    this.changed();
  }

  /** Someone in the call (or this window) records it. */
  get anyoneRecording(): boolean {
    return this.recording || Object.values(this.states).some((st) => !!st?.rec);
  }

  /** The video this window sends (screen or camera). */
  get ownVideo(): MediaStreamTrack | null {
    return this.video;
  }

  get meSpeaking(): boolean {
    return !!this.myLevel?.on;
  }

  /** The people shown in the call (a webinar's attendees are only counted). */
  get peerList(): Peer[] {
    return Object.entries(this.peers)
      .filter(([id]) => !this.attendees.has(+id))
      .map(([id, p]) => ({ id: +id, name: this.names[+id] ?? "", stream: p.stream, state: this.states[+id] ?? null, connection: p.pc.connectionState, speaking: !!p.level?.on }));
  }

  /** The video sent: the shared screen or the camera (blurred or not). */
  private get video(): MediaStreamTrack | null {
    return this.screen ?? this.blurred?.track ?? this.cam;
  }

  /** The camera with a blurred background, while that is on. */
  private blurred: BlurredCamera | null = null;
  private blurBusy = false;

  /** The background is blurred (also the choice for turning the camera on). */
  get blur(): boolean {
    return this.blurred !== null || (this.blurBusy && effectNow() !== "none");
  }

  /** The camera picture this window shows of itself (as the others see it). */
  get selfView(): MediaStream | null {
    const t = this.blurred?.track ?? this.cam;
    if (!t) return null;
    if (this.selfStream?.getVideoTracks()[0] !== t) this.selfStream = new MediaStream([t]);
    return this.selfStream;
  }
  private selfStream: MediaStream | null = null;

  /** Turns background blur on or off (remembered for the next calls). */
  async toggleBlur() {
    await this.setEffect(this.blurred ? "none" : "blur");
  }

  /** The chosen video effect: "none", "blur", a background's key or "own" (remembered for the next calls). */
  get effect(): string {
    return effectNow();
  }

  async setEffect(effect: string) {
    rememberEffect(effect);
    if (effect === "none") this.stopBlur();
    else
      try {
        await this.startBlur();
        await this.blurred?.setBackground(await backgroundFor(effect));
      } catch {
        rememberEffect("none");
        this.stopBlur();
        this.changed();
        throw new Error(tl("Der Hintergrund kann auf diesem Gerät nicht weichgezeichnet werden."));
      }
    await this.setVideo();
  }

  private async startBlur() {
    if (!this.cam || this.blurred || this.blurBusy) return;
    this.blurBusy = true;
    this.changed();
    try {
      const b = await BlurredCamera.start(this.cam);
      await b.setBackground(await backgroundFor(effectNow())).catch(() => {});
      if (this.ended || !this.cam) b.stop();
      else this.blurred = b;
    } finally {
      this.blurBusy = false;
    }
  }

  private stopBlur() {
    this.blurred?.stop();
    this.blurred = null;
  }

  private send(to: number, data: unknown) {
    if (this.ended) return;
    // In order, so candidates never overtake the offer they belong to.
    this.sendQueue = this.sendQueue.then(() => this.api.signal(this.id, to, data)).catch(() => {});
  }

  private peer(uid: number): PeerConn {
    const pc = new RTCPeerConnection({ iceServers: this.ice });
    const p: PeerConn = { pc, stream: new MediaStream(), pending: [], initiator: false };
    this.peers[uid] = p;
    pc.onicecandidate = (e) => e.candidate && this.send(uid, { ice: e.candidate.toJSON() });
    pc.ontrack = (e) => {
      p.stream.addTrack(e.track);
      if (e.track.kind === "audio") p.level = this.listen(new MediaStream([e.track]));
      e.track.onmute = e.track.onunmute = () => this.changed();
      this.changed();
    };
    pc.onconnectionstatechange = () => {
      this.changed();
      const st = pc.connectionState;
      clearTimeout(p.retry);
      if (p.initiator && (st === "failed" || st === "disconnected")) p.retry = setTimeout(() => void this.restart(uid, pc), st === "failed" ? 0 : 4000);
    };
    return p;
  }

  private async restart(uid: number, pc: RTCPeerConnection) {
    const p = this.peers[uid];
    if (!p || p.pc !== pc || ["connected", "closed"].includes(pc.connectionState)) return;
    try {
      pc.restartIce?.();
      await pc.setLocalDescription(await pc.createOffer({ iceRestart: true }));
      this.send(uid, { sdp: pc.localDescription!.toJSON(), restart: true });
    } catch {
      /* the next state change tries again */
    }
  }

  private async connect(uid: number) {
    const p = this.peer(uid);
    p.initiator = true;
    if (this.attendee) {
      p.pc.addTransceiver("audio", { direction: "recvonly" });
      p.pc.addTransceiver("video", { direction: "recvonly" });
    } else {
      p.pc.addTransceiver(this.local.getAudioTracks()[0], { direction: "sendrecv" });
      p.pc.addTransceiver(this.video ?? "video", { direction: "sendrecv" });
    }
    await p.pc.setLocalDescription(await p.pc.createOffer());
    this.send(uid, { sdp: p.pc.localDescription!.toJSON(), state: this.myState });
    this.sendHistory(uid);
  }

  /** Someone (re)joining gets the call's chat so far, as much of the newest as fits a message. */
  private sendHistory(uid: number) {
    if (this.organizer === this.me) this.send(uid, { opts: this.opts, roles: this.roles, spot: this.spot });
    if (this.board) this.send(uid, { board: this.board });
    if (this.transcript.length) this.send(uid, { lines: this.transcript.slice(-500) });
    if (!this.talk.length) return;
    const items: TalkLine[] = [];
    let size = 0;
    for (const m of [...this.talk].reverse()) {
      if (m.poll) continue;
      const x = { from: m.from, name: m.name, text: m.text, at: m.at, id: m.id };
      size += JSON.stringify(x).length;
      if (size > 40000) break;
      items.unshift(x);
    }
    const polls = this.polls.map((p) => ({ ...p, at: this.talk.find((m) => m.poll === p.id)?.at }));
    this.send(uid, { history: items, polls });
  }

  private async flush(uid: number) {
    const p = this.peers[uid];
    const list = [...(this.early[uid] ?? []), ...p.pending];
    this.early[uid] = [];
    p.pending = [];
    for (const c of list) await p.pc.addIceCandidate(c).catch(() => {});
  }

  /** A message of another person in the call. */
  async onMessage(uid: number, d: CallMessage, onHand: (name: string) => void) {
    this.onExtras(uid, d);
    this.onMeeting(uid, d);
    if (d.state) {
      if (d.state.hand && !this.states[uid]?.hand) onHand(this.names[uid] ?? "");
      this.states[uid] = d.state;
    }
    const sid = typeof d.sid === "string" ? d.sid.slice(0, 40) : undefined;
    if (typeof d.say === "string" && d.say.trim() && !(sid && this.talk.some((m) => m.id === sid))) this.talk.push({ from: uid, name: this.names[uid] ?? "", text: d.say.slice(0, 2000), at: Date.now(), id: sid });
    // What was said before one joined, from those already in the call.
    if (Array.isArray(d.history)) {
      let added = 0;
      for (const m of d.history.slice(-200)) {
        if (!m || typeof m.text !== "string" || !m.text.trim()) continue;
        const id = typeof m.id === "string" ? m.id.slice(0, 40) : undefined;
        if (id ? this.talk.some((x) => x.id === id) : this.talk.some((x) => x.from === Number(m.from) && x.text === m.text)) continue;
        this.talk.push({ from: Number(m.from) || 0, name: String(m.name ?? "").slice(0, 80), text: m.text.slice(0, 2000), at: Number(m.at) || Date.now(), id });
        added++;
      }
      if (added) this.talk.sort((a, b) => a.at - b.at);
    }
    if (d.sdp?.type === "offer" && d.restart && this.peers[uid]) {
      const pc = this.peers[uid].pc;
      await pc.setRemoteDescription(d.sdp);
      await pc.setLocalDescription(await pc.createAnswer());
      this.send(uid, { sdp: pc.localDescription!.toJSON() });
    } else if (d.sdp?.type === "offer") {
      // A new offer replaces any earlier connection with them.
      this.peers[uid]?.pc.close();
      const p = this.peer(uid);
      await p.pc.setRemoteDescription(d.sdp);
      for (const tr of p.pc.getTransceivers()) {
        if (this.attendee) {
          tr.direction = "recvonly";
          continue;
        }
        const track = tr.receiver.track.kind === "audio" ? this.local.getAudioTracks()[0] : this.video;
        if (track) await tr.sender.replaceTrack(track);
        tr.direction = "sendrecv";
      }
      await p.pc.setLocalDescription(await p.pc.createAnswer());
      this.send(uid, { sdp: p.pc.localDescription!.toJSON(), state: this.myState });
      this.sendHistory(uid);
      this.answered = true;
      await this.flush(uid);
    } else if (d.sdp && this.peers[uid]) {
      await this.peers[uid].pc.setRemoteDescription(d.sdp);
      this.answered = true;
      await this.flush(uid);
    }
    if (d.ice) {
      const p = this.peers[uid];
      if (!p) (this.early[uid] ??= []).push(d.ice);
      else if (p.pc.remoteDescription) await p.pc.addIceCandidate(d.ice).catch(() => {});
      else p.pending.push(d.ice);
    }
    this.changed();
  }

  /** Attendees of a webinar who are connected to me. */
  get audience(): number {
    return Object.keys(this.peers).filter((id) => this.attendees.has(+id)).length;
  }

  joined(uid: number, name: string, attendee = false, email?: string) {
    this.names[uid] = name;
    if (email) this.emails[uid] = email;
    if (attendee) this.attendees.add(uid);
    this.answered = true;
    this.changed();
  }

  drop(uid: number) {
    const p = this.peers[uid];
    if (!p) return;
    p.pc.close();
    delete this.peers[uid];
    delete this.states[uid];
    this.changed();
  }

  /** Moved by the server into another call of the family (a breakout room, or back): the people there connect anew. */
  async moved(call: number, members: { id: number; name: string; email?: string }[], name: string, main: number, until: number) {
    for (const [uid, p] of Object.entries(this.peers)) {
      if (p.retry) clearTimeout(p.retry);
      p.pc.close();
      delete this.peers[+uid];
      delete this.states[+uid];
    }
    this.id = call;
    this.early = {};
    this.talk = [];
    this.polls = [];
    this.caps = {};
    this.answered = true;
    for (const m of members) (this.names[m.id] = m.name), m.email && (this.emails[m.id] = m.email);
    this.breakout = name ? { name, main, until } : null;
    this.roomsLive = !!name || this.roomsLive;
    this.changed();
    for (const m of members) if (m.id !== this.me) await this.connect(m.id);
  }

  /** A message of the host to every room. */
  announce(from: number, text: string, host: string) {
    this.talk.push({ from, name: host, text: `📢 ${text}`, at: Date.now(), id: `a${Date.now()}` });
    this.changed();
  }

  setRoomsLive(on: boolean) {
    this.roomsLive = on;
    if (!on) this.breakout = null;
    this.changed();
  }

  get peerCount() {
    return Object.keys(this.peers).length;
  }

  private shareState() {
    for (const uid of Object.keys(this.peers)) this.send(+uid, { state: this.myState });
  }

  private async setVideo() {
    const track = this.video;
    for (const p of Object.values(this.peers)) {
      const tr = p.pc.getTransceivers().find((x) => x.receiver.track?.kind === "video");
      if (tr) await tr.sender.replaceTrack(track).catch(() => {});
    }
    this.shareState();
    this.changed();
  }

  /** Switches to another microphone (muted stays muted). */
  async setMic(deviceId: string) {
    rememberDevice("mic", deviceId);
    await this.renewMic();
  }

  /** Changes the noise suppression (applies at once). */
  async setNoise(mode: NoiseMode) {
    rememberDevice("noise", mode);
    await this.renewMic();
  }

  /** Opens the microphone again with the current device settings. */
  private async renewMic() {
    const old = this.local.getAudioTracks()[0];
    const s = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() });
    const track = await cleanMic(s.getAudioTracks()[0], devices().noise);
    track.enabled = old ? old.enabled : true;
    if (old) {
      this.local.removeTrack(old);
      old.stop();
    }
    this.local.addTrack(track);
    for (const p of Object.values(this.peers)) {
      const tr = p.pc.getTransceivers().find((x) => x.receiver.track?.kind === "audio");
      if (tr) await tr.sender.replaceTrack(track).catch(() => {});
    }
    this.myLevel = this.listen(new MediaStream([track]));
    this.changed();
  }

  /** Switches to another camera (also while it is off: used next time). */
  async setCamera(deviceId: string) {
    rememberDevice("cam", deviceId);
    if (!this.cam) return this.changed();
    const blur = !!this.blurred;
    const s = await navigator.mediaDevices.getUserMedia({ video: videoConstraints() });
    this.stopBlur();
    this.cam.stop();
    this.local.removeTrack(this.cam);
    this.cam = s.getVideoTracks()[0];
    this.local.addTrack(this.cam);
    if (blur) await this.startBlur().catch(() => {});
    await this.setVideo();
  }

  /** The speaker the call plays on (`""`: the system's default). */
  speaker = devices().speaker;

  setSpeaker(deviceId: string) {
    rememberDevice("speaker", deviceId);
    this.speaker = deviceId;
    this.changed();
  }

  toggleMic() {
    const a = this.local.getAudioTracks()[0];
    if (this.hold) return;
    if (a && !a.enabled && this.role(this.me) === "attendee" && this.opts.mic === false) return this.notice?.(tl("Der Organisator hat das Mikrofon für Teilnehmer deaktiviert."), true);
    if (a) a.enabled = !a.enabled;
    this.shareState();
    this.changed();
  }

  async toggleCam() {
    if (!this.cam && this.role(this.me) === "attendee" && this.opts.cam === false) return this.notice?.(tl("Der Organisator hat die Kamera für Teilnehmer deaktiviert."), true);
    if (this.cam) {
      this.stopBlur();
      this.cam.stop();
      this.local.removeTrack(this.cam);
      this.cam = null;
    } else {
      const s = await navigator.mediaDevices.getUserMedia({ video: videoConstraints() });
      this.cam = s.getVideoTracks()[0];
      this.local.addTrack(this.cam);
      if (effectNow() !== "none") await this.startBlur().catch(() => {});
    }
    await this.setVideo();
  }

  async toggleScreen() {
    if (this.screen) {
      this.screen.stop();
      this.screen = null;
    } else {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: true });
      this.screen = s.getVideoTracks()[0];
      this.screen.onended = () => {
        this.screen = null;
        void this.setVideo();
      };
    }
    await this.setVideo();
  }

  toggleHand() {
    this.hand = !this.hand;
    this.shareState();
    this.changed();
  }

  // ----------------------------------------------- meetings like Teams: roles, options, reactions, spotlight, hold

  /** A meeting room's conversation (its call's own `chat` is the room). */
  meetChat = 0;
  get chatId(): number {
    return this.chat > 0 ? this.chat : this.meetChat;
  }
  /** Who started the call: the organizer of the meeting. */
  organizer = 0;
  opts: CallOpts = {};
  roles: Record<number, "presenter" | "attendee"> = {};
  /** Put in the spotlight for everyone by the organizer or a presenter. */
  spot: number | null = null;
  hold = false;
  private holdMic = false;
  /** Reactions flying over the pictures now. */
  floats: { key: number; who: number; emoji: string }[] = [];
  /** Tells the person something (a toast of the window). */
  notice: ((text: string, error?: boolean) => void) | null = null;

  role(uid: number): CallRole {
    if (uid === this.organizer) return "organizer";
    return this.roles[uid] ?? (this.opts.presenters === "organizer" ? "attendee" : "presenter");
  }

  /** Organizers and presenters can mute others and put them in the spotlight. */
  get canManage(): boolean {
    return !this.attendee && this.role(this.me) !== "attendee";
  }

  private toAll(data: unknown) {
    for (const uid of Object.keys(this.peers)) this.send(+uid, data);
  }

  private float(who: number, emoji: string) {
    const key = Date.now() + Math.random();
    this.floats.push({ key, who, emoji });
    setTimeout(() => {
      this.floats = this.floats.filter((f) => f.key !== key);
      this.changed();
    }, 2700);
    this.changed();
  }

  private onMeeting(uid: number, d: CallMessage) {
    if (typeof d.react === "string" && CALL_REACTIONS.includes(d.react) && this.opts.reactions !== false) this.float(uid, d.react);
    if (uid === this.organizer && d.opts && typeof d.opts === "object") {
      this.opts = d.opts;
      this.applyLimits();
    }
    if (uid === this.organizer && d.roles && typeof d.roles === "object") {
      const was = this.role(this.me);
      this.roles = d.roles;
      const now = this.role(this.me);
      if (was !== now) this.notice?.(now === "presenter" ? tl("Sie sind jetzt Referent.") : tl("Sie sind jetzt Teilnehmer."));
      this.applyLimits();
    }
    if (this.role(uid) === "attendee") return;
    if (d.spot !== undefined) {
      this.spot = d.spot ? Number(d.spot) : null;
      if (this.spot === this.me) this.notice?.(tl("Sie werden hervorgehoben."));
      this.changed();
    }
    if (d.cmd === "mute") {
      const a = this.local.getAudioTracks()[0];
      if (a?.enabled) {
        a.enabled = false;
        this.shareState();
        this.notice?.(tl("{0} hat Sie stummgeschaltet.", this.names[uid] ?? ""));
      }
    }
    if (d.cmd === "lowerHand" && this.hand) {
      this.hand = false;
      this.shareState();
    }
    this.changed();
  }

  /** The organizer's options apply to oneself as an attendee. */
  private applyLimits() {
    if (this.role(this.me) === "attendee") {
      const a = this.local.getAudioTracks()[0];
      if (this.opts.mic === false && a?.enabled) {
        a.enabled = false;
        this.shareState();
      }
      if (this.opts.cam === false && this.cam) void this.toggleCam().catch(() => {});
      if (this.screen) void this.toggleScreen().catch(() => {});
    }
    this.changed();
  }

  react(emoji: string) {
    this.toAll({ react: emoji });
    this.float(this.me, emoji);
  }

  saveOpts(o: CallOpts) {
    this.opts = o;
    this.toAll({ opts: o });
    this.changed();
  }

  setRole(uid: number, role: "presenter" | "attendee") {
    this.roles = { ...this.roles, [uid]: role };
    this.toAll({ roles: this.roles });
    this.changed();
  }

  setSpot(uid: number | null) {
    this.spot = uid;
    this.toAll({ spot: uid });
    this.changed();
  }

  muteOne(uid: number) {
    this.send(uid, { cmd: "mute" });
  }

  lowerHandOf(uid: number) {
    this.send(uid, { cmd: "lowerHand" });
  }

  muteAll() {
    this.toAll({ cmd: "mute" });
  }

  /** Hold: one's microphone and camera pause, the others aren't heard. */
  setHold(on: boolean) {
    this.hold = on;
    const a = this.local.getAudioTracks()[0];
    if (on) {
      this.holdMic = !!a?.enabled;
      if (a) a.enabled = false;
      if (this.cam) this.cam.enabled = false;
    } else {
      if (a && this.holdMic) a.enabled = true;
      if (this.cam) this.cam.enabled = true;
    }
    this.shareState();
    this.changed();
  }

  // ----------------------------------------------- polls, captions, board

  /** Polls, votes, captions and the board of a message from `uid`. */
  private onExtras(uid: number, d: CallMessage) {
    let changed = false;
    const addPoll = (x: Partial<CallPoll> & { at?: number }, from: number) => {
      if (!x || typeof x.id !== "string" || typeof x.q !== "string" || !Array.isArray(x.opts) || this.polls.some((p) => p.id === x.id)) return false;
      const opts = x.opts.filter((o) => typeof o === "string").slice(0, 12).map((o) => o.slice(0, 200));
      if (opts.length < 2) return false;
      const id = x.id.slice(0, 40);
      const who = Number(x.from) || from;
      this.polls.push({ id, from: who, q: x.q.slice(0, 500), opts, multi: !!x.multi, anon: !!x.anon, closed: !!x.closed, votes: x.votes && typeof x.votes === "object" ? x.votes : {} });
      this.talk.push({ poll: id, from: who, name: this.names[who] ?? "", text: "", at: Number(x.at) || Date.now(), id: `p${id.slice(0, 39)}` });
      return true;
    };
    if (d.poll && addPoll({ ...d.poll, from: uid }, uid)) changed = true;
    if (Array.isArray(d.polls)) {
      let n = 0;
      for (const x of d.polls.slice(-50)) if (addPoll(x, uid)) n++;
      if (n) {
        this.talk.sort((a, b) => a.at - b.at);
        changed = true;
      }
    }
    if (d.vote && typeof d.vote.id === "string") {
      const p = this.polls.find((x) => x.id === d.vote!.id);
      if (p && !p.closed) {
        p.votes[uid] = (Array.isArray(d.vote.choices) ? d.vote.choices : []).filter((c) => Number.isInteger(c) && c >= 0 && c < p.opts.length).slice(0, p.multi ? 12 : 1);
        changed = true;
      }
    }
    if (typeof d.pollEnd === "string") {
      const p = this.polls.find((x) => x.id === d.pollEnd);
      if (p && p.from === uid) ((p.closed = true), (changed = true));
    }
    if (typeof d.cap === "string") (this.gotCaption(uid, this.names[uid] ?? "", d.cap, !!d.cf, d.cid), (changed = true));
    if (Array.isArray(d.lines)) {
      for (const l of d.lines.slice(-500)) if (l && typeof l.text === "string") this.gotCaption(Number(l.from) || 0, String(l.name ?? "").slice(0, 80), l.text, true, l.id, Number(l.at));
      changed = true;
    }
    if (d.board && !this.board && typeof d.board.token === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(d.board.token) && Number.isInteger(d.board.item)) {
      this.board = { token: d.board.token, item: d.board.item };
      changed = true;
    }
    if (changed) this.changed();
  }

  /** Asks everyone in the call. */
  askPoll(q: string, opts: string[], multi: boolean, anon: boolean, myName: string) {
    const p: CallPoll = { id: newId(8), from: this.me, q: q.slice(0, 500), opts: opts.slice(0, 12), multi, anon, closed: false, votes: {} };
    this.polls.push(p);
    this.talk.push({ poll: p.id, from: this.me, name: myName, text: "", at: Date.now(), id: `p${p.id}` });
    for (const uid of Object.keys(this.peers)) this.send(+uid, { poll: { id: p.id, q: p.q, opts: p.opts, multi: p.multi, anon: p.anon } });
    this.changed();
  }

  vote(id: string, choices: number[]) {
    const p = this.polls.find((x) => x.id === id);
    if (!p || p.closed) return;
    p.votes[this.me] = choices;
    for (const uid of Object.keys(this.peers)) this.send(+uid, { vote: { id, choices } });
    this.changed();
  }

  endPoll(id: string) {
    const p = this.polls.find((x) => x.id === id);
    if (!p || p.from !== this.me) return;
    p.closed = true;
    for (const uid of Object.keys(this.peers)) this.send(+uid, { pollEnd: id });
    this.changed();
  }

  private gotCaption(uid: number, name: string, text: string, final: boolean, id?: string, at?: number) {
    text = String(text).slice(0, 1000).trim();
    if (final) {
      const cid = typeof id === "string" ? id.slice(0, 40) : "";
      if (text && !(cid && this.transcript.some((l) => l.id === cid))) {
        this.transcript.push({ from: uid, name, text, at: at || Date.now(), id: cid || undefined });
        this.transcript.sort((a, b) => a.at - b.at);
      }
      if (!at) this.caps[uid] = { name, text, at: Date.now() };
    } else this.caps[uid] = { name, text, at: Date.now() };
  }

  /** Whether this system can turn speech into captions. */
  static get canCaption(): boolean {
    return !!SpeechRec;
  }

  get captioning(): boolean {
    return !!this.recognition;
  }

  /** Captions on or off: one's own speech is recognized where the system can, and everyone's captions show. */
  toggleCaptions(lang: string, myName: string, onError: (e: unknown) => void) {
    if (this.recognition) {
      const r = this.recognition;
      this.recognition = null;
      try {
        r.stop();
      } catch {
        /* already stopped */
      }
      this.ccView = false;
      this.shareState();
      this.changed();
      return;
    }
    if (!SpeechRec || this.attendee) {
      this.ccView = !this.ccView;
      this.changed();
      return;
    }
    const rec = new SpeechRec();
    rec.lang = lang === "de" ? "de-DE" : lang === "fr" ? "fr-FR" : "en-US";
    rec.continuous = true;
    rec.interimResults = true;
    let last = 0;
    rec.onresult = (e) => {
      if (!this.myState.mic) return;
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const text = r[0].transcript.trim();
        if (!text) continue;
        if (r.isFinal) {
          const cid = newId(5);
          this.gotCaption(this.me, myName, text, true, cid);
          for (const uid of Object.keys(this.peers)) this.send(+uid, { cap: text, cf: 1, cid });
        } else interim += (interim ? " " : "") + text;
      }
      if (interim && Date.now() - last > 350) {
        last = Date.now();
        this.gotCaption(this.me, myName, interim, false);
        for (const uid of Object.keys(this.peers)) this.send(+uid, { cap: interim });
      }
      this.changed();
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "language-not-supported") {
        onError(tl("Untertitel sind hier nicht möglich ({0}).", e.error));
        this.recognition = null;
        this.shareState();
        this.changed();
      }
    };
    // Recognition stops by itself after pauses; it goes on while captions are on.
    rec.onend = () => {
      if (this.recognition === rec && !this.ended)
        try {
          rec.start();
        } catch {
          /* started again elsewhere */
        }
    };
    try {
      rec.start();
    } catch (e) {
      onError(e);
      return;
    }
    this.recognition = rec;
    this.ccView = true;
    this.shareState();
    this.changed();
  }

  /** The transcript as text, `[hh:mm:ss] Name: text` per line. */
  transcriptText(): string {
    const pad = (x: number) => String(x).padStart(2, "0");
    const hm = (ms: number) => {
      const d = new Date(ms);
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    };
    return this.transcript.map((l) => `[${hm(l.at)}] ${l.name}: ${l.text}`).join("\n") + "\n";
  }

  /** Shares a board with the call (made by whoever opens it first). */
  shareBoard(board: CallBoard) {
    if (this.board) return;
    this.board = board;
    for (const uid of Object.keys(this.peers)) this.send(+uid, { board });
    this.changed();
  }

  say(text: string, myName: string) {
    const t = text.trim().slice(0, 2000);
    if (!t) return;
    const sid = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    this.talk.push({ from: this.me, name: myName, text: t, at: Date.now(), id: sid });
    for (const uid of Object.keys(this.peers)) this.send(+uid, { say: t, sid });
    this.changed();
  }

  // How loud someone is, for the speaking highlight.
  private listen(stream: MediaStream): PeerConn["level"] {
    try {
      this.audio ??= new AudioContext();
      const an = this.audio.createAnalyser();
      an.fftSize = 512;
      this.audio.createMediaStreamSource(stream).connect(an);
      return { an, buf: new Uint8Array(new ArrayBuffer(an.fftSize)), on: false };
    } catch {
      return undefined;
    }
  }

  private measure() {
    if (this.audio?.state === "suspended") void this.audio.resume().catch(() => {});
    let changed = false;
    const check = (l: PeerConn["level"], muted: boolean) => {
      if (!l) return;
      l.an.getByteTimeDomainData(l.buf);
      let sum = 0;
      for (const x of l.buf) sum += (x - 128) * (x - 128);
      const rms = Math.sqrt(sum / l.buf.length) / 128;
      // A little hysteresis so the ring doesn't flicker.
      const on = !muted && (l.on ? rms > 0.02 : rms > 0.045);
      if (on !== l.on) changed = true;
      l.on = on;
    };
    check(this.myLevel, !this.myState.mic);
    for (const [uid, p] of Object.entries(this.peers)) check(p.level, this.states[+uid]?.mic === false);
    if (changed) this.changed();
  }

  /** Leaves the call (stops camera and microphone). */
  async leave() {
    if (this.ended) return;
    this.ended = true;
    if (this.levelTimer) clearInterval(this.levelTimer);
    if (this.recognition) {
      const r = this.recognition;
      this.recognition = null;
      try {
        r.stop();
      } catch {
        /* already stopped */
      }
    }
    for (const p of Object.values(this.peers)) p.pc.close();
    this.peers = {};
    this.stopBlur();
    this.local.getTracks().forEach((t) => t.stop());
    this.screen?.stop();
    void this.audio?.close().catch(() => {});
    await this.api.leaveCall(this.id).catch(() => {});
  }
}

const BLUR_KEY = "ondura.meet.blur";

/** The video effect chosen last ("blur" for those who had blur on before effects came). */
function effectNow(): string {
  try {
    return localStorage.getItem(EFFECT_KEY) ?? (localStorage.getItem(BLUR_KEY) === "1" ? "blur" : "none");
  } catch {
    return "none";
  }
}

function rememberEffect(effect: string) {
  try {
    localStorage.setItem(EFFECT_KEY, effect);
    localStorage.setItem(BLUR_KEY, effect === "none" ? "0" : "1");
  } catch {
    /* not remembered */
  }
}

/** The picture behind oneself for an effect (null: the blurred camera picture). */
async function backgroundFor(effect: string): Promise<CanvasImageSource | null> {
  const g = CALL_BACKGROUNDS.find(([k]) => k === effect);
  if (g) {
    const c = document.createElement("canvas");
    c.width = 1280;
    c.height = 720;
    const x = c.getContext("2d")!;
    const grad = x.createLinearGradient(0, 0, 1280, 720);
    grad.addColorStop(0, g[1][0]);
    grad.addColorStop(1, g[1][1]);
    x.fillStyle = grad;
    x.fillRect(0, 0, 1280, 720);
    // Soft round lights, so it reads as a room and not a flat colour.
    for (const [cx, cy, r] of [[240, 180, 160], [980, 520, 220], [700, 120, 90]]) {
      x.fillStyle = "rgba(255,255,255,0.12)";
      x.beginPath();
      x.arc(cx, cy, r, 0, Math.PI * 2);
      x.fill();
    }
    return c;
  }
  if (effect === "own") {
    let src: string | null = null;
    try {
      src = localStorage.getItem(OWN_BG_KEY);
    } catch {
      /* none */
    }
    if (!src) return null;
    const img = new Image();
    img.src = src;
    await img.decode().catch(() => {});
    return img;
  }
  return null;
}

/** A message of another person in the call (see the top of this file). */
export interface CallMessage {
  sdp?: RTCSessionDescriptionInit;
  restart?: boolean;
  ice?: RTCIceCandidateInit;
  state?: PeerState;
  say?: string;
  sid?: string;
  history?: Partial<TalkLine>[];
  poll?: Partial<CallPoll>;
  polls?: (Partial<CallPoll> & { at?: number })[];
  vote?: { id: string; choices: number[] };
  pollEnd?: string;
  cap?: string;
  react?: string;
  opts?: CallOpts;
  roles?: Record<number, "presenter" | "attendee">;
  spot?: number | null;
  cmd?: string;
  cf?: number;
  cid?: string;
  lines?: Partial<CaptionLine>[];
  board?: CallBoard;
}

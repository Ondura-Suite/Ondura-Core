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
//   { history }            the call's chat so far, for someone who joins
//
// The side that called first offers; a dropped connection (new network,
// sleep) is reconnected by it with fresh candidates.

import { tl } from "../../lib/i18n";
import { BlurredCamera } from "./blur";
import { audioConstraints, devices, rememberDevice, videoConstraints } from "./devices";
import type { Call, MeetApi } from "./api";

export interface PeerState {
  mic: boolean;
  cam: boolean;
  screen: boolean;
  hand: boolean;
  /** Recording the call. */
  rec?: boolean;
}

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
}

interface PeerConn {
  pc: RTCPeerConnection;
  stream: MediaStream;
  pending: RTCIceCandidateInit[];
  initiator: boolean;
  retry?: ReturnType<typeof setTimeout>;
  level?: { an: AnalyserNode; buf: Uint8Array<ArrayBuffer>; on: boolean };
}

export class CallSession {
  readonly id: number;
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
  states: Record<number, PeerState> = {};
  lobby: Record<number, string> = {};
  talk: TalkLine[] = [];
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
  ) {
    this.id = call.id;
    this.chat = call.chat;
    this.me = me;
    this.local = local;
    this.cam = local.getVideoTracks()[0] ?? null;
    this.title = title;
    this.room = room;
    this.answered = call.members.length > 1;
    for (const p of [...call.members, ...call.ringing]) this.names[p.id] = p.name;
    for (const p of call.lobby ?? []) this.lobby[p.id] = p.name;
  }

  /** Enters `call` (already started or joined on the server). */
  static async enter(api: MeetApi, call: Call, me: number, video: boolean, title: string, room: string | null, changed: () => void, mic = true): Promise<CallSession> {
    if (!window.RTCPeerConnection || !navigator.mediaDevices?.getUserMedia) {
      await api.leaveCall(call.id).catch(() => {});
      throw new Error("unsupported");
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
    const s = new CallSession(api, call, me, local, ice, title, room, changed);
    if (!mic) local.getAudioTracks().forEach((t) => (t.enabled = false));
    s.myLevel = s.listen(new MediaStream(local.getAudioTracks()));
    s.levelTimer = setInterval(() => s.measure(), 200);
    if (s.cam && wantsBlur()) await s.startBlur().catch(() => {});
    for (const m of call.members) if (m.id !== me) await s.connect(m.id);
    return s;
  }

  get myState(): PeerState {
    const a = this.local.getAudioTracks()[0];
    return { mic: !!a && a.enabled, cam: !!this.cam, screen: !!this.screen, hand: this.hand, rec: this.recording };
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

  get peerList(): Peer[] {
    return Object.entries(this.peers).map(([id, p]) => ({ id: +id, name: this.names[+id] ?? "", stream: p.stream, state: this.states[+id] ?? null, connection: p.pc.connectionState, speaking: !!p.level?.on }));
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
    return this.blurred !== null || (this.blurBusy && wantsBlur());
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
    const on = !this.blurred;
    rememberBlur(on);
    if (on)
      try {
        await this.startBlur();
      } catch {
        rememberBlur(false);
        this.changed();
        throw new Error(tl("Der Hintergrund kann auf diesem Gerät nicht weichgezeichnet werden."));
      }
    else this.stopBlur();
    await this.setVideo();
  }

  private async startBlur() {
    if (!this.cam || this.blurred || this.blurBusy) return;
    this.blurBusy = true;
    this.changed();
    try {
      const b = await BlurredCamera.start(this.cam);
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
    p.pc.addTransceiver(this.local.getAudioTracks()[0], { direction: "sendrecv" });
    p.pc.addTransceiver(this.video ?? "video", { direction: "sendrecv" });
    await p.pc.setLocalDescription(await p.pc.createOffer());
    this.send(uid, { sdp: p.pc.localDescription!.toJSON(), state: this.myState });
    this.sendHistory(uid);
  }

  /** Someone (re)joining gets the call's chat so far, as much of the newest as fits a message. */
  private sendHistory(uid: number) {
    if (!this.talk.length) return;
    const items: TalkLine[] = [];
    let size = 0;
    for (const m of [...this.talk].reverse()) {
      const x = { from: m.from, name: m.name, text: m.text, at: m.at, id: m.id };
      size += JSON.stringify(x).length;
      if (size > 40000) break;
      items.unshift(x);
    }
    this.send(uid, { history: items });
  }

  private async flush(uid: number) {
    const p = this.peers[uid];
    const list = [...(this.early[uid] ?? []), ...p.pending];
    this.early[uid] = [];
    p.pending = [];
    for (const c of list) await p.pc.addIceCandidate(c).catch(() => {});
  }

  /** A message of another person in the call. */
  async onMessage(uid: number, d: { sdp?: RTCSessionDescriptionInit; restart?: boolean; ice?: RTCIceCandidateInit; state?: PeerState; say?: string; sid?: string; history?: Partial<TalkLine>[] }, onHand: (name: string) => void) {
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

  joined(uid: number, name: string) {
    this.names[uid] = name;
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
    const old = this.local.getAudioTracks()[0];
    const s = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() });
    const track = s.getAudioTracks()[0];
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
    if (a) a.enabled = !a.enabled;
    this.shareState();
    this.changed();
  }

  async toggleCam() {
    if (this.cam) {
      this.stopBlur();
      this.cam.stop();
      this.local.removeTrack(this.cam);
      this.cam = null;
    } else {
      const s = await navigator.mediaDevices.getUserMedia({ video: videoConstraints() });
      this.cam = s.getVideoTracks()[0];
      this.local.addTrack(this.cam);
      if (wantsBlur()) await this.startBlur().catch(() => {});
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

function wantsBlur(): boolean {
  try {
    return localStorage.getItem(BLUR_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberBlur(on: boolean) {
  try {
    localStorage.setItem(BLUR_KEY, on ? "1" : "0");
  } catch {
    /* not remembered */
  }
}

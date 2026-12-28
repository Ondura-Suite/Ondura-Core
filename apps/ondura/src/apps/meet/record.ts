// Recording a call into one's own files, as the server's web app does: the
// call drawn as a grid (everyone's video with names) and everyone's sound,
// written as WebM into "Aufzeichnungen" of the personal drive while it runs
// (pieces of a few seconds are appended to the file, so a crash loses little).

import { tl } from "../../lib/i18n";
import { onduraApi, onduraUpload } from "../../lib/ondura";
import { TONES } from "../../shell/tones";
import type { CallSession } from "./call";

const W = 1280;
const H = 720;

async function recordingsFolder(key: string): Promise<{ drive: number; folder: number }> {
  const drives = await onduraApi<{ drives: { id: number; kind: string }[] }>(key, "GET", "/cloud/drives");
  const own = drives.drives.find((d) => d.kind === "personal");
  if (!own) throw new Error(tl("Aufzeichnungen brauchen einen eigenen Speicher (Meine Dateien)."));
  const name = tl("Aufzeichnungen");
  const items = await onduraApi<{ items: { id: number; kind: string; name: string }[] }>(key, "GET", "/cloud/items", { drive: own.id });
  const f = items.items.find((x) => x.kind === "folder" && x.name === name);
  return { drive: own.id, folder: f ? f.id : (await onduraApi<{ id: number }>(key, "POST", "/cloud/folder", {}, { drive: own.id, parent: null, name, existing: true })).id };
}

export class CallRecorder {
  private rec: MediaRecorder | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private audio: AudioContext | null = null;
  private videos = new Map<string, HTMLVideoElement>();
  private queue: Promise<unknown> = Promise.resolve();
  private item: number | null = null;
  private failed = false;

  static supported(): boolean {
    return typeof MediaRecorder !== "undefined" && !!HTMLCanvasElement.prototype.captureStream;
  }

  constructor(
    private key: string,
    private call: CallSession,
    private myName: string,
    private onError: (e: unknown) => void,
    private onSaved: (folder: string) => void,
  ) {}

  private videoOf(track: MediaStreamTrack): HTMLVideoElement {
    let v = this.videos.get(track.id);
    if (!v) {
      v = document.createElement("video");
      v.muted = true;
      v.playsInline = true;
      v.srcObject = new MediaStream([track]);
      void v.play().catch(() => {});
      this.videos.set(track.id, v);
    }
    return v;
  }

  async start() {
    const where = await recordingsFolder(this.key);
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const g = canvas.getContext("2d")!;
    const ac = new AudioContext();
    this.audio = ac;
    const dest = ac.createMediaStreamDestination();
    const heard = new Set<string>();
    const call = this.call;
    const hear = () => {
      for (const st of [call.local, ...call.peerList.map((p) => p.stream)])
        for (const tr of st.getAudioTracks()) {
          if (heard.has(tr.id)) continue;
          heard.add(tr.id);
          try {
            ac.createMediaStreamSource(new MediaStream([tr])).connect(dest);
          } catch {
            /* a track that ended */
          }
        }
    };
    const paint = () => {
      const tiles: { name: string; track: MediaStreamTrack | null }[] = [
        { name: this.myName || tl("Sie"), track: call.ownVideo },
        ...call.peerList.map((p) => ({ name: p.name, track: p.state?.cam || p.state?.screen ? (p.stream.getVideoTracks().find((t) => t.readyState === "live") ?? null) : null })),
      ];
      g.fillStyle = "#11141c";
      g.fillRect(0, 0, W, H);
      const n = tiles.length;
      const cols = Math.ceil(Math.sqrt(n));
      const rows = Math.ceil(n / cols);
      const cw = W / cols;
      const ch = H / rows;
      tiles.forEach((t, i) => {
        const x = (i % cols) * cw;
        const y = Math.floor(i / cols) * ch;
        g.save();
        g.beginPath();
        g.rect(x + 4, y + 4, cw - 8, ch - 8);
        g.clip();
        g.fillStyle = "#1d2230";
        g.fillRect(x, y, cw, ch);
        const v = t.track ? this.videoOf(t.track) : null;
        if (v && v.readyState >= 2 && v.videoWidth) {
          const s = Math.max(cw / v.videoWidth, ch / v.videoHeight);
          const w = v.videoWidth * s;
          const h = v.videoHeight * s;
          g.drawImage(v, x + (cw - w) / 2, y + (ch - h) / 2, w, h);
        } else {
          g.fillStyle = TONES.ondura.base;
          g.beginPath();
          g.arc(x + cw / 2, y + ch / 2, Math.min(cw, ch) / 6, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = "#fff";
          g.font = `600 ${Math.round(Math.min(cw, ch) / 8)}px system-ui, sans-serif`;
          g.textAlign = "center";
          g.textBaseline = "middle";
          g.fillText((t.name.trim()[0] ?? "?").toUpperCase(), x + cw / 2, y + ch / 2);
        }
        g.restore();
        g.font = "500 18px system-ui, sans-serif";
        g.textAlign = "left";
        g.textBaseline = "alphabetic";
        const tw = g.measureText(t.name).width;
        g.fillStyle = "rgba(0,0,0,.55)";
        g.fillRect(x + 12, y + ch - 40, tw + 16, 28);
        g.fillStyle = "#fff";
        g.fillText(t.name, x + 20, y + ch - 20);
      });
    };
    hear();
    paint();
    this.timer = setInterval(() => (hear(), paint()), 1000 / 15);
    const stream = new MediaStream([...canvas.captureStream(15).getVideoTracks(), ...dest.stream.getAudioTracks()]);
    const mime = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 1_200_000, audioBitsPerSecond: 96_000 } : {});
    const when = new Date();
    const pad = (v: number) => String(v).padStart(2, "0");
    const name = `${tl("Aufzeichnung")} ${call.title.replace(/[\\/:*?"<>|]/g, " ").trim()} ${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}-${pad(when.getMinutes())}.webm`;
    const put = async (blob: Blob) => {
      if (this.failed) return;
      try {
        const q: Record<string, string> = this.item ? { drive: String(where.drive), append: String(this.item) } : { drive: String(where.drive), parent: String(where.folder), name };
        const r = await onduraUpload<{ id: number }>(this.key, "/cloud/upload", q, blob, "video/webm");
        this.item ??= r.id;
      } catch (e) {
        this.failed = true;
        this.onError(e);
        this.stop();
      }
    };
    rec.ondataavailable = (e) => {
      if (e.data?.size) this.queue = this.queue.then(() => put(e.data));
    };
    rec.onstop = () => {
      clearInterval(this.timer);
      void this.audio?.close().catch(() => {});
      for (const v of this.videos.values()) v.srcObject = null;
      this.videos.clear();
      void this.queue.then(() => !this.failed && this.item && this.onSaved(tl("Aufzeichnungen")));
    };
    rec.start(4000);
    this.rec = rec;
    call.setRecording(true);
  }

  stop() {
    const rec = this.rec;
    this.rec = null;
    try {
      if (rec && rec.state !== "inactive") rec.stop();
    } catch {
      /* already stopped */
    }
    if (this.call.recording) this.call.setRecording(false);
  }
}

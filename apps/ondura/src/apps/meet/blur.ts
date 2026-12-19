// Background blur for the camera in calls: MediaPipe's selfie
// segmentation (bundled under /mediapipe/, loaded on first use) separates
// the person from the background; the person is drawn sharp over a blurred
// copy of the frame into a canvas whose stream is sent instead of the camera.

interface Results {
  image: CanvasImageSource;
  segmentationMask: CanvasImageSource;
}
interface Segmenter {
  setOptions(o: { modelSelection: number; selfieMode?: boolean }): void;
  onResults(cb: (r: Results) => void): void;
  initialize(): Promise<void>;
  send(i: { image: HTMLVideoElement }): Promise<void>;
  close(): Promise<void>;
}
type SegmenterCtor = new (c: { locateFile: (f: string) => string }) => Segmenter;

let script: Promise<SegmenterCtor> | null = null;

function loadSegmenter(): Promise<SegmenterCtor> {
  script ??= new Promise<SegmenterCtor>((resolve, reject) => {
    const g = globalThis as unknown as { SelfieSegmentation?: SegmenterCtor };
    if (g.SelfieSegmentation) return resolve(g.SelfieSegmentation);
    const el = document.createElement("script");
    el.src = "/mediapipe/selfie_segmentation.js";
    el.onload = () => (g.SelfieSegmentation ? resolve(g.SelfieSegmentation) : reject(new Error("segmentation")));
    el.onerror = () => reject(new Error("segmentation"));
    document.head.appendChild(el);
  }).catch((e) => {
    script = null;
    throw e;
  });
  return script;
}

/** A camera track with its background blurred. */
export class BlurredCamera {
  readonly track: MediaStreamTrack;
  private video = document.createElement("video");
  private canvas = document.createElement("canvas");
  private ctx: CanvasRenderingContext2D;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  /** A picture behind the person instead of the blurred frame. */
  private background: CanvasImageSource | null = null;

  private constructor(
    private seg: Segmenter,
    camera: MediaStreamTrack,
  ) {
    const s = camera.getSettings();
    this.canvas.width = s.width ?? 1280;
    this.canvas.height = s.height ?? 720;
    this.ctx = this.canvas.getContext("2d")!;
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.srcObject = new MediaStream([camera]);
    this.track = this.canvas.captureStream(25).getVideoTracks()[0];
    seg.onResults((r) => this.draw(r));
  }

  /** Starts blurring `camera` (fails when the segmentation can't run here). */
  static async start(camera: MediaStreamTrack): Promise<BlurredCamera> {
    const Ctor = await loadSegmenter();
    const seg = new Ctor({ locateFile: (f) => `/mediapipe/${f}` });
    seg.setOptions({ modelSelection: 1 });
    await seg.initialize();
    const b = new BlurredCamera(seg, camera);
    await b.video.play();
    // The first frame proves that the model runs.
    await seg.send({ image: b.video });
    b.loop();
    return b;
  }

  // A timer, not requestAnimationFrame: the call keeps sending while the
  // window is in the background.
  private loop() {
    if (this.stopped) return;
    const t0 = performance.now();
    void this.seg
      .send({ image: this.video })
      .catch(() => {})
      .finally(() => {
        if (!this.stopped) this.timer = setTimeout(() => this.loop(), Math.max(0, 40 - (performance.now() - t0)));
      });
  }

  /** Puts `bg` behind the person (null: blur the camera's own background). */
  async setBackground(bg: CanvasImageSource | null) {
    this.background = bg;
  }

  private draw(r: Results) {
    const { ctx, canvas } = this;
    const w = canvas.width;
    const h = canvas.height;
    ctx.save();
    ctx.clearRect(0, 0, w, h);
    // The person: the mask, then the frame only where the mask is.
    ctx.drawImage(r.segmentationMask, 0, 0, w, h);
    ctx.globalCompositeOperation = "source-in";
    ctx.drawImage(r.image, 0, 0, w, h);
    // Behind it the chosen picture (filling the frame), else the blurred frame.
    ctx.globalCompositeOperation = "destination-over";
    const bg = this.background;
    if (bg) {
      const bw = (bg as HTMLImageElement).naturalWidth || (bg as HTMLCanvasElement).width || w;
      const bh = (bg as HTMLImageElement).naturalHeight || (bg as HTMLCanvasElement).height || h;
      const k = Math.max(w / bw, h / bh);
      ctx.drawImage(bg, (w - bw * k) / 2, (h - bh * k) / 2, bw * k, bh * k);
    } else {
      ctx.filter = `blur(${Math.round(w / 80)}px)`;
      ctx.drawImage(r.image, 0, 0, w, h);
    }
    ctx.restore();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.track.stop();
    this.video.srcObject = null;
    void this.seg.close().catch(() => {});
  }
}

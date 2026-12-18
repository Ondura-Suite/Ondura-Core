// Noise suppression for the microphone in calls, like Teams' setting
// (Automatic / Off / Low / High). Everything runs on this computer:
//
//   Off   the microphone as it is (echo cancellation stays on)
//   Low   the engine's own suppression of steady noise (fan, hum)
//   Auto  DeepFilterNet3 with a limit of 30 dB, so a little room stays
//   High  DeepFilterNet3 without a limit: keyboard, dog, voices behind
//
// DeepFilterNet runs as WebAssembly in an AudioWorklet (public/denoise,
// built by scripts/denoise-build.sh). Computers that are too slow for it
// (no WebAssembly SIMD, fewer than four cores, or falling behind during a
// call) get RNNoise instead, which needs a fraction of the time. When none
// of that works, Low's suppression is used.

const BASE = "/denoise/";

export type NoiseMode = "auto" | "off" | "low" | "high";
export const NOISE_MODES: NoiseMode[] = ["auto", "off", "low", "high"];

/** Whether the model replaces the engine's own suppression. */
const usesModel = (mode: NoiseMode) => mode === "auto" || mode === "high";

/** The engine's own suppression is on for Low (and stands in when the model can't run). */
export const engineSuppression = (mode: NoiseMode) => mode === "low";

// A computer that fell behind with DeepFilterNet uses RNNoise for a week.
const SLOW_KEY = "ondura.meet.noiseSlow";
const WEEK = 7 * 24 * 3600 * 1000;
function markedSlow() {
  try {
    return Date.now() - Number(localStorage.getItem(SLOW_KEY) ?? 0) < WEEK;
  } catch {
    return false;
  }
}
function markSlow() {
  try {
    localStorage.setItem(SLOW_KEY, String(Date.now()));
  } catch {
    /* only for this call */
  }
}

// WebAssembly SIMD (a tiny module using v128); DeepFilterNet is built with it.
const SIMD = (() => {
  try {
    return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
  } catch {
    return false;
  }
})();
const deepFilterFits = () => SIMD && (navigator.hardwareConcurrency ?? 2) >= 4 && !markedSlow();

async function bytes(file: string) {
  const r = await fetch(BASE + file);
  if (!r.ok) throw new Error(`${file}: ${r.status}`);
  return r.arrayBuffer();
}
// Loaded once, when the first call needs them.
let dfAssets: Promise<{ wasm: ArrayBuffer; module: WebAssembly.Module; model: ArrayBuffer }> | null = null;
const loadDeepFilter = () =>
  (dfAssets ??= Promise.all([bytes("df.wasm"), bytes("df-model.tar.gz")]).then(async ([wasm, model]) => ({ wasm, module: await WebAssembly.compile(wasm), model }))).catch((e) => {
    dfAssets = null;
    throw e;
  });
let rnAssets: Promise<ArrayBuffer> | null = null;
const loadRnnoise = () =>
  (rnAssets ??= bytes(SIMD ? "rnnoise_simd.wasm" : "rnnoise.wasm")).catch((e) => {
    rnAssets = null;
    throw e;
  });

const MONO = { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit" as const };

async function deepFilterNode(ctx: AudioContext, atten: number, trouble: (slow: boolean) => void) {
  const [, a] = await Promise.all([ctx.audioWorklet.addModule(BASE + "df-worklet.js"), loadDeepFilter()]);
  let node: AudioWorkletNode;
  try {
    node = new AudioWorkletNode(ctx, "ondura-deepfilter", { ...MONO, processorOptions: { module: a.module, model: a.model, atten } });
  } catch {
    // Engines that can't hand a compiled module to the worklet get the bytes.
    node = new AudioWorkletNode(ctx, "ondura-deepfilter", { ...MONO, processorOptions: { module: a.wasm, model: a.model, atten } });
  }
  node.port.onmessage = (e: MessageEvent) => {
    if (e.data?.slow) trouble(true);
    else if (e.data?.failed) {
      console.warn("noise suppression:", e.data.failed);
      trouble(false);
    }
  };
  return node;
}

async function rnnoiseNode(ctx: AudioContext) {
  const [, wasmBinary] = await Promise.all([ctx.audioWorklet.addModule(BASE + "rnnoise-worklet.js"), loadRnnoise()]);
  return new AudioWorkletNode(ctx, "@sapphi-red/web-noise-suppressor/rnnoise", { ...MONO, processorOptions: { wasmBinary, maxChannels: 1 } });
}

/**
 * The microphone track to send for `mode`: `raw` itself for Off and Low,
 * otherwise a new track with the noise taken out. Stopping that track stops
 * the microphone too. Falls back to `raw` with the engine's suppression.
 */
export async function cleanMic(raw: MediaStreamTrack, mode: NoiseMode): Promise<MediaStreamTrack> {
  if (!usesModel(mode)) return raw;
  let ctx: AudioContext | null = null;
  try {
    if (typeof AudioWorkletNode === "undefined") throw new Error("no AudioWorklet");
    ctx = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    // A context that stays suspended (no click yet) would send silence.
    if (ctx.state !== "running") await Promise.race([ctx.resume(), new Promise((ok) => setTimeout(ok, 800))]);
    if ((ctx.state as AudioContextState) !== "running") throw new Error("audio context suspended");
    const c = ctx;
    const src = c.createMediaStreamSource(new MediaStream([raw]));
    const dest = c.createMediaStreamDestination();
    let node: AudioNode | null = null;
    const use = (next: AudioNode) => {
      src.disconnect();
      node?.disconnect();
      node = next;
      src.connect(next).connect(dest);
    };
    // DeepFilterNet too slow here or broken: RNNoise from now on, in the same track.
    let switched = false;
    const trouble = (slow: boolean) => {
      if (switched || c.state === "closed") return;
      switched = true;
      if (slow) markSlow();
      void rnnoiseNode(c).then(use, () => {
        src.disconnect();
        node?.disconnect();
        src.connect(dest);
      });
    };
    let first: AudioNode | null = null;
    if (deepFilterFits()) first = await deepFilterNode(c, mode === "high" ? 100 : 30, trouble).catch(() => null);
    use(first ?? (await rnnoiseNode(c)));
    const out = dest.stream.getAudioTracks()[0];
    const stop = out.stop.bind(out);
    out.stop = () => {
      stop();
      raw.stop();
      void c.close().catch(() => {});
    };
    return out;
  } catch (e) {
    console.warn("noise suppression unavailable:", e);
    void ctx?.close().catch(() => {});
    await raw.applyConstraints({ noiseSuppression: true }).catch(() => {});
    return raw;
  }
}

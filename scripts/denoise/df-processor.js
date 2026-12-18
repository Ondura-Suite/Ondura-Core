
// ---------------------------------------------------------------------------
// Ondura Meet: DeepFilterNet3 noise suppression for the microphone, run in an
// AudioWorklet (appended to the wasm-bindgen glue above by
// scripts/denoise-build.sh). The context runs at 48 kHz, the model takes
// frames of 480 samples (10 ms); the browser hands over 128 at a time, so
// input and output are queued. The output starts 480 samples late, which is
// what keeps it from ever running dry.
//
// processorOptions: { module: WebAssembly.Module or the wasm bytes,
//                     model: ArrayBuffer (DeepFilterNet3_onnx.tar.gz),
//                     atten: attenuation limit in dB (100 = no limit) }
// Messages in: { atten } changes the limit. Messages out: { ready },
// { failed: text } (the audio then passes through unchanged) and { slow }
// when this computer can't keep up (more than 70 % of the time spent in the
// model for three seconds in a row).
// ---------------------------------------------------------------------------
if (typeof TextDecoder === "undefined") {
  // Worklets may lack it; the glue only needs it for error texts.
  globalThis.TextDecoder = class { decode(b) { let s = ""; for (const c of b || []) s += String.fromCharCode(c); return s; } };
}
class OnduraDeepFilter extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions || {};
    this.inp = new Float32Array(480 + 128);
    this.inLen = 0;
    this.out = new Float32Array(2 * 480 + 128);
    this.outLen = 480;
    this.busy = 0;
    this.frames = 0;
    this.late = 0;
    this.st = 0;
    this.port.onmessage = (e) => {
      if (this.st && e.data && typeof e.data.atten === "number") wasm_bindgen.df_set_atten_lim(this.st, e.data.atten);
    };
    try {
      wasm_bindgen.initSync(o.module);
      this.st = wasm_bindgen.df_create(new Uint8Array(o.model), typeof o.atten === "number" ? o.atten : 100);
      this.hop = wasm_bindgen.df_get_frame_length(this.st);
      if (this.hop !== 480) throw new Error("unexpected frame length " + this.hop);
      this.port.postMessage({ ready: true });
    } catch (e) {
      this.st = 0;
      this.port.postMessage({ failed: String((e && e.message) || e) });
    }
  }
  process(inputs, outputs) {
    const out = outputs[0] && outputs[0][0];
    const inp = inputs[0] && inputs[0][0];
    if (!out) return true;
    if (!this.st) {
      if (inp) out.set(inp);
      return true;
    }
    const n = out.length;
    if (inp) this.inp.set(inp, this.inLen);
    else this.inp.fill(0, this.inLen, this.inLen + n);
    this.inLen += n;
    while (this.inLen >= 480) {
      const t = Date.now();
      let clean;
      try {
        clean = wasm_bindgen.df_process_frame(this.st, this.inp.subarray(0, 480));
      } catch (e) {
        this.st = 0;
        this.port.postMessage({ failed: String((e && e.message) || e) });
        return true;
      }
      this.busy += Date.now() - t;
      this.out.set(clean, this.outLen);
      this.outLen += 480;
      this.inp.copyWithin(0, 480, this.inLen);
      this.inLen -= 480;
      if (++this.frames === 100) {
        // 100 frames are one second of sound.
        this.late = this.busy > 700 ? this.late + 1 : 0;
        if (this.late === 3) this.port.postMessage({ slow: true });
        this.busy = 0;
        this.frames = 0;
      }
    }
    out.set(this.out.subarray(0, n));
    this.out.copyWithin(0, n, this.outLen);
    this.outLen -= n;
    return true;
  }
}
registerProcessor("ondura-deepfilter", OnduraDeepFilter);

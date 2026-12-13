/**
 * openWakeWord, streaming, in TypeScript.
 *
 * A faithful port of the streaming half of openWakeWord's Python
 * `AudioFeatures` + `Model.predict` (github.com/dscripka/openWakeWord), so the
 * pretrained "hey jarvis" model scores audio here exactly as it does there.
 * Three small ONNX models run back to back on every 80ms of 16kHz audio:
 *
 *   raw PCM --melspectrogram.onnx--> 32-bin mel frames (x/10 + 2)
 *   76 mel frames --embedding_model.onnx--> one 96-d embedding, every 8 frames
 *   16 embeddings --hey_jarvis.onnx--> a score in [0, 1]
 *
 * Nothing here touches the browser. The runtime is passed in, so the same code
 * runs under onnxruntime-web in the page and onnxruntime-node in the tests.
 */

/** The shape of onnxruntime this needs — satisfied by -web and -node alike. */
export type OrtTensor = { data: unknown; dims: readonly number[] }
export type OrtSession = {
  inputNames: readonly string[]
  outputNames: readonly string[]
  run: (feeds: Record<string, OrtTensor>) => Promise<Record<string, OrtTensor>>
}
export type OrtLike = {
  Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => OrtTensor
}

/** openWakeWord's native frame: 80ms at 16kHz. */
export const FRAME = 1280
export const SAMPLE_RATE = 16000

const MEL_BINS = 32
const EMB_WINDOW = 76
const EMB_STEP = 8
const EMB_DIM = 96
const FEATURE_FRAMES = 16
/** Raw samples kept, mel frames kept, embeddings kept — as in the Python. */
const RAW_MAX = SAMPLE_RATE * 10
const MEL_MAX = 10 * 97
const FEAT_MAX = 120
/** The first few scores come from a buffer still full of padding. Python
 *  zeroes the first five; so do we, or a fresh start can fire on nothing. */
const WARMUP = 5

export type OwwSessions = {
  mel: OrtSession
  embedding: OrtSession
  wakeword: OrtSession
}

export class OpenWakeWord {
  private raw = new Float32Array(RAW_MAX)
  private rawLen = 0
  private accumulated = 0
  /** Mel frames, row-major, MEL_BINS wide. Starts as 76 rows of ones. */
  private mel: Float32Array[] = []
  /** Embeddings, newest last. */
  private feats: Float32Array[] = []
  private scored = 0

  private ort: OrtLike
  private s: OwwSessions

  private constructor(ort: OrtLike, sessions: OwwSessions) {
    this.ort = ort
    this.s = sessions
    for (let i = 0; i < EMB_WINDOW; i++) this.mel.push(new Float32Array(MEL_BINS).fill(1))
  }

  static async create(ort: OrtLike, sessions: OwwSessions): Promise<OpenWakeWord> {
    const oww = new OpenWakeWord(ort, sessions)
    // Python primes the feature buffer with the embeddings of ten seconds of
    // silence, so the classifier never sees a half-empty window.
    oww.feats = await oww.embedClip(new Float32Array(SAMPLE_RATE * 10))
    if (oww.feats.length > FEAT_MAX) oww.feats = oww.feats.slice(-FEAT_MAX)
    return oww
  }

  /** Forget everything heard so far, as after a detection. */
  reset() {
    this.scored = 0
  }

  /**
   * Feed one frame of 16kHz audio, as int16-range floats (-32768..32767), and
   * get the wake-word score for it. Frames should be FRAME samples long; other
   * lengths (>= 400) work, exactly as they do in Python.
   */
  async process(pcm: Float32Array): Promise<number> {
    this.pushRaw(pcm)
    this.accumulated += pcm.length
    if (this.accumulated >= FRAME) {
      const n = this.accumulated
      const tail = this.rawTail(n + 160 * 3)
      for (const row of await this.melspec(tail)) this.mel.push(row)
      if (this.mel.length > MEL_MAX) this.mel = this.mel.slice(-MEL_MAX)

      for (let i = Math.floor(n / FRAME) - 1; i >= 0; i--) {
        const end = this.mel.length - EMB_STEP * i
        const start = end - EMB_WINDOW
        if (start < 0) continue
        const win = new Float32Array(EMB_WINDOW * MEL_BINS)
        for (let r = 0; r < EMB_WINDOW; r++) win.set(this.mel[start + r], r * MEL_BINS)
        const [e] = await this.embed(win, 1)
        this.feats.push(e)
      }
      this.accumulated = 0
      if (this.feats.length > FEAT_MAX) this.feats = this.feats.slice(-FEAT_MAX)
    }

    const x = new Float32Array(FEATURE_FRAMES * EMB_DIM)
    const last = this.feats.slice(-FEATURE_FRAMES)
    last.forEach((f, i) => x.set(f, i * EMB_DIM))
    const out = await this.s.wakeword.run({
      [this.s.wakeword.inputNames[0]]: new this.ort.Tensor('float32', x, [1, FEATURE_FRAMES, EMB_DIM]),
    })
    const score = (out[this.s.wakeword.outputNames[0]].data as Float32Array)[0]
    return this.scored++ < WARMUP ? 0 : score
  }

  // -- internals -------------------------------------------------------------

  private pushRaw(pcm: Float32Array) {
    if (pcm.length >= RAW_MAX) {
      this.raw.set(pcm.subarray(pcm.length - RAW_MAX))
      this.rawLen = RAW_MAX
      return
    }
    const overflow = this.rawLen + pcm.length - RAW_MAX
    if (overflow > 0) {
      this.raw.copyWithin(0, overflow, this.rawLen)
      this.rawLen -= overflow
    }
    this.raw.set(pcm, this.rawLen)
    this.rawLen += pcm.length
  }

  private rawTail(n: number): Float32Array {
    const k = Math.min(n, this.rawLen)
    return this.raw.slice(this.rawLen - k, this.rawLen)
  }

  /** Mel frames for a clip, after openWakeWord's x/10 + 2 transform. */
  private async melspec(samples: Float32Array): Promise<Float32Array[]> {
    // Python casts to int16 first; match its truncation so scores line up.
    const x = new Float32Array(samples.length)
    for (let i = 0; i < x.length; i++) {
      const v = Math.max(-32768, Math.min(32767, samples[i]))
      x[i] = v < 0 ? Math.ceil(v) : Math.floor(v)
    }
    const out = await this.s.mel.run({
      [this.s.mel.inputNames[0]]: new this.ort.Tensor('float32', x, [1, x.length]),
    })
    const t = out[this.s.mel.outputNames[0]]
    const data = t.data as Float32Array
    const frames = data.length / MEL_BINS
    const rows: Float32Array[] = []
    for (let f = 0; f < frames; f++) {
      const row = new Float32Array(MEL_BINS)
      for (let b = 0; b < MEL_BINS; b++) row[b] = data[f * MEL_BINS + b] / 10 + 2
      rows.push(row)
    }
    return rows
  }

  /** Embeddings for `batch` stacked 76x32 windows. */
  private async embed(windows: Float32Array, batch: number): Promise<Float32Array[]> {
    const out = await this.s.embedding.run({
      [this.s.embedding.inputNames[0]]: new this.ort.Tensor('float32', windows, [
        batch,
        EMB_WINDOW,
        MEL_BINS,
        1,
      ]),
    })
    const data = out[this.s.embedding.outputNames[0]].data as Float32Array
    const res: Float32Array[] = []
    for (let i = 0; i < batch; i++) res.push(data.slice(i * EMB_DIM, (i + 1) * EMB_DIM))
    return res
  }

  /** Embeddings of a whole clip, windowed every 8 mel frames. */
  private async embedClip(samples: Float32Array): Promise<Float32Array[]> {
    const spec = await this.melspec(samples)
    const starts: number[] = []
    for (let i = 0; i + EMB_WINDOW <= spec.length; i += EMB_STEP) starts.push(i)
    if (!starts.length) return []
    const win = new Float32Array(starts.length * EMB_WINDOW * MEL_BINS)
    starts.forEach((s, w) => {
      for (let r = 0; r < EMB_WINDOW; r++)
        win.set(spec[s + r], (w * EMB_WINDOW + r) * MEL_BINS)
    })
    return this.embed(win, starts.length)
  }
}

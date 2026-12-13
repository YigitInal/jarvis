import * as ort from 'onnxruntime-web/wasm'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import { getMic } from './audio'
import { FRAME, OpenWakeWord, SAMPLE_RATE, type OrtLike, type OrtSession } from './oww'

/**
 * Offline wake word, heard on this machine.
 *
 * The transcript check in voice.ts works, but it only works by streaming every
 * word said in the room to a speech service and reading the text back for his
 * name. This runs an openWakeWord model (a trained "hey arem", or the bundled
 * pretrained "hey jarvis") in the page instead — onnxruntime-web,
 * WebAssembly, three models of ~1MB each served
 * from public/models/openwakeword — so finding his name needs no network, no
 * key and no account.
 *
 * It sits beside the voice loop rather than inside it. The loop keeps its own
 * text-based wake check as the fallback — if this cannot load (an old browser,
 * a missing model file) nothing is lost but the privacy — and the two are
 * debounced against each other by the app, which ignores a wake when it is not
 * dormant.
 */

const MODEL_DIR = `${import.meta.env.BASE_URL}models/openwakeword`
/** One detection per utterance; the model stays hot for a few frames. */
const DEBOUNCE_MS = 1500
/** If inference ever falls this far behind, drop the backlog rather than
 *  waking him up two seconds late. */
const MAX_BACKLOG = 6

export const diag = {
  /** 'loading' | 'running' | 'off' | 'failed' */
  state: 'off',
  error: '',
  /** The wake-word model file in use. */
  model: '',
  /** Score of the latest frame, and the highest since the last detection. */
  score: 0,
  peak: 0,
  detections: 0,
  /** Frames dropped because inference fell behind. */
  dropped: 0,
  /** Milliseconds the last frame took to score. */
  ms: 0,
}

if (typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__wake = diag
}

export type WakeWord = { stop: () => void }

/**
 * Collects mic audio into 1280-sample frames at 16kHz, scaled to the int16
 * range openWakeWord was trained on. Inlined so there is no extra file to
 * serve or to get wrong in a build.
 */
const WORKLET = `
class OwwFramer extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(${FRAME}); this.n = 0 }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (!ch) return true
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i] * 32767
      if (this.n === ${FRAME}) { this.port.postMessage(this.buf); this.buf = new Float32Array(${FRAME}); this.n = 0 }
    }
    return true
  }
}
registerProcessor('oww-framer', OwwFramer)
`

async function loadModels(model: string) {
  ort.env.wasm.wasmPaths = { wasm: wasmUrl }
  // Threads need cross-origin isolation, which the dev server does not set up.
  // These models are tiny; one thread scores a frame in a few milliseconds.
  ort.env.wasm.numThreads = 1
  const open = (name: string) =>
    ort.InferenceSession.create(`${MODEL_DIR}/${name}`, {
      executionProviders: ['wasm'],
    }) as unknown as Promise<OrtSession>
  const [mel, embedding, wakeword] = await Promise.all([
    open('melspectrogram.onnx'),
    open('embedding_model.onnx'),
    open(model),
  ])
  return OpenWakeWord.create(ort as unknown as OrtLike, { mel, embedding, wakeword })
}

/**
 * Start listening for the wake phrase. Resolves once it is live, or with null if
 * it cannot run here — the caller carries on with the transcript check alone.
 */
export async function startWakeWord(opts: {
  threshold: number
  /** File name inside public/models/openwakeword. */
  model: string
  onWake: () => void
}): Promise<WakeWord | null> {
  diag.state = 'loading'
  diag.model = opts.model
  let ctx: AudioContext | null = null
  try {
    const oww = await loadModels(opts.model)
    const stream = await getMic()

    // Ask the browser to resample for us. Chrome and Edge do this for a
    // microphone source; a browser that refuses lands in the catch below.
    ctx = new AudioContext({ sampleRate: SAMPLE_RATE })
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))
    try {
      await ctx.audioWorklet.addModule(url)
    } finally {
      URL.revokeObjectURL(url)
    }
    const source = ctx.createMediaStreamSource(stream)
    const framer = new AudioWorkletNode(ctx, 'oww-framer')
    source.connect(framer)
    void ctx.resume()

    const queue: Float32Array[] = []
    let busy = false
    let stopped = false
    let lastWake = 0

    const drain = async () => {
      if (busy) return
      busy = true
      try {
        while (queue.length && !stopped) {
          if (queue.length > MAX_BACKLOG) {
            diag.dropped += queue.length - 1
            queue.splice(0, queue.length - 1)
          }
          const t0 = performance.now()
          const score = await oww.process(queue.shift()!)
          diag.ms = Math.round(performance.now() - t0)
          diag.score = score
          if (score > diag.peak) diag.peak = score
          if (score >= opts.threshold && Date.now() - lastWake > DEBOUNCE_MS) {
            lastWake = Date.now()
            diag.detections++
            diag.peak = 0
            oww.reset()
            opts.onWake()
          }
        }
      } catch (err) {
        diag.state = 'failed'
        diag.error = String(err)
        stopped = true
        console.warn('[jarvis] offline wake word stopped:', err)
      } finally {
        busy = false
      }
    }

    framer.port.onmessage = (e: MessageEvent<Float32Array>) => {
      if (stopped) return
      queue.push(e.data)
      void drain()
    }

    diag.state = 'running'
    diag.error = ''
    const live = ctx
    return {
      stop: () => {
        stopped = true
        diag.state = 'off'
        framer.port.onmessage = null
        source.disconnect()
        framer.disconnect()
        void live.close()
      },
    }
  } catch (err) {
    diag.state = 'failed'
    diag.error = String(err)
    void ctx?.close()
    console.warn(
      '[jarvis] offline wake word unavailable — falling back to speech recognition:',
      err,
    )
    return null
  }
}

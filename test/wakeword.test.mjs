import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import * as ort from 'onnxruntime-web'
import { OpenWakeWord, FRAME } from '../src/lib/oww.ts'

// The offline "hey jarvis" detector, run on the same models the page serves.
// There is no recording of anyone saying his name in the repo, so this checks
// the other half: the pipeline loads, scores every frame, and stays quiet on
// silence and noise. (Its scores were checked frame-for-frame against the
// Python openWakeWord package when it was written.)

const dir = fileURLToPath(new URL('../public/models/openwakeword/', import.meta.url))
const load = (f) => ort.InferenceSession.create(dir + f)

const make = async () =>
  OpenWakeWord.create(ort, {
    mel: await load('melspectrogram.onnx'),
    embedding: await load('embedding_model.onnx'),
    wakeword: await load('hey_jarvis_v0.1.onnx'),
  })

test('hey jarvis stays quiet on silence and noise', async () => {
  const oww = await make()
  let seed = 7
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) * 2 - 1
  let peak = 0
  // ~5 seconds of silence, then ~5 seconds of moderate white noise.
  for (let i = 0; i < 125; i++) {
    const frame = new Float32Array(FRAME)
    if (i >= 62) for (let j = 0; j < FRAME; j++) frame[j] = rand() * 3000
    const score = await oww.process(frame)
    assert.ok(score >= 0 && score <= 1, `score ${score} out of range`)
    peak = Math.max(peak, score)
  }
  assert.ok(peak < 0.5, `false wake on silence/noise (peak ${peak})`)
})

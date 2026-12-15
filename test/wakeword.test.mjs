import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as ort from 'onnxruntime-web'
import { OpenWakeWord, FRAME } from '../src/lib/oww.ts'

// The offline wake-word detector, run on the same models the page serves.
// Each model must load, score every frame, and stay quiet on silence and noise.
// (The pipeline's scores were checked frame-for-frame against the Python
// openWakeWord package when it was written.) For "hey arem" there is also a
// held-out synthetic clip from its training run (tools/wakeword) that it must
// wake on.

const dir = fileURLToPath(new URL('../public/models/openwakeword/', import.meta.url))
const load = (f) => ort.InferenceSession.create(dir + f)

const make = async (model) =>
  OpenWakeWord.create(ort, {
    mel: await load('melspectrogram.onnx'),
    embedding: await load('embedding_model.onnx'),
    wakeword: await load(model),
  })

/** Highest score over a run of 16kHz int16-range samples, a frame at a time. */
const peakOf = async (oww, samples) => {
  let peak = 0
  for (let i = 0; i + FRAME <= samples.length; i += FRAME) {
    const score = await oww.process(samples.subarray(i, i + FRAME))
    assert.ok(score >= 0 && score <= 1, `score ${score} out of range`)
    peak = Math.max(peak, score)
  }
  return peak
}

const silenceThenNoise = () => {
  let seed = 7
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) * 2 - 1
  // ~5 seconds of silence, then ~5 seconds of moderate white noise.
  const s = new Float32Array(125 * FRAME)
  for (let j = 62 * FRAME; j < s.length; j++) s[j] = rand() * 3000
  return s
}

for (const model of ['hey_jarvis_v0.1.onnx', 'hey_arem.onnx']) {
  test(`${model} stays quiet on silence and noise`, async () => {
    const peak = await peakOf(await make(model), silenceThenNoise())
    assert.ok(peak < 0.5, `false wake on silence/noise (peak ${peak})`)
  })
}

test('hey_arem.onnx wakes on "hey arem"', async () => {
  // 16-bit mono 16kHz WAV: skip the 44-byte header.
  const wav = readFileSync(new URL('./fixtures/hey-arem.wav', import.meta.url))
  const pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length))
  const peak = await peakOf(await make('hey_arem.onnx'), Float32Array.from(pcm))
  assert.ok(peak >= 0.7, `missed "hey arem" (peak ${peak})`)
})

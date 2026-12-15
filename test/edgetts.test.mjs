import { test } from 'node:test'
import assert from 'node:assert/strict'
import { edgeRate, edgeVoiceFor, escapeSsml, speechSpan } from '../bridge/edgetts.mjs'

test('edge voice follows the language unless overridden', () => {
  assert.equal(edgeVoiceFor('tr', ''), 'tr-TR-AhmetNeural')
  assert.equal(edgeVoiceFor('sl', undefined), 'sl-SI-RokNeural')
  assert.equal(edgeVoiceFor('xx', undefined), 'en-GB-RyanNeural')
  assert.equal(edgeVoiceFor('tr', ' tr-TR-EmelNeural '), 'tr-TR-EmelNeural')
})

test('edge rate accepts percentages and clamps them', () => {
  assert.equal(edgeRate(undefined), '+0%')
  assert.equal(edgeRate('10'), '+10%')
  assert.equal(edgeRate('+15%'), '+15%')
  assert.equal(edgeRate('-5%'), '-5%')
  assert.equal(edgeRate('-90%'), '-50%')
  assert.equal(edgeRate('fast'), '+0%')
})

test('text is escaped before it goes into SSML', () => {
  assert.equal(
    escapeSsml(`Tom & Jerry <b>"çok" 'iyi'</b>`),
    'Tom &amp; Jerry &lt;b&gt;&quot;çok&quot; &apos;iyi&apos;&lt;/b&gt;',
  )
})

test('speech span comes from the boundary metadata, in milliseconds', () => {
  const chunk = (type, offset, duration) =>
    JSON.stringify({ Metadata: [{ Type: type, Data: { Offset: offset, Duration: duration } }] })
  assert.deepEqual(
    speechSpan([chunk('SentenceBoundary', 1_000_000, 15_000_000), chunk('SessionEnd', 0, 0)]),
    { startMs: 100, endMs: 1600 },
  )
  assert.deepEqual(
    speechSpan([chunk('WordBoundary', 500_000, 2_000_000), chunk('WordBoundary', 3_000_000, 4_000_000)]),
    { startMs: 50, endMs: 700 },
  )
  assert.equal(speechSpan([]), null)
  assert.equal(speechSpan(['not json']), null)
})

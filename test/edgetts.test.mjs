import { test } from 'node:test'
import assert from 'node:assert/strict'
import { edgeRate, edgeVoiceFor, escapeSsml } from '../bridge/edgetts.mjs'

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

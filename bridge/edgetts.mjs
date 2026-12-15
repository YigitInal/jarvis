/**
 * Free neural voice: Microsoft's Edge "Read aloud" service.
 *
 * The same neural voices Edge uses for Read Aloud (Ahmet and Emel for Turkish,
 * Ryan for British English, Rok and Petra for Slovenian) are reachable without
 * an account or key. They sound far more natural than the voice the browser's
 * speechSynthesis picks, and unlike that voice they sound the same in every
 * browser and on every machine.
 *
 * The bridge makes the call, the browser gets an MP3 back through /tts and
 * plays it through the same path as the ElevenLabs voice, so barge-in, the
 * visualiser and the fallback to the system voice all keep working.
 *
 * This is not an official API. If Microsoft changes it, synthesis fails, /tts
 * answers with an error and the app quietly falls back to the browser voice.
 */
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts'

/** A sensible voice per language, used unless JARVIS_EDGE_VOICE names one. */
const DEFAULT_VOICES = {
  tr: 'tr-TR-AhmetNeural',
  en: 'en-GB-RyanNeural',
  sl: 'sl-SI-RokNeural',
  de: 'de-DE-ConradNeural',
  fr: 'fr-FR-HenriNeural',
  es: 'es-ES-AlvaroNeural',
  it: 'it-IT-DiegoNeural',
}

/** The voice to use for a language code like "tr". */
export function edgeVoiceFor(lang, override = process.env.JARVIS_EDGE_VOICE) {
  const chosen = override?.trim()
  if (chosen) return chosen
  return DEFAULT_VOICES[lang] ?? DEFAULT_VOICES.en
}

/**
 * Speaking rate as SSML wants it, from JARVIS_EDGE_RATE. Accepts "+10%",
 * "-5%" or a bare number like "10" (read as percent). Anything else is ignored.
 */
export function edgeRate(raw = process.env.JARVIS_EDGE_RATE) {
  const s = String(raw ?? '').trim()
  if (!s) return '+0%'
  const m = /^([+-]?\d{1,3})%?$/.exec(s)
  if (!m) return '+0%'
  const n = Math.max(-50, Math.min(100, Number(m[1])))
  return `${n >= 0 ? '+' : ''}${n}%`
}

/** The text goes inside an SSML document, so markup characters must not. */
export function escapeSsml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

const TIMEOUT_MS = 10_000

/**
 * One connection, kept open between sentences.
 *
 * Opening a fresh WebSocket per sentence cost a TLS handshake and a token
 * exchange every time, a few hundred milliseconds before the first byte of
 * each line, and most noticeably before the first line of an answer.
 * setMetadata is a no-op while the socket is open and reconnects when the
 * service has closed it, so calling it before every sentence is cheap.
 */
let shared = null

function client() {
  if (!shared) {
    shared = new MsEdgeTTS({
      connectionTimeoutMs: TIMEOUT_MS,
      synthesisTimeoutMs: TIMEOUT_MS,
    })
  }
  return shared
}

/** Drop the shared connection after a failure, so the next sentence starts
 *  from a clean one. */
function reset() {
  const old = shared
  shared = null
  try {
    old?.close()
  } catch {
    /* already closed */
  }
}

/**
 * Open the connection ahead of the first sentence, so the first answer does
 * not pay for it. Failures are ignored: the first real sentence retries.
 */
export async function warmEdge(voice) {
  try {
    await client().setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3, METADATA)
  } catch {
    reset()
  }
}

/** Ask for sentence timings alongside the audio; see speechSpan. */
const METADATA = { sentenceBoundaryEnabled: true }

/**
 * Where the speech actually is inside a clip, in milliseconds, from the
 * service's boundary metadata: `{ startMs, endMs }`, or null if it sent none.
 *
 * Every clip carries silence before and after the words. Played back to back,
 * one sentence per clip, those add up to a long pause at every full stop, far
 * longer than a person leaves. Knowing where the words are lets the player skip
 * the lead-in and move on as soon as the last word ends.
 */
export function speechSpan(metadataChunks) {
  let start = Infinity
  let end = 0
  for (const chunk of metadataChunks) {
    let parsed
    try {
      parsed = JSON.parse(String(chunk))
    } catch {
      continue
    }
    for (const m of parsed?.Metadata ?? []) {
      const offset = Number(m?.Data?.Offset)
      const duration = Number(m?.Data?.Duration)
      if (!Number.isFinite(offset) || !Number.isFinite(duration)) continue
      if (m.Type !== 'SentenceBoundary' && m.Type !== 'WordBoundary') continue
      start = Math.min(start, offset)
      end = Math.max(end, offset + duration)
    }
  }
  if (!(end > 0) || !Number.isFinite(start) || end <= start) return null
  // Offsets are in 100-nanosecond ticks.
  return { startMs: Math.round(start / 10_000), endMs: Math.round(end / 10_000) }
}

/**
 * Synthesise one sentence. Resolves with `{ audio, span }`: the MP3 bytes and,
 * when the service reported it, where the speech sits inside them.
 */
export async function synthesiseEdge(text, { voice, rate = '+0%' } = {}) {
  const tts = client()
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3, METADATA)
    const { audioStream, metadataStream } = tts.toStream(escapeSsml(text), { rate })
    const meta = []
    metadataStream?.on('data', (chunk) => meta.push(chunk))
    metadataStream?.on('error', () => {})
    const chunks = []
    const timer = setTimeout(
      () => audioStream.destroy(new Error('edge tts timed out')),
      TIMEOUT_MS,
    )
    try {
      for await (const chunk of audioStream) chunks.push(Buffer.from(chunk))
    } finally {
      clearTimeout(timer)
    }
    const audio = Buffer.concat(chunks)
    if (!audio.length) throw new Error('edge tts returned no audio')
    return { audio, span: speechSpan(meta) }
  } catch (err) {
    if (shared === tts) reset()
    throw err
  }
}

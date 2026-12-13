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
 * Synthesise one sentence and resolve with the MP3 bytes.
 *
 * A fresh connection per sentence keeps this simple and makes concurrent
 * sentences safe; the speaker only ever asks one sentence ahead, so the extra
 * handshake is hidden behind the sentence already playing.
 */
export async function synthesiseEdge(text, { voice, rate = '+0%' } = {}) {
  const tts = new MsEdgeTTS({
    connectionTimeoutMs: TIMEOUT_MS,
    synthesisTimeoutMs: TIMEOUT_MS,
  })
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
    const { audioStream } = tts.toStream(escapeSsml(text), { rate })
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
    return audio
  } finally {
    try {
      tts.close()
    } catch {
      /* already closed */
    }
  }
}

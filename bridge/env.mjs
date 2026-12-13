/**
 * Read bridge settings from .env.local (and .env) in the project folder.
 *
 * Without this the JARVIS_* settings could only come from the shell, so a
 * setting like JARVIS_TTS=chatterbox had to be typed again before every
 * `npm start`. Imported first by server.mjs so the values are in place before
 * anything reads them. A variable already set in the shell wins over the file.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

for (const name of ['.env.local', '.env']) {
  const file = join(root, name)
  if (!existsSync(file) || typeof process.loadEnvFile !== 'function') continue
  try {
    process.loadEnvFile(file)
  } catch (err) {
    console.warn(`[jarvis] could not read ${name}: ${err.message}`)
    continue
  }
}

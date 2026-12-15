import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { compileSteps, describeSteps, runSteps, screenshot } from './desktop.mjs'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve as resolvePath } from 'node:path'

/**
 * AREM's hands on the computer: open an app, find a file and open it, set a
 * reminder.
 *
 * Every action is two steps, and the second one is decided here, not by the
 * model. A tool like `open_app` only PREPARES the action and tells the model to
 * ask "Not Defteri'ni açayım mı?". The action runs when `confirm` is called —
 * and `confirm` refuses unless the person has actually spoken since the
 * question and what they said was a yes. The bridge sees every utterance on its
 * way in, so a web page or a file the model has just read cannot fake one, and
 * a model that skips the question gets nothing done.
 *
 * Finding files and listing reminders change nothing, so they run without
 * asking.
 *
 * That gate is why these tools are on even without --writes: --writes lets the
 * agent act without asking anyone, while these never act without a yes.
 */

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** Lower case, Turkish-aware, with the dots and cedillas folded away so "Not
 *  Defteri", "not defteri" and "NOT DEFTERİ" all compare equal. */
export function fold(s) {
  return String(s ?? '')
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

const YES = new Set([
  'evet', 'tamam', 'olur', 'tabii', 'tabi', 'elbette', 'kesinlikle', 'onayliyorum',
  'onay', 'peki', 'ac', 'yap', 'kur', 'ayarla', 'baslat', 'calistir', 'sil', 'goster',
  'aynen', 'dogru', 'hadi', 'lutfen', 'he', 'hi hi', 'ok', 'okey',
  'yes', 'yeah', 'yep', 'sure', 'okay', 'please', 'go', 'confirm', 'do it',
])
const NO = new Set([
  'hayir', 'yok', 'olmaz', 'iptal', 'vazgec', 'vazgectim', 'dur', 'istemiyorum',
  'yapma', 'acma', 'kurma', 'silme', 'bekle', 'no', 'nope', 'cancel', 'stop', 'dont',
])

/**
 * Whether an utterance is a yes. A no anywhere wins over a yes ("evet, hayır
 * dur" is a no), and "iptal et" only counts as yes when the action being
 * confirmed is itself a cancellation.
 */
export function isYes(text, { cancelling = false } = {}) {
  const words = fold(text).split(' ').filter(Boolean)
  if (!words.length) return false
  const phrase = (i) => (i + 1 < words.length ? `${words[i]} ${words[i + 1]}` : '')
  let yes = false
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    const two = phrase(i)
    if (two === 'iptal et') {
      if (cancelling) yes = true
      else return false
      i++
      continue
    }
    if (two === 'do it' || two === 'hi hi') { yes = true; i++; continue }
    if (two === 'don t') return false
    if (NO.has(w)) return false
    if (YES.has(w)) yes = true
  }
  return yes
}

// ---------------------------------------------------------------------------
// Apps
// ---------------------------------------------------------------------------

/**
 * Names people say, for apps every Windows machine has. Anything else is
 * looked up in the Start menu's own list (Get-StartApps), which covers both
 * ordinary programs and Store apps like Spotify and WhatsApp.
 */
const WINDOWS_BUILTINS = [
  { label: 'Not Defteri', names: ['not defteri', 'notepad'], exe: 'notepad.exe' },
  { label: 'Hesap Makinesi', names: ['hesap makinesi', 'hesap makinasi', 'calculator', 'hesap'], exe: 'calc.exe' },
  { label: 'Paint', names: ['paint', 'boya'], exe: 'mspaint.exe' },
  { label: 'Dosya Gezgini', names: ['dosya gezgini', 'gezgin', 'explorer', 'dosyalar', 'bilgisayarim', 'bu bilgisayar'], exe: 'explorer.exe' },
  { label: 'Ayarlar', names: ['ayarlar', 'settings', 'windows ayarlari'], uri: 'ms-settings:' },
  { label: 'Görev Yöneticisi', names: ['gorev yoneticisi', 'task manager'], exe: 'taskmgr.exe' },
  { label: 'Terminal', names: ['terminal', 'windows terminal'], exe: 'wt.exe' },
  { label: 'Ekran Alıntısı Aracı', names: ['ekran alintisi', 'ekran goruntusu', 'snipping tool'], uri: 'ms-screenclip:' },
  { label: 'Takvim', names: ['takvim', 'calendar'], uri: 'outlookcal:' },
  { label: 'Hava Durumu', names: ['hava durumu', 'weather'], uri: 'bingweather:' },
  { label: 'Microsoft Edge', names: ['edge', 'microsoft edge', 'tarayici'], uri: 'microsoft-edge:' },
]

/** The Start menu's app list, read once and cached. */
let startApps = null
function readStartApps() {
  if (startApps) return startApps
  startApps = new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([])
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command',
        '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | ConvertTo-Json -Compress'],
      { windowsHide: true, timeout: 15_000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          console.warn('[jarvis] could not read the Start menu app list:', err.message)
          startApps = null
          return resolve([])
        }
        try {
          const raw = JSON.parse(stdout || '[]')
          const list = (Array.isArray(raw) ? raw : [raw])
            .filter((a) => a && a.Name && a.AppID)
            // Uninstallers, help files and readmes are in the Start menu too.
            .filter((a) => !/uninstall|kald[ıi]r|readme|help|yard[ıi]m/i.test(a.Name))
            .map((a) => ({ label: String(a.Name), names: [String(a.Name)], appId: String(a.AppID) }))
          resolve(list)
        } catch {
          resolve([])
        }
      },
    )
  })
  return startApps
}

/** Warm the app list at startup so the first "Spotify'ı aç" isn't slow. */
export function warmApps() {
  void readStartApps()
}

/**
 * Score how well `query` names `entry`. 0 means not at all.
 * exact > starts with > all words present.
 */
function score(query, entry) {
  const q = fold(query)
  if (!q) return 0
  let best = 0
  for (const n of entry.names) {
    const f = fold(n)
    if (!f) continue
    if (f === q) best = Math.max(best, 100)
    else if (f.startsWith(q + ' ') || q.startsWith(f + ' ')) best = Math.max(best, 70)
    else if (f.startsWith(q) || (q.startsWith(f) && f.length >= 4)) best = Math.max(best, 60)
    else {
      // Word by word, letting a Turkish ending hang off either side:
      // "not defterini" names "not defteri", "spoti" names "spotify".
      const fw = f.split(' ')
      const near = (w, x) => w === x || (w.length >= 3 && x.startsWith(w)) || (x.length >= 3 && w.startsWith(x))
      const qw = q.split(' ')
      if (qw.every((w) => fw.some((x) => near(w, x)))) best = Math.max(best, 40)
    }
  }
  return best
}

/**
 * Turkish suffixes people attach when talking: "Spotify'ı", "Word'ü",
 * "Chrome'u". The apostrophe usually survives speech-to-text; drop what
 * follows it.
 */
const stripSuffix = (name) => String(name ?? '').replace(/['’`][\p{L}]+$/u, '').trim()

/**
 * Find apps matching a spoken name. Returns the best matches, best first;
 * one clear winner means a single entry.
 */
export async function findApps(name, { catalog } = {}) {
  const wanted = stripSuffix(name)
  const list = catalog ?? [...(process.platform === 'win32' ? WINDOWS_BUILTINS : []), ...(await readStartApps())]
  const scored = list
    .map((e) => ({ e, s: score(wanted, e) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
  if (!scored.length) return []
  const top = scored[0].s
  const best = scored.filter((x) => x.s === top).map((x) => x.e)
  // One label can be listed twice (builtin + Start menu): keep the first.
  const seen = new Set()
  return best.filter((e) => (seen.has(fold(e.label)) ? false : seen.add(fold(e.label)))).slice(0, 5)
}

/** Start something without waiting for it and without a console window. */
function detach(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(cmd, args, { detached: true, stdio: 'ignore', ...opts })
    } catch (err) {
      return reject(err)
    }
    child.once('error', reject)
    // explorer.exe exits 1 even on success, so only a spawn error counts.
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

/** Open an app entry from findApps. */
export function launchApp(entry) {
  if (process.platform === 'win32') {
    if (entry.exe) return detach(entry.exe, [])
    if (entry.uri) return detach('explorer.exe', [entry.uri])
    if (entry.appId) return detach('explorer.exe', [`shell:AppsFolder\\${entry.appId}`])
  }
  if (process.platform === 'darwin') return detach('open', ['-a', entry.label])
  return Promise.reject(new Error('Uygulama açma şimdilik yalnızca Windows ve macOS’ta çalışıyor.'))
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/**
 * Where to look: the person's own folders, not the whole disk. Folder names on
 * disk stay English on a Turkish Windows ("Documents" shows as "Belgeler").
 * JARVIS_SEARCH_ROOTS (comma separated) replaces the list.
 */
export function searchRoots(env = process.env) {
  if (env.JARVIS_SEARCH_ROOTS) {
    return env.JARVIS_SEARCH_ROOTS.split(',').map((s) => s.trim()).filter(Boolean).map((p) => resolvePath(p))
  }
  const home = homedir()
  const names = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos']
  const roots = names.map((n) => join(home, n))
  for (const od of [env.OneDrive, env.OneDriveConsumer]) {
    if (od) roots.push(...['Desktop', 'Documents', 'Pictures', 'Masaüstü', 'Belgeler', 'Resimler'].map((n) => join(od, n)))
  }
  return [...new Set(roots)].filter((p) => existsSync(p))
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'appdata', '$recycle.bin', '__pycache__', '.venv', 'venv', '.cache'])

const KINDS = {
  document: /\.(pdf|docx?|odt|rtf|txt|md|xlsx?|ods|csv|pptx?|odp|pages|numbers|key)$/i,
  image: /\.(jpe?g|png|gif|webp|heic|bmp|tiff?|svg|raw|cr2|nef)$/i,
  music: /\.(mp3|m4a|flac|wav|ogg|aac|wma|opus)$/i,
  video: /\.(mp4|mkv|mov|avi|wmv|webm|m4v)$/i,
}

/**
 * Walk the roots for names containing every word of the query. Bounded in
 * depth, entries and time, so a huge Downloads folder can't hang a turn.
 */
export async function findFiles(query, { roots = searchRoots(), kind = 'any', limit = 8, maxDepth = 7, maxEntries = 60_000, timeoutMs = 8_000 } = {}) {
  const words = fold(stripSuffix(query)).split(' ').filter(Boolean)
  if (!words.length) return { matches: [], truncated: false }
  const kindRe = KINDS[kind]
  const deadline = Date.now() + timeoutMs
  const matches = []
  let seen = 0
  let truncated = false

  const queue = roots.map((p) => ({ p, d: 0 }))
  while (queue.length) {
    if (seen > maxEntries || Date.now() > deadline) { truncated = true; break }
    const { p, d } = queue.shift()
    let entries
    try {
      entries = await readdir(p, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      seen++
      const name = ent.name
      if (name.startsWith('.') || name.startsWith('~$')) continue
      const full = join(p, name)
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(name.toLowerCase())) continue
        if (d + 1 <= maxDepth) queue.push({ p: full, d: d + 1 })
        const f = fold(name)
        if (kind === 'any' && words.every((w) => f.includes(w))) matches.push({ path: full, folder: true })
        continue
      }
      if (!ent.isFile()) continue
      if (kindRe && !kindRe.test(name)) continue
      const f = fold(name)
      if (words.every((w) => f.includes(w))) matches.push({ path: full, folder: false })
    }
  }

  // Newest first: "the report" usually means the one from this week.
  const withTimes = await Promise.all(
    matches.slice(0, 400).map(async (m) => {
      try {
        const s = await stat(m.path)
        return { ...m, mtime: s.mtimeMs, size: s.size }
      } catch {
        return null
      }
    }),
  )
  const sorted = withTimes.filter(Boolean).sort((a, b) => b.mtime - a.mtime)
  return { matches: sorted.slice(0, limit), total: matches.length, truncated }
}

/** Opening any of these runs code, not a document. Never offered. */
const RUNNABLE = /\.(exe|msi|msp|bat|cmd|com|ps1|psm1|psd1|vbs|vbe|js|jse|mjs|wsf|wsh|scr|pif|lnk|url|reg|hta|cpl|msc|jar|appref-ms|scf|inf|dll|sys|sh|py|pyw|pl|rb|application|gadget|settingcontent-ms|library-ms|search-ms|appx|msix|appxbundle|msixbundle|iso|img|vhdx?)$/i

export function isRunnable(path) {
  return RUNNABLE.test(path)
}

/** Open a file with its default app, or show it in its folder. */
export function openPath(path, { reveal = false } = {}) {
  if (process.platform === 'win32') {
    // A Windows path can't contain a double quote, so verbatim is safe here.
    if (reveal) return detach('explorer.exe', [`/select,"${path}"`], { windowsVerbatimArguments: true })
    return detach('explorer.exe', [path])
  }
  if (process.platform === 'darwin') return detach('open', reveal ? ['-R', path] : [path])
  return detach('xdg-open', [reveal ? dirname(path) : path])
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

/**
 * Reminders live in a small JSON file in AREM's workspace so they survive a
 * restart. The bridge checks it every few seconds and hands due ones to the
 * browser, which says them out loud. If no browser is open at that moment the
 * reminder waits and is said as soon as one connects.
 */
export function reminderStore(file) {
  let items = null
  const load = async () => {
    if (items) return items
    try {
      items = JSON.parse(await readFile(file, 'utf8'))
      if (!Array.isArray(items)) items = []
    } catch {
      items = []
    }
    return items
  }
  const save = async () => {
    await mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    await writeFile(tmp, JSON.stringify(items, null, 2))
    await rename(tmp, file)
  }
  return {
    async list() {
      return (await load()).filter((r) => !r.done).sort((a, b) => a.due - b.due)
    },
    async add(text, due) {
      await load()
      const id = (items.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1).toString()
      const r = { id, text, due, done: false }
      items.push(r)
      await save()
      return r
    },
    async cancel(id) {
      await load()
      const r = items.find((x) => x.id === String(id) && !x.done)
      if (!r) return null
      items = items.filter((x) => x !== r)
      await save()
      return r
    },
    /** Due, undelivered reminders; marked done once handed over. */
    async takeDue(now = Date.now()) {
      await load()
      const due = items.filter((r) => !r.done && r.due <= now)
      if (!due.length) return []
      for (const r of due) r.done = true
      // Keep the file from growing for ever: drop what was said over a day ago.
      items = items.filter((r) => !r.done || r.due > now - 86_400_000)
      await save()
      return due
    },
  }
}

/**
 * When a reminder is due, from what the model passes: minutes from now, or a
 * clock time ("17:30"), optionally with a date ("2026-12-16"). A bare clock
 * time already past today means tomorrow.
 */
export function dueTime({ in_minutes, at, date }, now = new Date()) {
  const mins = Number(in_minutes)
  if (in_minutes != null && in_minutes !== '' && Number.isFinite(mins) && mins > 0) {
    return now.getTime() + Math.round(mins * 60_000)
  }
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(String(at ?? '').trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return null
  const d = new Date(now)
  if (date) {
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date).trim())
    if (!dm) return null
    d.setFullYear(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]))
  }
  d.setHours(h, min, 0, 0)
  if (!date && d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1)
  return d.getTime()
}

/** "bugün 17:30", "yarın 09:00", "16 Aralık 09:00". */
export function sayWhen(ms, now = new Date()) {
  const d = new Date(ms)
  const time = d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(d) - day(now)) / 86_400_000)
  if (diff === 0) return `bugün ${time}`
  if (diff === 1) return `yarın ${time}`
  return `${d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' })} ${time}`
}

// ---------------------------------------------------------------------------
// The confirmation gate
// ---------------------------------------------------------------------------

const PENDING_TTL_MS = 2 * 60_000

/**
 * One per connection. `heard(text)` is called by the bridge for every
 * utterance before the model sees it; `prepare` records an action and the
 * utterance count at that moment; `confirm` runs it only if a later utterance
 * was a yes.
 */
export function confirmGate({ now = () => Date.now() } = {}) {
  let spoken = 0
  let lastText = ''
  let pending = null
  return {
    heard(text) {
      spoken++
      lastText = String(text ?? '')
    },
    prepare(action) {
      pending = { ...action, at: spoken, expires: now() + PENDING_TTL_MS }
      return pending
    },
    pending: () => pending,
    clear() {
      pending = null
    },
    /** { ok, action } or { ok: false, reason } — reason is for the model. */
    check() {
      if (!pending) return { ok: false, reason: 'Onay bekleyen bir işlem yok. Önce işlemi hazırla.' }
      if (now() > pending.expires) {
        pending = null
        return { ok: false, reason: 'Onay süresi doldu. Kullanıcı isterse işlemi baştan hazırla.' }
      }
      if (spoken <= pending.at) {
        return {
          ok: false,
          reason:
            'Kullanıcı henüz cevap vermedi. Ona tek bir kısa soruyla sor ve turu bitir; ' +
            'onaylarsa bir sonraki turda confirm çağır.',
        }
      }
      if (!isYes(lastText, { cancelling: pending.kind === 'cancel_reminder' })) {
        pending = null
        return { ok: false, reason: `Kullanıcının son cevabı bir onay değildi ("${lastText.slice(0, 60)}"). İşlem iptal edildi; "Peki" de ve bırak.` }
      }
      const action = pending
      pending = null
      return { ok: true, action }
    },
  }
}

// ---------------------------------------------------------------------------
// The MCP server
// ---------------------------------------------------------------------------

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const text = (t) => ({ content: [{ type: 'text', text: t }] })
const fail = (t) => ({ isError: true, content: [{ type: 'text', text: t }] })

/**
 * @param {object} o
 * @param {ReturnType<typeof confirmGate>} o.gate
 * @param {ReturnType<typeof reminderStore>} o.reminders
 * @param {(blade: object) => void} o.showBlade
 * @param {object} [o.ops] injectable side effects, for tests
 */
export function pcTools({ gate, reminders, showBlade, ops = {} }) {
  const doLaunch = ops.launchApp ?? launchApp
  const doOpen = ops.openPath ?? openPath
  const doFindApps = ops.findApps ?? findApps
  const doFindFiles = ops.findFiles ?? findFiles
  const doShot = ops.screenshot ?? screenshot
  const doSteps = ops.runSteps ?? runSteps

  /** The last screen_look: its size and scale, so a plan's coordinates mean something. */
  let shot = null

  /** Paths find_files has shown this session, by number. open_file takes only these. */
  let found = []

  const card = (title, body, accent) =>
    showBlade({
      id: `pc-${Date.now().toString(36)}`,
      title,
      kind: 'markup',
      html: `<div class="hud-note${accent ? ' hud-hot' : ''}">${body}</div>`,
      size: 'compact',
      hold: 'turn',
    })

  const ask = (action, question) => {
    gate.prepare(action)
    card('ONAY BEKLENİYOR', `${esc(action.summary)}<br><span class="hud-dim">“evet” ya da “hayır” deyin</span>`, true)
    return text(
      `Hazır ama henüz YAPILMADI. Kullanıcıya şunu sor ve turu bitir: "${question}" ` +
        'Bir sonraki cevabı evetse confirm çağır; hayırsa "Peki" de. confirm’i bu turda çağırma.',
    )
  }

  const run = {
    async open_app(a) {
      await doLaunch(a.entry)
      return `${a.entry.label} açıldı.`
    },
    async open_file(a) {
      await doOpen(a.path, { reveal: a.reveal })
      return a.reveal ? `${basename(a.path)} klasöründe gösterildi.` : `${basename(a.path)} açıldı.`
    },
    async set_reminder(a) {
      const r = await reminders.add(a.text, a.due)
      return `Hatırlatıcı kuruldu (${sayWhen(r.due)}).`
    },
    async screen_act(a) {
      await doSteps(a.steps)
      // Let the screen settle, then show the model what happened so it can
      // tell the person — and plan the next step from a fresh picture.
      await new Promise((r) => setTimeout(r, 700))
      try {
        const s = await doShot()
        shot = { width: s.width, height: s.height, scale: s.scale, at: Date.now() }
        return { text: 'Yapıldı. Ekranın şimdiki hali:', image: s }
      } catch {
        shot = null
        return 'Yapıldı.'
      }
    },
    async cancel_reminder(a) {
      const r = await reminders.cancel(a.id)
      return r ? `"${r.text}" hatırlatıcısı silindi.` : 'Bu hatırlatıcı zaten yok.'
    },
  }

  return [
    tool(
      'open_app',
      'Prepare to open an app on the user’s computer ("Not Defteri’ni aç", "Spotify’ı aç"). ' +
        'Does NOT open it: you must ask the user and call confirm after they say yes. ' +
        'Pass the app name as they said it, without Turkish suffixes if you can.',
      { name: z.string().describe('App name, e.g. "not defteri", "Spotify", "Word".') },
      async ({ name }) => {
        const hits = await doFindApps(name)
        if (!hits.length) return fail(`"${name}" adında bir uygulama bulunamadı. Kullanıcıya tam adını sor.`)
        if (hits.length > 1) {
          return fail(`Birden fazla uygulama uyuyor: ${hits.map((h) => h.label).join(', ')}. Hangisini istediğini sor.`)
        }
        const entry = hits[0]
        return ask({ kind: 'open_app', entry, summary: `${entry.label} açılacak` }, `${entry.label}’i açayım mı?`)
      },
    ),
    tool(
      'find_files',
      'Search the user’s own folders (Desktop, Documents, Downloads, Pictures, Music, Videos, OneDrive) ' +
        'for files or folders whose NAME contains every word of the query. Changes nothing; no confirmation needed. ' +
        'Results are numbered; open_file takes those numbers. Do not read paths aloud.',
      {
        query: z.string().describe('Words from the file name, e.g. "fatura aralık" or "cv".'),
        kind: z.enum(['any', 'document', 'image', 'music', 'video']).optional().catch(undefined),
      },
      async ({ query, kind }) => {
        const { matches, total, truncated } = await doFindFiles(query, { kind: kind ?? 'any' })
        found = matches
        if (!matches.length) {
          return text(`"${query}" için dosya bulunamadı${truncated ? ' (arama yarıda kesildi, klasörler çok büyük)' : ''}.`)
        }
        const rows = matches
          .map((m, i) => {
            const when = new Date(m.mtime).toLocaleDateString('tr-TR')
            return `<div class="hud-row"><div class="hud-idx">${i + 1}</div><div class="hud-main"><div class="hud-label">${esc(basename(m.path))}</div><div class="hud-sub">${esc(dirname(m.path))}</div></div><div class="hud-tag">${m.folder ? 'KLASÖR' : esc(when)}</div></div>`
          })
          .join('')
        showBlade({
          id: `pc-files-${Date.now().toString(36)}`,
          title: `DOSYALAR · ${query}`.toUpperCase(),
          kind: 'markup',
          html: `<div class="hud-rows">${rows}</div>`,
          size: 'compact',
          hold: 'turn',
        })
        const list = matches
          .map((m, i) => `${i + 1}. ${basename(m.path)}${m.folder ? ' (klasör)' : ''} — ${dirname(m.path)} — ${new Date(m.mtime).toISOString().slice(0, 10)}`)
          .join('\n')
        return text(`${total > matches.length ? `${total} sonuçtan en yeni ${matches.length} tanesi` : `${matches.length} sonuç`} (ekranda):\n${list}`)
      },
    ),
    tool(
      'open_file',
      'Prepare to open a file from the last find_files result with its default app, or show it in its folder. ' +
        'Does NOT open it: ask the user, then confirm. Only numbers from find_files work.',
      {
        number: z.union([z.number(), z.string()]).describe('The result number from find_files, starting at 1.'),
        reveal: z.boolean().optional().catch(undefined).describe('true = show it in its folder instead of opening it.'),
      },
      async ({ number, reveal }) => {
        const m = found[Number(number) - 1]
        if (!m) return fail('Bu numarada bir sonuç yok. Önce find_files ile ara.')
        if (!reveal && !m.folder && isRunnable(m.path)) {
          return fail('Bu dosya bir program ya da betik; güvenlik için açmıyorum. Klasöründe gösterebilirim (reveal).')
        }
        const name = basename(m.path)
        return reveal
          ? ask({ kind: 'open_file', path: m.path, reveal: true, summary: `${name} klasöründe gösterilecek` }, `${name} dosyasını klasöründe göstereyim mi?`)
          : ask({ kind: 'open_file', path: m.path, reveal: false, summary: `${name} açılacak` }, `${name} dosyasını açayım mı?`)
      },
    ),
    tool(
      'set_reminder',
      'Prepare a reminder that AREM will say out loud when it is due. Give either in_minutes ' +
        '("20 dakika sonra") or at as HH:MM in 24h local time, plus date YYYY-MM-DD if not today/tomorrow. ' +
        'Does NOT set it: ask the user (repeat the time), then confirm.',
      {
        text: z.string().describe('What to remind them of, short, in their words: "annemi ara".'),
        in_minutes: z.union([z.number(), z.string()]).optional().catch(undefined),
        at: z.string().optional().catch(undefined).describe('"17:30"'),
        date: z.string().optional().catch(undefined).describe('"2026-12-16"'),
      },
      async (args) => {
        const due = dueTime(args)
        if (!due) return fail('Zamanı anlayamadım. in_minutes ya da at (SS:DD) ver.')
        if (due - Date.now() > 366 * 86_400_000) return fail('Bir yıldan uzak hatırlatıcı kurulmaz.')
        const what = String(args.text ?? '').trim().slice(0, 200)
        if (!what) return fail('Neyi hatırlatacağımı söyle.')
        const when = sayWhen(due)
        return ask({ kind: 'set_reminder', text: what, due, summary: `${when}: ${what}` }, `${when} için “${what}” hatırlatıcısı kurayım mı?`)
      },
    ),
    tool(
      'screen_look',
      'Take a screenshot of the user’s main screen and see it. Use it when they ask what is on screen, ' +
        'or before planning mouse/keyboard steps with screen_act. Changes nothing. Coordinates you use later ' +
        'are pixels in THIS picture. Do not take one they did not ask for.',
      {},
      async () => {
        try {
          const s = await doShot()
          shot = { width: s.width, height: s.height, scale: s.scale, at: Date.now() }
          return {
            content: [
              { type: 'text', text: `Ekran görüntüsü, ${s.width}x${s.height} piksel (sol üst 0,0):` },
              { type: 'image', data: s.data, mimeType: s.mimeType },
            ],
          }
        } catch (err) {
          console.warn(`[jarvis] screen_look failed: ${err?.message ?? err}`)
          return fail(`Ekran görüntüsü alınamadı: ${err?.message ?? err}`)
        }
      },
    ),
    tool(
      'screen_act',
      'Prepare mouse and keyboard steps on the user’s screen: click, type, press keys, scroll. ' +
        'Take screen_look first; x/y are pixels in that screenshot. Give every pointer step a `target` ' +
        '(what is there, e.g. "Kaydet düğmesi") so the user can check the plan. Does NOT act: the steps ' +
        'are shown, you ask one short question, and they run only after the user says yes and you call ' +
        'confirm. Keep plans short (one goal); look again after to plan the next part.',
      {
        summary: z.string().describe('One short Turkish phrase for the whole plan: "Not Defteri’ne mesajı yazıp kaydetmek".'),
        steps: z
          .array(
            z.object({
              action: z.enum(['click', 'double_click', 'right_click', 'move', 'scroll', 'type', 'key', 'wait']),
              x: z.number().optional(),
              y: z.number().optional(),
              target: z.string().optional().describe('What is at x,y, in words.'),
              text: z.string().optional().describe('For type: the exact text.'),
              keys: z.string().optional().describe('For key: e.g. "enter", "ctrl+s", "alt+tab".'),
              amount: z.number().optional().describe('For scroll: notches, negative = down.'),
              ms: z.number().optional(),
            }),
          )
          .describe('In order.'),
      },
      async ({ summary, steps }) => {
        const pointing = steps.some((s) => ['click', 'double_click', 'right_click', 'move', 'scroll'].includes(s?.action))
        if (pointing && (!shot || Date.now() - shot.at > 3 * 60_000)) {
          return fail('Önce screen_look ile ekrana bak; koordinatlar son ekran görüntüsüne göre olmalı.')
        }
        const compiled = compileSteps(steps, shot)
        if (compiled.error) return fail(compiled.error)
        const lines = describeSteps(steps)
        const what = String(summary ?? '').trim().slice(0, 120) || 'ekranda işlem'
        gate.prepare({ kind: 'screen_act', steps: compiled.steps, summary: what })
        showBlade({
          id: `pc-${Date.now().toString(36)}`,
          title: 'ONAY BEKLENİYOR',
          kind: 'markup',
          html:
            `<div class="hud-note hud-hot">${esc(what)}</div><div class="hud-rows">` +
            lines
              .map((l, i) => `<div class="hud-row"><div class="hud-idx">${i + 1}</div><div class="hud-main"><div class="hud-label">${esc(l)}</div></div></div>`)
              .join('') +
            '</div><div class="hud-note hud-dim">“evet” ya da “hayır” deyin</div>',
          size: 'compact',
          hold: 'turn',
        })
        return text(
          `Hazır ama henüz YAPILMADI (adımlar ekranda). Kullanıcıya kısaca sor ve turu bitir: "${what}, yapayım mı?" ` +
            'Bir sonraki cevabı evetse confirm çağır. confirm’i bu turda çağırma.',
        )
      },
    ),
    tool(
      'list_reminders',
      'List the reminders still waiting. Changes nothing.',
      {},
      async () => {
        const list = await reminders.list()
        if (!list.length) return text('Bekleyen hatırlatıcı yok.')
        return text(list.map((r) => `#${r.id} — ${sayWhen(r.due)} — ${r.text}`).join('\n'))
      },
    ),
    tool(
      'cancel_reminder',
      'Prepare to delete a waiting reminder (id from list_reminders). Ask the user, then confirm.',
      { id: z.union([z.number(), z.string()]) },
      async ({ id }) => {
        const r = (await reminders.list()).find((x) => x.id === String(id))
        if (!r) return fail('Bu numarada bekleyen hatırlatıcı yok.')
        return ask({ kind: 'cancel_reminder', id: r.id, summary: `“${r.text}” hatırlatıcısı silinecek` }, `“${r.text}” hatırlatıcısını sileyim mi?`)
      },
    ),
    tool(
      'confirm',
      'Carry out the action you prepared, AFTER the user said yes in their reply. The bridge checks ' +
        'their actual words; if they did not agree it refuses and the action is dropped.',
      {},
      async () => {
        const verdict = gate.check()
        if (!verdict.ok) return fail(verdict.reason)
        const a = verdict.action
        try {
          const done = await run[a.kind](a)
          console.log(`[jarvis] pc ${a.kind}: ${a.summary}`)
          if (typeof done === 'string') {
            card('YAPILDI', esc(done))
            return text(done)
          }
          card('YAPILDI', esc(a.summary))
          return {
            content: [
              { type: 'text', text: done.text },
              { type: 'image', data: done.image.data, mimeType: done.image.mimeType },
            ],
          }
        } catch (err) {
          return fail(`Yapılamadı: ${err?.message ?? err}`)
        }
      },
    ),
  ]
}

export function pcServer(opts) {
  return createSdkMcpServer({
    name: 'jarvis_pc',
    version: '1.0.0',
    instructions:
      'The user’s own computer: open apps, find and open files, reminders. Every ' +
      'action needs the user’s spoken yes before confirm will run it.',
    alwaysLoad: true,
    tools: pcTools(opts),
  })
}

/** Exposed for tests. */
export const _internal = { WINDOWS_BUILTINS, stripSuffix, score }

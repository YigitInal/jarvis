import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  confirmGate,
  dueTime,
  findApps,
  findFiles,
  fold,
  isRunnable,
  isYes,
  pcTools,
  reminderStore,
} from '../bridge/pc.mjs'
import { checkToolUse, decideTool } from '../bridge/policy.mjs'

test('fold makes Turkish spellings compare equal', () => {
  assert.equal(fold('NOT DEFTERİ'), 'not defteri')
  assert.equal(fold('Görev Yöneticisi'), 'gorev yoneticisi')
  assert.equal(fold('Işık'), 'isik')
})

test('isYes hears a yes and refuses anything else', () => {
  for (const y of ['evet', 'Evet.', 'tamam', 'olur', 'evet aç', 'aç', 'yes please', 'tabii ki']) {
    assert.equal(isYes(y), true, y)
  }
  for (const n of ['hayır', 'açma', 'evet, hayır dur', 'yok gerek yok', 'iptal', 'iptal et', 'bilmiyorum', '', 'neden?', "no don't"]) {
    assert.equal(isYes(n), false, n)
  }
  // "iptal et" is a yes only when the action is itself a cancellation.
  assert.equal(isYes('iptal et', { cancelling: true }), true)
})

test('findApps matches spoken names, with suffixes', async () => {
  const catalog = [
    { label: 'Not Defteri', names: ['not defteri', 'notepad'], exe: 'notepad.exe' },
    { label: 'Spotify', names: ['Spotify'], appId: 'SpotifyAB.SpotifyMusic' },
    { label: 'Word', names: ['Word'], appId: 'x' },
    { label: 'WordPad', names: ['WordPad'], appId: 'y' },
  ]
  assert.equal((await findApps('Spotify’ı', { catalog }))[0].label, 'Spotify')
  assert.equal((await findApps("not defteri", { catalog }))[0].label, 'Not Defteri')
  assert.equal((await findApps('not defterini', { catalog }))[0].label, 'Not Defteri')
  assert.equal((await findApps('spotifyı', { catalog }))[0].label, 'Spotify')
  assert.equal((await findApps('Word', { catalog })).length, 1)
  assert.deepEqual(await findApps('photoshop', { catalog }), [])
})

test('dueTime reads minutes and clock times', () => {
  const now = new Date(2026, 11, 15, 18, 0, 0)
  assert.equal(dueTime({ in_minutes: 20 }, now), now.getTime() + 20 * 60_000)
  assert.equal(new Date(dueTime({ at: '19:30' }, now)).getHours(), 19)
  // Already past today means tomorrow.
  assert.equal(new Date(dueTime({ at: '09:00' }, now)).getDate(), 16)
  assert.equal(new Date(dueTime({ at: '09:00', date: '2026-12-20' }, now)).getDate(), 20)
  assert.equal(dueTime({ at: '25:00' }, now), null)
  assert.equal(dueTime({}, now), null)
})

test('the gate needs a later utterance, and it must be a yes', () => {
  const g = confirmGate()
  g.heard('not defterini aç')
  g.prepare({ kind: 'open_app', summary: 'x' })
  // Same turn: nobody has answered yet, even though the request said "aç".
  assert.equal(g.check().ok, false)
  g.heard('evet')
  assert.equal(g.check().ok, true)
  // Used up.
  assert.equal(g.check().ok, false)

  g.prepare({ kind: 'open_app', summary: 'y' })
  g.heard('hayır')
  assert.equal(g.check().ok, false)
  g.heard('evet')
  assert.equal(g.check().ok, false, 'a no drops the action for good')
})

test('the gate expires', () => {
  let t = 0
  const g = confirmGate({ now: () => t })
  g.prepare({ kind: 'open_app' })
  g.heard('evet')
  t = 3 * 60_000
  assert.equal(g.check().ok, false)
})

test('the tools prepare, ask, and act only on a real yes', async () => {
  const gate = confirmGate()
  const dir = mkdtempSync(join(tmpdir(), 'arem-pc-'))
  const reminders = reminderStore(join(dir, 'r.json'))
  const launched = []
  const blades = []
  const tools = Object.fromEntries(
    pcTools({
      gate,
      reminders,
      showBlade: (b) => blades.push(b),
      ops: {
        findApps: async () => [{ label: 'Not Defteri', exe: 'notepad.exe' }],
        launchApp: async (e) => launched.push(e.label),
        openPath: async (p, o) => launched.push(`${o.reveal ? 'reveal' : 'open'} ${p}`),
        findFiles: async () => ({
          matches: [
            { path: join(dir, 'fatura.pdf'), folder: false, mtime: Date.now() },
            { path: join(dir, 'kur.exe'), folder: false, mtime: Date.now() },
          ],
          total: 2,
        }),
      },
    }).map((t) => [t.name, t.handler]),
  )

  gate.heard('not defterini aç')
  const prep = await tools.open_app({ name: 'not defteri' })
  assert.match(prep.content[0].text, /açayım mı/)
  assert.equal(launched.length, 0)
  assert.equal((await tools.confirm({})).isError, true, 'no answer yet')
  gate.heard('evet')
  assert.equal((await tools.confirm({})).isError, undefined)
  assert.deepEqual(launched, ['Not Defteri'])

  // Files: search runs freely; opening needs a yes; programs are never opened.
  gate.heard('faturayı bul')
  await tools.find_files({ query: 'fatura' })
  assert.equal((await tools.open_file({ number: 2 })).isError, true)
  await tools.open_file({ number: 1 })
  gate.heard('tamam')
  await tools.confirm({})
  assert.equal(launched.at(-1), `open ${join(dir, 'fatura.pdf')}`)
  assert.equal((await tools.open_file({ number: 9 })).isError, true)

  // Reminders: nothing stored until confirmed.
  gate.heard('20 dakika sonra annemi aramayı hatırlat')
  await tools.set_reminder({ text: 'annemi ara', in_minutes: 20 })
  assert.equal((await reminders.list()).length, 0)
  gate.heard('evet')
  await tools.confirm({})
  const list = await reminders.list()
  assert.equal(list.length, 1)
  assert.equal(list[0].text, 'annemi ara')

  // Due ones are handed over once.
  assert.equal((await reminders.takeDue(Date.now() + 21 * 60_000)).length, 1)
  assert.equal((await reminders.takeDue(Date.now() + 21 * 60_000)).length, 0)
  // And they survive a restart.
  await reminders.add('kalk', Date.now() + 60_000)
  assert.equal((await reminderStore(join(dir, 'r.json')).list()).length, 1)
})

test('findFiles searches names under the roots', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arem-find-'))
  mkdirSync(join(dir, 'Belgeler', 'node_modules'), { recursive: true })
  writeFileSync(join(dir, 'Belgeler', 'Fatura Aralık 2026.pdf'), 'x')
  writeFileSync(join(dir, 'Belgeler', 'fotoğraf.jpg'), 'x')
  writeFileSync(join(dir, 'Belgeler', 'node_modules', 'fatura.js'), 'x')
  const { matches } = await findFiles('fatura aralik', { roots: [dir] })
  assert.equal(matches.length, 1)
  assert.match(matches[0].path, /Fatura Aralık/)
  assert.equal((await findFiles('fatura', { roots: [dir], kind: 'image' })).matches.length, 0)
  assert.equal((await findFiles('fotograf', { roots: [dir], kind: 'image' })).matches.length, 1)
})

test('programs and scripts count as runnable', () => {
  for (const p of ['a.exe', 'b.BAT', 'c.ps1', 'd.lnk', 'e.vbs', 'f.msi', 'g.py']) assert.equal(isRunnable(p), true, p)
  for (const p of ['a.pdf', 'b.docx', 'c.jpg', 'd.mp3']) assert.equal(isRunnable(p), false, p)
})

test('the computer tools are allowed without --writes; they gate themselves', () => {
  assert.equal(decideTool('mcp__jarvis_pc__open_app'), true)
  assert.equal(decideTool('mcp__jarvis_pc__confirm'), true)
  assert.equal(checkToolUse('mcp__jarvis_pc__confirm', {}, { allowWrites: false, cwd: tmpdir(), roots: [tmpdir()] }).allow, true)
})

test('keys and screen plans are checked and scaled', async () => {
  const { compileSteps, describeSteps, parseKeys } = await import('../bridge/desktop.mjs')
  assert.deepEqual(parseKeys('ctrl+s'), [{ vk: 0x11, ext: false }, { vk: 0x53, ext: false }])
  assert.equal(parseKeys('alt+f4')[1].vk, 0x73)
  assert.equal(typeof parseKeys('win+r'), 'string', 'the Run box stays shut')
  assert.equal(typeof parseKeys('Windows + R'), 'string')
  assert.equal(typeof parseKeys('hyper+q'), 'string')

  const shot = { width: 1366, height: 768, scale: 2 }
  const ok = compileSteps(
    [
      { action: 'click', x: 100, y: 50, target: 'Kaydet' },
      { action: 'type', text: 'Merhaba dünya' },
      { action: 'key', keys: 'enter' },
    ],
    shot,
  )
  assert.deepEqual(ok.steps[0], { t: 'click', x: 200, y: 100, button: 'left', double: false })
  assert.equal(ok.steps[1].text, 'Merhaba dünya')
  assert.ok(compileSteps([{ action: 'click', x: 5000, y: 5 }], shot).error)
  assert.ok(compileSteps([{ action: 'click', x: 5, y: 5 }], null).error)
  assert.ok(compileSteps([{ action: 'key', keys: 'win+r' }], shot).error)
  assert.ok(compileSteps([{ action: 'type', text: 'x'.repeat(1001) }], shot).error)
  assert.ok(compileSteps(Array(21).fill({ action: 'wait' }), shot).error)
  assert.equal(describeSteps([{ action: 'click', x: 1, y: 2, target: 'Kaydet' }])[0], '“Kaydet” üzerine tıkla')
})

test('screen steps run only after a yes, then the model sees the result', async () => {
  const gate = confirmGate()
  const ran = []
  const tools = Object.fromEntries(
    pcTools({
      gate,
      reminders: reminderStore(join(mkdtempSync(join(tmpdir(), 'arem-scr-')), 'r.json')),
      showBlade: () => {},
      ops: {
        screenshot: async () => ({ data: 'AAAA', mimeType: 'image/jpeg', width: 1000, height: 600, scale: 1.5 }),
        runSteps: async (s) => ran.push(...s),
      },
    }).map((t) => [t.name, t.handler]),
  )
  gate.heard('kaydet düğmesine bas')
  // Clicking blind is refused.
  assert.equal((await tools.screen_act({ summary: 'kaydet', steps: [{ action: 'click', x: 10, y: 10 }] })).isError, true)
  const look = await tools.screen_look({})
  assert.equal(look.content[1].type, 'image')
  await tools.screen_act({ summary: 'kaydet', steps: [{ action: 'click', x: 10, y: 20, target: 'Kaydet' }] })
  assert.equal(ran.length, 0)
  gate.heard('evet')
  const res = await tools.confirm({})
  assert.deepEqual(ran, [{ t: 'click', x: 15, y: 30, button: 'left', double: false }])
  assert.equal(res.content[1].type, 'image')
})

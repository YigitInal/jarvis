import { execFile } from 'node:child_process'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Seeing the screen and driving the mouse and keyboard, on Windows.
 *
 * No native module: each call starts PowerShell, which compiles a few user32
 * calls with Add-Type and runs them. Slower than a resident helper (about a
 * second a call), but there is nothing to install and nothing to build, which
 * matters more for a project people run on their own machine.
 *
 * Coordinates: the screenshot is shrunk to at most MAX_WIDTH pixels wide so it
 * costs the model fewer tokens. The model answers in screenshot pixels and
 * they are scaled back to real ones here. The process is made DPI-aware first,
 * so a 150% display scale doesn't put every click in the wrong place. Primary
 * monitor only.
 *
 * Nothing here asks for permission: pc.mjs decides that. This file only does.
 */

const MAX_WIDTH = 1366

const PRELUDE = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AremIn {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion u; }
  [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  public static void Key(byte vk, bool up, bool ext) { keybd_event(vk, 0, (uint)((up ? 2 : 0) | (ext ? 1 : 0)), UIntPtr.Zero); }
  public static void TypeText(string s) {
    foreach (char c in s) {
      if (c == '\r') continue;
      if (c == '\n') { Key(0x0D, false, false); Key(0x0D, true, false); System.Threading.Thread.Sleep(10); continue; }
      var a = new INPUT[2];
      a[0].type = 1; a[0].u.ki.wScan = c; a[0].u.ki.dwFlags = 4;
      a[1].type = 1; a[1].u.ki.wScan = c; a[1].u.ki.dwFlags = 4 | 2;
      SendInput(2, a, Marshal.SizeOf(typeof(INPUT)));
      System.Threading.Thread.Sleep(8);
    }
  }
}
'@
[AremIn]::SetProcessDPIAware() | Out-Null
`

const SCREENSHOT = String.raw`
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$scale = [Math]::Min(1.0, [double]$env:AREM_MAXW / $b.Width)
$w = [int]($b.Width * $scale); $h = [int]($b.Height * $scale)
$small = New-Object System.Drawing.Bitmap $w, $h
$g2 = [System.Drawing.Graphics]::FromImage($small)
$g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g2.DrawImage($bmp, 0, 0, $w, $h)
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
$p = New-Object System.Drawing.Imaging.EncoderParameters(1)
$p.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]72)
$small.Save($env:AREM_OUT, $codec, $p)
$g.Dispose(); $g2.Dispose(); $bmp.Dispose(); $small.Dispose()
'{"w":' + $w + ',"h":' + $h + ',"sw":' + $b.Width + ',"sh":' + $b.Height + '}'
`

const STEPS = String.raw`
$steps = $env:AREM_STEPS | ConvertFrom-Json
foreach ($s in $steps) {
  switch ($s.t) {
    'move'  { [AremIn]::SetCursorPos($s.x, $s.y) | Out-Null }
    'click' {
      [AremIn]::SetCursorPos($s.x, $s.y) | Out-Null
      Start-Sleep -Milliseconds 60
      $down = 2; $up = 4
      if ($s.button -eq 'right') { $down = 8; $up = 16 }
      $n = 1; if ($s.double) { $n = 2 }
      for ($i = 0; $i -lt $n; $i++) {
        [AremIn]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
        [AremIn]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 70
      }
    }
    'scroll' {
      [AremIn]::SetCursorPos($s.x, $s.y) | Out-Null
      [AremIn]::mouse_event(0x0800, 0, 0, [int]$s.amount * 120, [UIntPtr]::Zero)
    }
    'type'  { [AremIn]::TypeText([string]$s.text) }
    'key'   {
      foreach ($k in $s.keys) { [AremIn]::Key([byte]$k.vk, $false, [bool]$k.ext) }
      $r = @($s.keys); [array]::Reverse($r)
      foreach ($k in $r) { [AremIn]::Key([byte]$k.vk, $true, [bool]$k.ext) }
    }
    'wait'  { Start-Sleep -Milliseconds ([int]$s.ms) }
  }
  Start-Sleep -Milliseconds 120
}
'ok'
`

function powershell(script, env) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      return reject(new Error('Fare, klavye ve ekran görüntüsü şimdilik yalnızca Windows’ta çalışıyor.'))
    }
    // -EncodedCommand rather than piping the script in: Windows PowerShell
    // runs piped input line by line, which breaks the multi-line here-string.
    const encoded = Buffer.from(PRELUDE + script, 'utf16le').toString('base64')
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 60_000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, ...env } },
      (err, stdout, stderr) => {
        if (err) {
          // Everything PowerShell said, minus CLIXML noise, so the bridge log
          // shows the real reason rather than a header.
          const lines = String(stderr || '')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l && !l.startsWith('#< CLIXML') && !l.startsWith('<Objs'))
          if (lines.length) console.warn(`[jarvis] PowerShell said:\n  ${lines.slice(0, 8).join('\n  ')}`)
          return reject(new Error(lines[0] || err.message))
        }
        resolve(stdout.trim())
      },
    )
  })
}

/** The primary screen, shrunk. `scale` turns screenshot pixels into real ones. */
export async function screenshot() {
  // The picture goes through a temp file, not stdout: a few hundred kilobytes
  // of base64 through Windows PowerShell's console output is one more thing
  // that can mangle it.
  const file = join(tmpdir(), `arem-screen-${process.pid}-${Date.now()}.jpg`)
  try {
    const out = await powershell(SCREENSHOT, { AREM_MAXW: String(MAX_WIDTH), AREM_OUT: file })
    const start = out.lastIndexOf('{"w"')
    if (start < 0) throw new Error(`PowerShell gave no size: ${out.slice(0, 200)}`)
    const j = JSON.parse(out.slice(start))
    const data = (await readFile(file)).toString('base64')
    if (!data) throw new Error('the screenshot file was empty')
    return { data, mimeType: 'image/jpeg', width: j.w, height: j.h, scale: j.sw / j.w }
  } finally {
    await rm(file, { force: true }).catch(() => {})
  }
}

const VK = {
  ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, win: 0x5b, windows: 0x5b,
  enter: 0x0d, return: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b, backspace: 0x08,
  delete: 0x2e, del: 0x2e, insert: 0x2d, space: 0x20, up: 0x26, down: 0x28,
  left: 0x25, right: 0x27, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
}
const EXTENDED = new Set([0x5b, 0x2e, 0x2d, 0x26, 0x28, 0x25, 0x27, 0x24, 0x23, 0x21, 0x22])

/**
 * Key combinations that open a door to running anything: the Run box, the
 * power-user menu, the security screen. Refused outright; a confirmed plan
 * can still open apps through open_app.
 */
const BLOCKED_COMBOS = new Set(['win+r', 'win+x', 'ctrl+alt+delete', 'ctrl+shift+esc', 'win+l'])

/** "ctrl+shift+s" -> [{vk, ext}], or an error string. */
export function parseKeys(combo) {
  const names = String(combo ?? '').toLowerCase().replace(/\s+/g, '').split('+').filter(Boolean)
  if (!names.length) return 'Boş tuş.'
  const canon = names.map((n) => (n === 'control' ? 'ctrl' : n === 'windows' ? 'win' : n === 'escape' ? 'esc' : n === 'del' ? 'delete' : n)).join('+')
  if (BLOCKED_COMBOS.has(canon)) return `${combo} güvenlik nedeniyle kapalı.`
  const keys = []
  for (const n of names) {
    let vk = VK[n]
    if (vk == null && /^f([1-9]|1[0-2])$/.test(n)) vk = 0x6f + Number(n.slice(1))
    if (vk == null && /^[a-z0-9]$/.test(n)) vk = n.toUpperCase().charCodeAt(0)
    if (vk == null) return `Bilinmeyen tuş: ${n}`
    keys.push({ vk, ext: EXTENDED.has(vk) })
  }
  return keys
}

/**
 * Check a plan against the last screenshot and turn it into real pixels.
 * Returns { steps } or { error } (in Turkish, for the model).
 */
export function compileSteps(raw, shot) {
  if (!Array.isArray(raw) || !raw.length) return { error: 'Adım yok.' }
  if (raw.length > 20) return { error: 'En fazla 20 adım; işi parçalara böl.' }
  const steps = []
  for (const [i, s] of raw.entries()) {
    const at = () => {
      const x = Number(s.x)
      const y = Number(s.y)
      if (!shot) return 'Önce screen_look ile ekrana bak.'
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > shot.width || y > shot.height) {
        return `Adım ${i + 1}: koordinat ekran görüntüsünün dışında.`
      }
      return { x: Math.round(x * shot.scale), y: Math.round(y * shot.scale) }
    }
    switch (s?.action) {
      case 'click':
      case 'double_click':
      case 'right_click':
      case 'move':
      case 'scroll': {
        const p = at()
        if (typeof p === 'string') return { error: p }
        if (s.action === 'move') steps.push({ t: 'move', ...p })
        else if (s.action === 'scroll') {
          const amount = Math.max(-20, Math.min(20, Math.round(Number(s.amount) || -3)))
          steps.push({ t: 'scroll', ...p, amount })
        } else {
          steps.push({ t: 'click', ...p, button: s.action === 'right_click' ? 'right' : 'left', double: s.action === 'double_click' })
        }
        break
      }
      case 'type': {
        const text = String(s.text ?? '')
        if (!text) return { error: `Adım ${i + 1}: yazılacak metin boş.` }
        if (text.length > 1000) return { error: `Adım ${i + 1}: metin 1000 karakterden uzun.` }
        steps.push({ t: 'type', text })
        break
      }
      case 'key': {
        const keys = parseKeys(s.keys)
        if (typeof keys === 'string') return { error: `Adım ${i + 1}: ${keys}` }
        steps.push({ t: 'key', keys })
        break
      }
      case 'wait':
        steps.push({ t: 'wait', ms: Math.max(50, Math.min(5000, Math.round(Number(s.ms) || 500))) })
        break
      default:
        return { error: `Adım ${i + 1}: bilinmeyen işlem "${s?.action}".` }
    }
  }
  return { steps }
}

/** One plain Turkish line per step, for the confirmation card. */
export function describeSteps(raw) {
  return raw.map((s) => {
    const where = s.target ? `“${s.target}”` : `(${s.x}, ${s.y})`
    switch (s.action) {
      case 'click': return `${where} üzerine tıkla`
      case 'double_click': return `${where} üzerine çift tıkla`
      case 'right_click': return `${where} üzerine sağ tıkla`
      case 'move': return `fareyi ${where} üzerine götür`
      case 'scroll': return `${where} üzerinde ${Number(s.amount) > 0 ? 'yukarı' : 'aşağı'} kaydır`
      case 'type': return `yaz: “${String(s.text).slice(0, 120)}${String(s.text).length > 120 ? '…' : ''}”`
      case 'key': return `tuşa bas: ${s.keys}`
      case 'wait': return 'kısa bekle'
      default: return String(s.action)
    }
  })
}

export function runSteps(steps) {
  return powershell(STEPS, { AREM_STEPS: JSON.stringify(steps) })
}

// Takes the diff pictures for a pull request: run with Electron while the browser preview server
// (src/web/server.ts) is up, e.g.
//
//   electron actions/diff-images/capture.cjs --url http://127.0.0.1:5199 --repo <folder> --base <sha> --head <sha> --out <folder>
//
// It opens the capture page (src/renderer/src/components/CaptureView.tsx), saves one PNG per changed
// drawing or model (01.png, 02.png, …) and writes manifest.json describing them.
// DIFFSTATION_CAPTURE_PARK=1 puts the window far off screen (for running it on a desktop).
const { app, BrowserWindow, session } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : undefined
}
const url = arg('url')
const repo = arg('repo')
const base = arg('base')
const head = arg('head')
const out = arg('out')
const width = Number(arg('width') ?? 1400)
const height = Number(arg('height') ?? 900)
/** At most this many pictures (the rest are listed without one). */
const limit = Number(arg('limit') ?? 20)
const park = process.env.DIFFSTATION_CAPTURE_PARK === '1'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

if (!url || !repo || !base || !head || !out) {
  console.error('Usage: electron capture.cjs --url <preview> --repo <folder> --base <sha> --head <sha> --out <folder>')
  process.exit(2)
}

// Everything should be done well within this; a stuck run shouldn't hold the job.
setTimeout(() => {
  console.error('Taking the pictures took too long: stopping.')
  app.exit(3)
}, 30 * 60_000).unref()

app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.commandLine.appendSwitch('ignore-gpu-blocklist')
// CI runners have no GPU: WebGL (boards, drawings, models) then runs on Chromium's software renderer.
app.commandLine.appendSwitch('enable-unsafe-swiftshader')

app.whenReady().then(async () => {
  let code = 0
  try {
    // Only the preview server: nothing else is fetched (no avatars, no web fonts).
    const origin = new URL(url).origin
    session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !(d.url.startsWith(origin) || /^(blob|data|devtools):/.test(d.url)) }))
    const win = new BrowserWindow({
      width,
      height,
      useContentSize: true,
      show: false,
      frame: false,
      ...(park ? { x: -4000, y: -4000, skipTaskbar: true, focusable: false } : {}),
      webPreferences: { backgroundThrottling: false }
    })
    if (park) {
      win.showInactive()
      win.setPosition(-4000, -4000)
      await wait(300)
      if (win.getBounds().x > -1000) throw new Error('The window would be on screen')
    } else {
      win.show()
    }
    win.webContents.on('console-message', (_e, level, message) => {
      if (level >= 3) console.error('page:', message.slice(0, 500))
    })
    const js = (code) => win.webContents.executeJavaScript(code)
    const state = () => js('window.__diffImages ? JSON.parse(JSON.stringify(window.__diffImages)) : null')
    const until = async (test, ms) => {
      const start = Date.now()
      for (;;) {
        const s = await state().catch(() => null)
        if (s && test(s)) return s
        if (Date.now() - start > ms) throw new Error(`Timed out: ${JSON.stringify(s)?.slice(0, 300)}`)
        await wait(200)
      }
    }

    const q = new URLSearchParams({ capture: '1', repo, base, head })
    await win.loadURL(`${url}/?${q}`)
    let s = await until((s) => s.state !== 'listing', 180_000)
    if (s.state === 'failed') throw new Error(s.error)

    fs.mkdirSync(out, { recursive: true })
    const files = s.files.map((f) => ({ ...f, image: null, note: '' }))
    console.log(`${files.length} drawing${files.length === 1 ? '' : 's'} or model${files.length === 1 ? '' : 's'} changed`)
    for (let i = 0; i < files.length && i < limit; i++) {
      s = await until((s) => s.state === 'done' || (s.index === i && s.ready), 180_000)
      if (s.state === 'done') break
      await wait(300) // the last frame on screen
      const name = `${String(i + 1).padStart(2, '0')}.png`
      fs.writeFileSync(path.join(out, name), (await win.webContents.capturePage()).toPNG())
      files[i].image = name
      files[i].note = s.note
      console.log(`  ${name}  ${files[i].path}${s.note ? `  (${s.note})` : ''}`)
      await js('window.__diffImages.next(); 0')
    }
    const manifest = { version: 1, base, head, width, height, files }
    fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  } catch (e) {
    console.error(e instanceof Error ? e.stack : e)
    code = 1
  } finally {
    app.exit(code)
  }
})

#!/usr/bin/env node
// TES-380: screenshots of the real CLI output for the docs (docs/images/cli-*.webp). Usage:
//
//   node scripts/cli-screenshots.mjs [name ...]        all shots, or only the named ones (cli-help, cli-doctor, …)
//
// Starts a throwaway seeded server (scripts/serve-seeded.ts) in a temporary folder, runs each command under a
// pseudo-terminal (`script`, so the commands see a TTY and print their banner) with truecolor forced, turns the ANSI
// output into HTML (a small converter below, no dependencies), renders it in a terminal frame in the brand fonts with
// headless Chromium from e2e/node_modules and saves WebP files with sharp. Temporary paths are shown as ~/my-site and
// the random port as localhost:4400. Needs `npm ci` in e2e (Playwright and its Chromium) and macOS or Linux.
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'

const ROOT = resolve(import.meta.dirname, '..')
const OUT = join(ROOT, 'docs/images')
const only = process.argv.slice(2)
const { chromium } = createRequire(join(ROOT, 'e2e/package.json'))('@playwright/test')

// Terminal colours for the frame (sky, haze and ink: the dark-terminal palette of sdk/cli/tty.ts).
const ANSI16 = ['#0D1026', '#F2867A', '#6FCF97', '#F0B65A', '#6E80F5', '#C792EA', '#7FD4E8', '#D3D7EC', '#A3A9C6', '#F2867A', '#6FCF97', '#F0B65A', '#AFC0FF', '#C792EA', '#7FD4E8', '#FFFFFF']
const CUBE = [0, 95, 135, 175, 215, 255]
const c256 = (i) => i < 16 ? ANSI16[i] : i < 232 ? `rgb(${CUBE[Math.floor((i - 16) / 36)]},${CUBE[Math.floor((i - 16) / 6) % 6]},${CUBE[(i - 16) % 6]})` : `rgb(${Array(3).fill(8 + (i - 232) * 10).join(',')})`
const esc = (s) => s.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch])

// ------------------------------------------------------------------ a seeded server and a website folder
const TMP = mkdtempSync(join(tmpdir(), 'separe-cli-shots-'))
const SITE = join(TMP, 'my-site')
const HOME = join(TMP, 'home')
const DATA = join(TMP, 'my-cms', 'data')
for (const d of [SITE, HOME, join(SITE, 'node_modules')]) mkdirSync(d, { recursive: true })
const info = await startServer()
const URL_SHOWN = 'http://localhost:4400'
// The website: separe.config.ts with the Next example's schema, `separe` resolved to this checkout, targets in .env.local.
symlinkSync(ROOT, join(SITE, 'node_modules', 'separe'), 'dir')
copyFileSync(join(ROOT, 'examples/next-site/separe.schema.ts'), join(SITE, 'separe.schema.ts'))
mkdirSync(join(SITE, 'lib'))
copyFileSync(join(ROOT, 'examples/next-site/lib/forms.ts'), join(SITE, 'lib/forms.ts'))
writeFileSync(join(SITE, 'package.json'), JSON.stringify({ name: 'my-site', private: true, type: 'module' }, null, 2))
writeFileSync(join(SITE, 'separe.config.ts'), `import { defineConfig } from 'separe/schema'\nimport schema from './separe.schema.ts'\n\nexport default defineConfig({\n  projectId: process.env.SEPARE_PROJECT_ID,\n  api: { url: process.env.SEPARE_URL, tokenEnv: 'SEPARE_TOKEN' },\n  schema,\n})\n`)
// A deploy token (schema:write) made the way an operator would, with separe-server tokens create.
const made = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'src/cli.ts'), 'tokens', 'create', '--project', info.projectId, '--label', 'my-site deploy', '--permissions', 'schema:write,content:read'], {
  cwd: ROOT, encoding: 'utf8', env: { ...process.env, SEPARE_DATA_DIR: DATA, SEPARE_ENV_FILE: 'none', NO_COLOR: '1' },
})
const deployToken = /Token \(shown once\): (\S+)/.exec(made.stdout)?.[1]
if (!deployToken) throw new Error(`cli-screenshots: separe-server tokens create failed: ${made.stdout}${made.stderr}`)
writeFileSync(join(SITE, '.env.local'), `SEPARE_URL=${info.url}\nSEPARE_PROJECT_ID=${info.projectId}\nSEPARE_TOKEN=${deployToken}\n`)
// The server folder resolves separe too, so init writes the starter schema.
mkdirSync(join(TMP, 'my-cms', 'node_modules'), { recursive: true })
symlinkSync(ROOT, join(TMP, 'my-cms', 'node_modules', 'separe'), 'dir')

const client = (...args) => ['separe', [join(ROOT, 'sdk/cli/client.ts'), ...args], { SEPARE_CLIENT_ONLY: '1' }]
const server = (...args) => ['separe-server', [join(ROOT, 'src/cli.ts'), ...args], {}]
const serverEnv = { SEPARE_DATA_DIR: DATA, SEPARE_PUBLIC_URL: info.url, SEPARE_ENV_FILE: 'none', SEPARE_UPDATE_CHECK: '0' }

/** name, title, [bin, argv, env], options: cwd, env, the command as shown, killAfter (ms, for commands that wait) */
const SHOTS = [
  ['cli-help', 'separe', client(), { show: 'npx separe' }],
  ['cli-init', 'separe-server init', server('init', '--yes', '--dry-run', '--admin-email', 'you@example.com', '--project', 'My site', '--template', 'blog', '--port', '4400'), { cwd: join(TMP, 'my-cms'), env: { SEPARE_ENV_FILE: 'none' }, show: 'npx separe-server init --yes --dry-run --admin-email you@example.com --project "My site" --template blog' }],
  ['cli-login', 'separe login', client('login', '--no-browser'), { env: { HOME }, killAfter: 4000, wrap: true, show: 'npx separe login --no-browser' }],
  ['cli-doctor', 'separe-server doctor', server('doctor'), { cwd: join(TMP, 'my-cms'), env: serverEnv, show: 'npx separe-server doctor' }],
  ['cli-mcp-configure', 'separe mcp configure', client('mcp', 'configure', '--client', 'claude-code,cursor,vscode', '--dry-run'), { env: { HOME }, show: 'npx separe mcp configure --client claude-code,cursor,vscode --dry-run' }],
  ['cli-schema-deploy', 'separe schema deploy', client('schema', 'deploy', '--dry-run'), { show: 'npx separe schema deploy --dry-run' }],
  ['cli-dataset-export', 'separe-server dataset export', server('dataset', 'export', '--project', info.projectId, '--out', 'production.tar.gz'), { cwd: join(TMP, 'my-cms'), env: serverEnv, show: `npx separe-server dataset export --project ${info.projectId} --out production.tar.gz` }],
].filter(([name]) => !only.length || only.includes(name))

const browser = await chromium.launch()
try {
  for (const [name, title, [, argv, binEnv], o] of SHOTS) {
    const raw = capture(argv, { ...binEnv, ...(o.env ?? {}) }, o.cwd ?? SITE, o.killAfter)
    const html = page(title, o.show, ansiToHtml(clean(raw)), !!o.wrap, o.cwd ? `~/${o.cwd.slice(TMP.length + 1)}` : '~/my-site')
    const p = await browser.newPage({ viewport: { width: 1400, height: 200 }, deviceScaleFactor: 2 })
    await p.setContent(html, { waitUntil: 'load' })
    await p.evaluate(() => document.fonts.ready)
    const png = await p.locator('.frame').screenshot({ omitBackground: true })
    await p.close()
    const file = join(OUT, `${name}.webp`)
    // Text on a flat ground: lossless WebP is sharp and small; lossy only when it is smaller (very long output).
    const [lossless, lossy] = await Promise.all([sharp(png).webp({ lossless: true, effort: 6 }).toBuffer(), sharp(png).webp({ quality: 82, effort: 6 }).toBuffer()])
    writeFileSync(file, lossless.length <= lossy.length * 1.15 ? lossless : lossy)
    console.log(`  ✔ ${name}.webp (${Math.round(readFileSync(file).length / 1024)} KB)`)
  }
} finally {
  await browser.close()
  process.kill(info.pid, 'SIGTERM')
  rmSync(TMP, { recursive: true, force: true })
}

// ------------------------------------------------------------------ helpers
async function startServer() {
  const out = join(TMP, 'server.json')
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'scripts/serve-seeded.ts'), '--data-dir', DATA, '--out', out], {
    cwd: ROOT, env: { ...process.env, SEPARE_UPDATE_CHECK: '0', SEPARE_ENV_FILE: 'none' }, stdio: 'ignore', detached: true,
  })
  child.unref()
  const until = Date.now() + 90_000
  while (!existsSync(out)) {
    if (child.exitCode !== null || Date.now() > until) throw new Error('cli-screenshots: the seeded server did not start (run scripts/serve-seeded.ts by hand to see why)')
    await new Promise((r) => setTimeout(r, 200))
  }
  return { ...JSON.parse(readFileSync(out, 'utf8')), pid: child.pid }
}

/** Runs node <argv> under a pseudo-terminal 100 columns wide and returns what it printed. */
function capture(argv, env, cwd, killAfter) {
  const cmd = [process.execPath, '--disable-warning=ExperimentalWarning', ...argv]
  const sh = (s) => `'${s.replace(/'/g, `'\\''`)}'`
  const line = `stty cols 100 rows 50 2>/dev/null; exec ${cmd.map(sh).join(' ')}`
  const args = process.platform === 'darwin' ? ['-q', '/dev/null', 'sh', '-c', line] : ['-qec', `sh -c ${sh(line)}`, '/dev/null']
  const r = spawnSync('script', args, {
    cwd, encoding: 'utf8', timeout: killAfter ?? 120_000, killSignal: 'SIGINT', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FORCE_COLOR: '3', COLORTERM: 'truecolor', TERM: 'xterm-256color', COLUMNS: '100', NO_COLOR: '', COLORFGBG: '15;0', ...env },
  })
  if (!r.stdout) throw new Error(`cli-screenshots: no output from ${argv.join(' ')}: ${r.stderr || r.error}`)
  return r.stdout
}

/** Normalises the captured terminal stream: CRLF, carriage-return redraws (spinners), the temporary paths and port. */
function clean(s) {
  const tmpReal = spawnSync('realpath', [TMP], { encoding: 'utf8' }).stdout.trim() || TMP
  return s
    .replace(/\r\n/g, '\n')
    .split('\n').map((l) => l.split('\r').filter((x) => x.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').length).pop() ?? '').join('\n')
    .replace(/\x1b\[[0-9;]*[ABCDEFGHJKST]/g, '') // cursor moves and line clears
    .replace(/\^[CD](\x08\x08)?/g, '') // the pty's echo of Ctrl-C and of the end of /dev/null
    .replaceAll(`node ${join(ROOT, 'src/cli.ts')}`, 'npx separe-server').replaceAll(`${ROOT}/`, '')
    .replaceAll(`${tmpReal}/`, '~/').replaceAll(`${TMP}/`, '~/')
    .replaceAll(info.url, URL_SHOWN).replaceAll(info.url.replace('localhost', '127.0.0.1'), URL_SHOWN)
    .replace(/(localhost%3A)\d+/g, '$14400')
    .replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '')
}


/** SGR colours and styles to spans: 0 1 2 3 4 22 23 24 30–37 39 90–97, 38;5;n and 38;2;r;g;b. */
function ansiToHtml(s) {
  let st = {}, html = ''
  const open = () => {
    const css = [st.fg && `color:${st.fg}`, st.bold && 'font-weight:500;color:' + (st.fg ?? '#FFFFFF'), st.dim && 'opacity:.62', st.italic && 'font-style:italic', st.underline && 'text-decoration:underline;text-underline-offset:3px'].filter(Boolean).join(';')
    return css ? `<span style="${css}">` : '<span>'
  }
  for (const part of s.split(/(\x1b\[[0-9;]*m)/)) {
    const m = /^\x1b\[([0-9;]*)m$/.exec(part)
    // Half blocks (the logo) are drawn as cells, so they fill the line height like in a terminal.
    if (!m) { if (part) html += open() + esc(part).replace(/[▀▄█]/g, (b) => `<i class="b${'▀▄█'.indexOf(b)}"></i>`) + '</span>'; continue }
    const codes = (m[1] || '0').split(';').map(Number)
    for (let i = 0; i < codes.length; i++) {
      const k = codes[i]
      if (k === 0) st = {}
      else if (k === 1) st.bold = true
      else if (k === 2) st.dim = true
      else if (k === 22) { st.bold = false; st.dim = false }
      else if (k === 3) st.italic = true
      else if (k === 23) st.italic = false
      else if (k === 4) st.underline = true
      else if (k === 24) st.underline = false
      else if (k >= 30 && k <= 37) st.fg = ANSI16[k - 30]
      else if (k >= 90 && k <= 97) st.fg = ANSI16[k - 90 + 8]
      else if (k === 39) st.fg = undefined
      else if (k === 38 && codes[i + 1] === 5) { st.fg = c256(codes[i + 2]); i += 2 }
      else if (k === 38 && codes[i + 1] === 2) { st.fg = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`; i += 4 }
    }
  }
  return html
}

/** The terminal frame: ink ground (brand/README.md: terminals are ink #0D1026), DM Mono, a title bar without buttons. */
function page(title, shown, body, wrap, dir) {
  const font = (f) => pathToFileURL(join(ROOT, 'admin/src/fonts', f)).href
  return `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: 'DM Mono'; src: url('${font('dm-mono-400.woff2')}') format('woff2'); font-weight: 400; }
@font-face { font-family: 'DM Mono'; src: url('${font('dm-mono-500.woff2')}') format('woff2'); font-weight: 500 700; }
@font-face { font-family: 'Funnel Display'; src: url('${font('funnel-display.woff2')}') format('woff2'); font-weight: 300 800; }
html, body { margin: 0; background: transparent; }
.frame { display: inline-block; margin: 0; min-width: 920px; ${wrap ? 'width: 920px;' : 'width: max-content; max-width: calc(132ch + 44px);'} font: 400 13.5px/1.5 'DM Mono', ui-monospace, monospace; border-radius: 14px; overflow: hidden; background: #0D1026; box-shadow: inset 0 0 0 1px #262C58; }
.bar { height: 38px; display: flex; align-items: center; justify-content: center; border-bottom: 1px solid #1E2350; background: #151938;
  font: 600 13px/1 'Funnel Display', sans-serif; letter-spacing: -.005em; color: #A3A9C6; }
pre { margin: 0; padding: 18px 22px 22px; font: 400 13.5px/1.5 'DM Mono', ui-monospace, monospace; color: #D3D7EC; white-space: pre-wrap; word-break: ${wrap ? 'break-all' : 'normal'}; }
i[class^=b] { display: inline-block; width: 1ch; height: 1.5em; vertical-align: top; }
.b0 { background: linear-gradient(currentColor 50%, transparent 50%); } .b1 { background: linear-gradient(transparent 50%, currentColor 50%); } .b2 { background: currentColor; }
.cmd { color: #FFFFFF; } .ps { color: #AFC0FF; }
</style><div class="frame"><div class="bar">${esc(title)}</div><pre><span class="ps">${esc(dir)} $</span> <span class="cmd">${esc(shown)}</span>\n\n${body}</pre></div>`
}

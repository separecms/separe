// The brand stays in one place: brand/build.mjs writes brand/tokens.json; the Studio theme (admin/src/index.css), the
// Studio's inline mark (brand-geometry.ts), the CLI palette and terminal logo (sdk/cli/tty.ts) must match it, and the Studio's key
// colour pairs must pass WCAG 2.2 AA in both themes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { PALETTE, sgr, tint, banner, colorDepth, colorEnabled, bannerAllowed, styleHelp, LOGO, LOGO_COMPACT } from '../sdk/cli/tty.ts'
import { brandPage, MARK_SVG } from '../sdk/cli/brand-page.ts'

const root = new URL('../', import.meta.url)
const tokens = JSON.parse(readFileSync(new URL('brand/tokens.json', root), 'utf8'))
const css = readFileSync(new URL('admin/src/index.css', root), 'utf8')

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`)
  assert.ok(start >= 0, `${selector} block in index.css`)
  const body = css.slice(start, css.indexOf('}', start))
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map(([, k, v]) => [k, v.toUpperCase()]))
}
const lum = (h: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }

for (const [mode, selector] of [['light', ':root'], ['dark', '.dark']] as const) {
  test(`brand: index.css ${selector} matches brand/tokens.json ${mode}`, () => {
    const vars = block(selector)
    for (const [k, v] of Object.entries(tokens[mode] as Record<string, string>)) assert.equal(vars[k], v.toUpperCase(), `--${k}`)
    assert.equal(vars.mark, tokens.mark[mode].fg.toUpperCase(), '--mark')
    assert.equal(tokens.mark[mode].accent, tokens.mark[mode].fg, 'the Cobalt Room mark is one colour')
  })

  test(`brand: Studio ${mode} theme passes WCAG AA on the key pairs`, () => {
    const vars = block(selector)
    const pairs: [string, string, number][] = [
      ['foreground', 'background', 4.5], ['foreground', 'card', 4.5], ['foreground', 'popover', 4.5], ['muted-foreground', 'background', 4.5],
      ['muted-foreground', 'muted', 4.5], ['muted-foreground', 'card', 4.5], ['primary-foreground', 'primary', 4.5],
      ['secondary-foreground', 'secondary', 4.5], ['accent-foreground', 'accent', 4.5], ['brand-foreground', 'brand', 4.5],
      ['brand', 'background', 4.5], ['destructive', 'background', 4.5], ['destructive', 'card', 4.5], ['success', 'background', 4.5],
      ['success', 'card', 4.5], ['warning', 'background', 4.5], ['warning', 'card', 4.5], ['ring', 'background', 3], ['primary', 'background', 3],
      ['sidebar-foreground', 'sidebar', 4.5], ['sidebar-accent-foreground', 'sidebar-accent', 4.5], ['sidebar-primary', 'sidebar', 3],
      ['mark', 'background', 3], ['mark', 'sidebar', 3], ['ring', 'card', 3], ['ring', 'sidebar', 3],
    ]
    const failing = pairs.map(([a, b, min]) => [a, b, min, contrast(vars[a], vars[b])] as const).filter(([, , min, r]) => r < min)
    assert.deepEqual(failing.map(([a, b, min, r]) => `${a} on ${b}: ${r.toFixed(2)} < ${min}`), [])
  })
}

// TES-779: the calm Studio. index.css derives every step from three inputs and the contrast value with the same
// percentages as brand/build.mjs (CALM_STEPS, CALM_DARK); calmTokens() mirrors CSS color-mix(in oklab) and its values match
// Chromium's; every text pair passes AA at standard and high contrast, the input edge passes 3:1 at high contrast, and
// the surfaces, lines and accent tint stand out from the page at least as much as Classic's.
const calmCss = (selector: string) => {
  const start = css.indexOf(`${selector} {`)
  assert.ok(start >= 0, `${selector} block in index.css`)
  return css.slice(start, css.indexOf('}', start))
}
/** brand/build.mjs has no types: a non-literal specifier keeps the typecheck from asking for a declaration file. */
const BRAND_BUILD: string = '../brand/build.mjs'

test('brand: the calm inputs and derivations in index.css match brand/build.mjs', async () => {
  const { STUDIO_CALM, CALM_STEPS, CALM_DARK } = await import(BRAND_BUILD)
  const light = calmCss('html[data-calm]'), dark = calmCss('html[data-calm].dark')
  for (const [body, inp] of [[light, STUDIO_CALM.light], [dark, STUDIO_CALM.dark]] as const) {
    for (const k of ['base', 'ink', 'accent'] as const) assert.match(body, new RegExp(`--calm-${k}: ${inp[k].toLowerCase()};`), `--calm-${k}`)
  }
  for (const [k, [from, pct, high, into]] of Object.entries(CALM_STEPS as Record<string, [string, number, number, string]>)) {
    assert.ok(light.includes(`--${k}: color-mix(in oklab, var(--calm-${from}) calc(${pct}% + ${high}% * var(--calm-contrast)), var(--calm-${into}));`), `--${k}`)
  }
  for (const [k, pct] of Object.entries(CALM_DARK as Record<string, number>)) {
    const [from, , high] = CALM_STEPS[k], into = k === 'surface-1' ? STUDIO_CALM.dark.sidebarBase.toLowerCase() : 'var(--calm-base)'
    assert.ok(dark.includes(`--${k}: color-mix(in oklab, var(--calm-${from}) calc(${pct}% + ${high}% * var(--calm-contrast)), ${into});`), `dark --${k}`)
  }
  assert.doesNotMatch(css, /in oklch/, 'calm greys mix in OKLab: an OKLCH mix of two near-greys gives them a hue')
  assert.match(css, /html\[data-calm="high"\] \{ --calm-contrast: 1; \}/)
  // Every calm rule is scoped to html[data-calm]: Classic is the CSS without them.
  const calmPart = css.slice(css.indexOf('html[data-calm] {'), css.indexOf('/* Self-hosted brand fonts'))
  for (const rule of calmPart.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((r) => r.trim()).filter(Boolean)) {
    for (const sel of rule.slice(0, rule.indexOf('{')).split(',')) assert.match(sel.trim(), /^html\[data-calm/, sel.trim())
  }
})

test('brand: the calm tokens, standard and high contrast, pass AA and match tokens.json', async () => {
  const { calmTokens, calmAudit, calmNontextAudit, mixOklab } = await import(BRAND_BUILD)
  // The values Chromium's color-mix gives (measured in the Studio).
  assert.deepEqual(['surface-1', 'surface-2', 'line-2', 'text-2', 'text-3', 'accent-tint', 'accent-text'].map((k) => calmTokens('light', 0)[k]), ['#F7F7F8', '#EFF0F2', '#CACCD2', '#464A5D', '#616576', '#E0E8FD', '#2435AD'])
  assert.deepEqual(['surface-1', 'surface-2', 'line-2', 'text-2', 'text-3', 'accent-tint', 'accent-text'].map((k) => calmTokens('dark', 0)[k]), ['#0D0D0F', '#232325', '#3A3A3C', '#A8A8AB', '#8C8C8E', '#252730', '#BCCAFC'])
  assert.deepEqual(['surface-1', 'line-2', 'text-2', 'accent-tint'].map((k) => calmTokens('light', 1)[k]), ['#EFF0F2', '#7A7D8C', '#161A2F', '#CFDBFB'])
  assert.equal(mixOklab('#000000', 0, '#FFFFFF'), '#FFFFFF')
  // Greys stay grey: no red or green cast in the dark steps.
  for (const k of ['surface-1', 'surface-2', 'surface-3', 'line-1', 'line-2']) {
    const [r, g] = [1, 3].map((i) => parseInt(calmTokens('dark', 0)[k].slice(i, i + 2), 16))
    assert.ok(r <= g, `dark ${k} ${calmTokens('dark', 0)[k]} has no red cast`)
  }
  for (const [mode, level] of [['light', 0], ['dark', 0], ['light', 1], ['dark', 1]] as const) {
    const rows = calmAudit(mode, level) as { pair: string; ratio: number; min: number; pass: boolean }[]
    assert.deepEqual(rows.filter((r) => !r.pass).map((r) => `${mode}/${level}: ${r.pair} ${r.ratio} < ${r.min}`), [])
    if (!level) assert.deepEqual((calmNontextAudit(mode) as { pair: string; ratio: number; classic: number; pass: boolean }[]).filter((r) => !r.pass).map((r) => `${mode}: ${r.pair} ${r.ratio} < Classic ${r.classic}`), [])
    assert.deepEqual(tokens.calm[`${mode}${level ? 'High' : ''}`], calmTokens(mode, level), 'brand/tokens.json is current (node brand/build.mjs)')
  }
  // The proposal's table: the active item and the sidebar labels.
  assert.ok(contrast(calmTokens('light', 0)['accent-text'], calmTokens('light', 0)['accent-tint']) > 7)
  assert.ok(contrast(calmTokens('dark', 0)['text-3'], calmTokens('dark', 0)['surface-1']) > 5.5)
})

test('brand: the Studio draws the generated mark', () => {
  const geo = readFileSync(new URL('admin/src/components/app/brand-geometry.ts', root), 'utf8')
  const svg = readFileSync(new URL('brand/mark.svg', root), 'utf8')
  const d = svg.match(/<path d="([^"]+)"/)![1]
  assert.ok(geo.includes(JSON.stringify(d)), 'brand-geometry.ts has the mark path from brand/mark.svg')
})

test('brand: the CLI palette matches brand/tokens.json', () => {
  for (const [role, t] of Object.entries(tokens.ansi.roles as Record<string, { ansi16: number; ansi256: number; truecolor: string; ansi256OnLight: number; truecolorOnLight: string }>)) {
    const p = PALETTE[role as keyof typeof PALETTE]
    assert.ok(p, role)
    assert.deepEqual([p.ansi16, ...p.dark, ...p.light], [t.ansi16, t.ansi256, t.truecolor, t.ansi256OnLight, t.truecolorOnLight], role)
  }
})

test('brand: CLI colour depth, fallbacks and tinting', () => {
  assert.equal(colorDepth({ COLORTERM: 'truecolor' }), 24)
  assert.equal(colorDepth({ TERM: 'xterm-256color' }), 8)
  assert.equal(colorDepth({ TERM: 'xterm' }), 4)
  assert.equal(sgr('brand', 24, false), '\x1b[38;2;175;192;255m', 'sky on a dark terminal')
  assert.equal(sgr('brand', 24, true), '\x1b[38;2;43;63;216m', 'cobalt on a light terminal')
  assert.equal(sgr('brand', 8, false), '\x1b[38;5;147m')
  assert.equal(sgr('brand', 4, false), '\x1b[94m')
  assert.equal(sgr('error', 8, false), '\x1b[38;5;210m')
  assert.equal(sgr('success', 4, false), '\x1b[32m')
  // Off: text is unchanged (piped output, NO_COLOR, tests).
  const text = '✓ Deployed\n  ✖ a.b  broken\n  ! careful\n  hint: do this\nplain ! not a glyph'
  assert.equal(tint(text, false), text)
  const on = tint(text, true)
  assert.equal(on.replace(/\x1b\[[0-9;]*m/g, ''), text, 'tinting only adds escape codes')
  assert.equal((on.match(/\x1b\[[0-9;]*m/g) ?? []).length, 8, 'four leading glyphs, each opened and closed')
  assert.ok(on.endsWith('plain ! not a glyph'), 'only a leading glyph is tinted')
  // URLs: brand and underlined, sentence punctuation and brackets outside.
  const url = tint('Open https://cms.example.com/admin/. Or (http://localhost:4400)', true)
  assert.equal(url.replace(/\x1b\[[0-9;]*m/g, ''), 'Open https://cms.example.com/admin/. Or (http://localhost:4400)')
  assert.ok(url.includes(`${sgr('brand')}\x1b[4mhttps://cms.example.com/admin/\x1b[24m\x1b[39m.`))
  assert.ok(url.includes(`\x1b[4mhttp://localhost:4400\x1b[24m\x1b[39m)`))
  const json = JSON.stringify({ url: 'https://cms.example.com', ok: true }, null, 2) + '\n'
  assert.equal(tint(json, true), json, 'JSON is never tinted (--json with FORCE_COLOR)')
})

test('brand: CLI colour follows NO_COLOR, FORCE_COLOR, TERM=dumb and the terminal', () => {
  assert.equal(colorEnabled(true, {}), true)
  assert.equal(colorEnabled(false, {}), false, 'piped output is plain')
  assert.equal(colorEnabled(undefined, {}), false)
  assert.equal(colorEnabled(true, { NO_COLOR: '1' }), false)
  assert.equal(colorEnabled(true, { TERM: 'dumb' }), false)
  assert.equal(colorEnabled(true, { FORCE_COLOR: '0' }), false)
  assert.equal(colorEnabled(false, { FORCE_COLOR: '1' }), true, 'FORCE_COLOR colours a pipe (screenshots, CI)')
  assert.equal(colorEnabled(false, { FORCE_COLOR: '3', NO_COLOR: '1' }), true, 'FORCE_COLOR wins, as in Node')
  assert.equal(bannerAllowed(true, {}), true)
  assert.equal(bannerAllowed(false, { FORCE_COLOR: '3' }), false, 'never a banner in piped output, even with colour forced')
  assert.equal(bannerAllowed(true, { TERM: 'dumb' }), false)
})

test('brand: the terminal logo is the generated mark, at most six lines', () => {
  assert.deepEqual([...LOGO], tokens.terminal.mark, 'sdk/cli/tty.ts LOGO matches brand/tokens.json terminal.mark (node brand/build.mjs)')
  assert.ok(LOGO.length <= 6)
  const full = banner('1.2.3', 'Subtitle', { isTTY: true, color: true })!
  const plain = full.replace(/\x1b\[[0-9;]*m/g, '')
  assert.equal(plain.split('\n').length, 6)
  assert.match(plain, /███ {6}███ {3}Separe 1\.2\.3/)
  assert.match(plain, /███ ▄██▄ ███ {3}Subtitle/)
  // The claim never stands alone: the category line is under it, or replaces it on one line.
  assert.match(banner('1.2.3', undefined, { isTTY: true, color: true })!.replace(/\x1b\[[0-9;]*m/g, ''), /For what you publish\. And what you don't\.\n.* {3}Open-source content platform and headless CMS\n/)
  assert.equal(banner('1.2.3', undefined, { isTTY: true, color: false }), '  Separe 1.2.3 · Open-source content platform and headless CMS')
  const compact = banner('1.2.3', 'doctor', { isTTY: true, compact: true, color: true })!.replace(/\x1b\[[0-9;]*m/g, '')
  assert.deepEqual(compact.split('\n'), [`  ${LOGO_COMPACT[0]}  Separe 1.2.3`, `  ${LOGO_COMPACT[1]}  doctor`])
  // TES-811: without colour (NO_COLOR, --no-color) the solid blocks give way to the one-line title.
  assert.equal(banner('1.2.3', 'Subtitle', { isTTY: true, color: false }), '  Separe 1.2.3 · Subtitle')
  assert.equal(banner('1.2.3', 'doctor', { isTTY: true, compact: true, color: false }), '  Separe 1.2.3 · doctor')
  // The banner never appears in piped output (the test runner's stdout is not a terminal).
  assert.equal(banner('1.0.0', undefined, { isTTY: false }), null)
  if (!process.stdout.isTTY) assert.equal(banner('1.0.0'), null)
  // create-separe (a standalone package) draws the same compact mark.
  const create = readFileSync(new URL('packages/create-separe/index.mjs', root), 'utf8')
  for (const l of LOGO_COMPACT) assert.ok(create.includes(`'${l}'`), `create-separe draws ${l}`)
})

test('brand: help styling colours command names only on a colour terminal', () => {
  const help = 'Usage:\n  separe schema diff|deploy|pull   schema as code\n  npx separe-server init   a server\n  Target: --url'
  assert.equal(styleHelp(help, false), help)
  const on = styleHelp(help, true)
  assert.equal(on.replace(/\x1b\[[0-9;]*m/g, ''), help)
  assert.ok(on.includes(`${sgr('brand')}separe schema diff|deploy|pull\x1b[39m`))
  assert.ok(on.includes(`${sgr('brand')}npx separe-server init\x1b[39m`))
  assert.ok(on.startsWith('\x1b[1mUsage:\x1b[22m'))
})

test('brand: piped and --json CLI output stays plain', () => {
  const run = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('sdk/cli/client.ts', root)), ...args], {
    encoding: 'utf8', env: { ...process.env, SEPARE_CLIENT_ONLY: '1', SEPARE_ENV_FILE: 'none', FORCE_COLOR: '', NO_COLOR: '', ...env },
  })
  const help = run(['help'])
  assert.equal(help.status, 0)
  assert.doesNotMatch(help.stdout, /\x1b\[/, 'no escape codes in piped help')
  assert.doesNotMatch(help.stdout, /▄▄████▄▄/, 'no logo in piped help')
  const json = run(['doctor', '--json', '--url', 'http://127.0.0.1:9', '--project', 'p'], { FORCE_COLOR: '3' })
  assert.doesNotMatch(json.stdout, /\x1b\[|▄▀▀▀▄/, '--json output has no colour or banner, even with FORCE_COLOR')
  assert.doesNotThrow(() => JSON.parse(json.stdout), 'doctor --json prints JSON')
})

test('brand: the sign-in and OAuth pages draw the generated mark', () => {
  const svg = readFileSync(new URL('brand/mark.svg', root), 'utf8')
  const d = svg.match(/<path d="([^"]+)"/)![1]
  const circle = svg.match(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/)!
  assert.ok(MARK_SVG.includes(`d="${d}"`))
  assert.ok(MARK_SVG.includes(`cx="${circle[1]}" cy="${circle[2]}" r="${circle[3]}"`))
  const page = brandPage('<Signed in>', 'a & b')
  assert.ok(page.includes('&#60;Signed in&#62;') && page.includes('a &#38; b'), 'title and message are escaped')
  assert.ok(page.includes(tokens.light.primary) && page.includes(tokens.dark.background), 'Cobalt Room colours')
})

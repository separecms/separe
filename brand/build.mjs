#!/usr/bin/env node
// Generates every brand asset from one geometry and one palette. Usage: node brand/build.mjs
// Writes the SVGs, PNGs, favicon.ico, og image, org avatar and tokens.json (with the terminal mark) here; the Studio's icons to admin/public/brand/; and the
// mark and wordmark geometry the Studio draws inline to admin/src/components/app/brand-geometry.ts. The wordmark
// outlines come from wordmarks.json (made by tools/outline.py), so nothing depends on an installed font.
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import sharp from 'sharp'

const ROOT = resolve(import.meta.dirname, '..')
const BRAND = resolve(ROOT, 'brand')
const PUBLIC = resolve(ROOT, 'admin/public/brand')
const WM = JSON.parse(readFileSync(resolve(BRAND, 'wordmarks.json'), 'utf8'))
const n = (v) => +v.toFixed(2)

// ------------------------------------------------------------------ palette (Direction C · Cobalt Room)
// Chosen by the owner on 2026-11-13 (the website prototype), applied to the product on 2026-11-14.
export const PALETTE = {
  'cobalt-600': ['#2B3FD8', 'Cobalt: the mark, primary buttons, links, focus, the field'],
  'cobalt-800': ['#1A2896', 'Cobalt text on haze: the active navigation item (light)'],
  'cobalt-900': ['#141E6B', 'Deep cobalt: the field\'s gradient end, hover, print'],
  'cobalt-100': ['#E5E9FF', 'Haze: active navigation, tints, secondary text on the field'],
  'sky-300': ['#AFC0FF', 'Sky: brand, links, focus and primary actions on dark surfaces; graphics on the field'],
  'ink-950': ['#0D1026', 'Ink: text, terminals'],
  'slate-600': ['#545A70', 'Slate: muted text'],
  'slate-200': ['#E0E3EE', 'Line: borders'],
  'chalk-50': ['#F4F5F9', 'Chalk: muted surfaces'],
  white: ['#FFFFFF', 'White: page, the mark on the field and on dark'],
}
const P = Object.fromEntries(Object.entries(PALETTE).map(([k, [hex]]) => [k, hex]))

/** Mark inks. The Cobalt Room mark is one colour: `fg` draws the arch and `accent` the table, always the same ink. */
export const INKS = {
  light: { fg: P['cobalt-600'], accent: P['cobalt-600'] },
  dark: { fg: P.white, accent: P.white },
  icon: { bg: P['cobalt-600'], fg: P.white, accent: P.white },
}

/** Studio tokens (shadcn names in admin/src/index.css plus success, warning and brand). test/brand.test.ts
 * checks that index.css matches these and that the key pairs pass WCAG AA. */
export const STUDIO = {
  light: {
    background: '#FFFFFF', foreground: '#0D1026', card: '#FFFFFF', 'card-foreground': '#0D1026', popover: '#FFFFFF', 'popover-foreground': '#0D1026',
    primary: '#2B3FD8', 'primary-foreground': '#FFFFFF', secondary: '#F4F5F9', 'secondary-foreground': '#0D1026',
    muted: '#F4F5F9', 'muted-foreground': '#545A70', accent: '#E5E9FF', 'accent-foreground': '#1A2896',
    destructive: '#C8261C', success: '#0F7B47', warning: '#9A5800', border: '#E0E3EE', input: '#CBD0E0', ring: '#2B3FD8',
    brand: '#2B3FD8', 'brand-foreground': '#FFFFFF',
    sidebar: '#F7F8FC', 'sidebar-foreground': '#0D1026', 'sidebar-primary': '#2B3FD8', 'sidebar-primary-foreground': '#FFFFFF', 'sidebar-accent': '#E5E9FF', 'sidebar-accent-foreground': '#1A2896', 'sidebar-border': '#E0E3EE',
  },
  dark: {
    // Neutral near-black surfaces (as before the rebrand, without the warm tint); cobalt only as the accent.
    background: '#111113', foreground: '#EDEDF0', card: '#19191C', 'card-foreground': '#EDEDF0', popover: '#1B1B1F', 'popover-foreground': '#EDEDF0',
    primary: '#AFC0FF', 'primary-foreground': '#0C1440', secondary: '#232327', 'secondary-foreground': '#EDEDF0',
    muted: '#232327', 'muted-foreground': '#A3A3AD', accent: '#1D2350', 'accent-foreground': '#DCE3FF',
    destructive: '#F2867A', success: '#6FCF97', warning: '#F0B65A', border: '#2A2A30', input: '#38383F', ring: '#AFC0FF',
    brand: '#AFC0FF', 'brand-foreground': '#0C1440',
    sidebar: '#141416', 'sidebar-foreground': '#EDEDF0', 'sidebar-primary': '#AFC0FF', 'sidebar-primary-foreground': '#0C1440', 'sidebar-accent': '#1D2350', 'sidebar-accent-foreground': '#DCE3FF', 'sidebar-border': '#26262B',
  },
}

/**
 * TES-779: the calm Studio (html[data-calm] in admin/src/index.css). Each theme is three inputs (base, ink, accent) and
 * one contrast value (0 standard, 1 high); every surface, line and text step is mixed from them in OKLab (not OKLCH:
 * two near-greys have no hue, and an OKLCH mix then gave the dark greys a red cast), so a new accent or the
 * high-contrast setting needs no new table. CALM_STEPS: token → [input, % of it mixed into the other input, % added at
 * high contrast, the other input]; CALM_DARK sets the dark theme's own % where dark needs a larger step to show. The
 * surfaces, lines and the accent tint stand out from the page at least as much as Classic's (CALM_NONTEXT). The CSS is
 * what the browser renders; calmTokens() mirrors CSS color-mix() so tokens.json carries the values and
 * test/brand.test.ts checks the CSS and the contrast.
 */
export const STUDIO_CALM = {
  light: { base: P.white, ink: P['ink-950'], accent: P['cobalt-600'] },
  dark: { base: '#111113', ink: '#EDEDF0', accent: P['sky-300'], sidebarBase: '#0C0C0E' },
}
export const CALM_STEPS = {
  'surface-1': ['ink', 3, 2.5, 'base'], // dark: CALM_DARK['surface-1'] % over sidebarBase
  'surface-2': ['ink', 5.5, 3.5, 'base'],
  'surface-3': ['ink', 9, 5, 'base'],
  'line-1': ['ink', 11, 23, 'base'],
  'line-2': ['ink', 19, 31, 'base'],
  'text-2': ['ink', 72, 23, 'base'],
  'text-3': ['ink', 60, 35, 'base'],
  'accent-tint': ['accent', 13, 7, 'base'],
  'accent-text': ['accent', 78, 0, 'ink'],
}
/** The dark theme's own standard % (the high-contrast % of CALM_STEPS is added on top). */
export const CALM_DARK = { 'surface-1': 0.5, 'surface-2': 10, 'surface-3': 13.5, 'line-1': 15, 'line-2': 22, 'accent-tint': 15 }

/** CLI roles: [ANSI 16 SGR code, truecolor on dark terminals, truecolor on light]. sdk/cli/tty.ts uses these values.
 * Cobalt itself is too dark for text on a dark terminal (2.8 : 1 on black), so dark terminals get sky. */
export const ANSI = {
  brand: [94, '#AFC0FF', '#2B3FD8'], accent: [34, '#6E80F5', '#141E6B'], success: [32, '#6FCF97', '#0F7B47'],
  warning: [33, '#F0B65A', '#9A5800'], error: [31, '#F2867A', '#C8261C'], muted: [90, '#A3A9C6', '#545A70'],
}

// ------------------------------------------------------------------ the mark (32-unit grid)
// A separate room seen through its doorway: one 6-unit band bent into an arch around a round table. Centre line: legs
// at x 7 and 25 standing on y 25, arch centre y 16 with radius 9, round caps. Ink spans 4..28 on both axes. The table
// is a disc of radius 4 at (16, 20): the former favicon hint is the master drawing, so one geometry holds from 16 px up.
const ARCH = { left: 7, right: 25, base: 25, cy: 16, width: 6 }
const R = (ARCH.right - ARCH.left) / 2
export const MARK = {
  band: { d: `M${ARCH.left} ${ARCH.base}V${ARCH.cy}a${R} ${R} 0 0 1 ${2 * R} 0v${ARCH.base - ARCH.cy}`, width: ARCH.width },
  table: { cx: 16, cy: 20, r: 4 },
}
const drawMark = ({ fg, accent, cls = false }) => {
  const t = MARK.table
  const stroke = cls ? 'class="s"' : `stroke="${fg}"`
  const fill = cls ? 'class="a"' : `fill="${accent}"`
  return `<path d="${MARK.band.d}" fill="none" ${stroke} stroke-width="${MARK.band.width}" stroke-linecap="round"/><circle cx="${t.cx}" cy="${t.cy}" r="${t.r}" ${fill}/>`
}
const svg = (body, viewBox = '0 0 32 32', extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"${extra}>${body}</svg>\n`
/** Follows the viewer's colour scheme (README on GitHub, browser tab). */
const adaptive = () => svg(
  `<style>.s{stroke:${INKS.light.fg}}.a{fill:${INKS.light.accent}}@media (prefers-color-scheme:dark){.s{stroke:${INKS.dark.fg}}.a{fill:${INKS.dark.accent}}}</style>` +
  drawMark({ cls: true }))
/** The app icon: the white mark at 62 % of a 7.2-radius squircle of flat cobalt. */
const appIcon = () => svg(`<rect width="32" height="32" rx="7.2" fill="${INKS.icon.bg}"/><g transform="translate(6.08 6.08) scale(0.62)">${drawMark(INKS.icon)}</g>`)

/** The GitHub organization avatar: a full-bleed square of cobalt (GitHub rounds and frames it itself), the white mark
 * at 0.8 scale so the ink keeps 20 % padding and still reads at 20 px. */
const AVATAR = { scale: 0.8 }
const avatar = () => {
  const k = AVATAR.scale, t = n(16 - 16 * k)
  return svg(`<rect width="32" height="32" fill="${INKS.icon.bg}"/><g transform="translate(${t} ${t}) scale(${k})">${drawMark(INKS.icon)}</g>`)
}

// ------------------------------------------------------------------ wordmark and lockups
// Outlines are in units of 1/100 em with the baseline at y 0; 0.01 units is plenty of precision.
const round = (d) => d.replace(/-?\d*\.?\d+(?:e-?\d+)?/g, (m) => String(n(+m)))
const WORD = Object.fromEntries(Object.entries(WM).map(([k, v]) => [k, { ...v, paths: v.paths.map((p) => ({ ...p, d: round(p.d) })) }]))
function bounds(paths) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  const X = (v) => { x0 = Math.min(x0, v); x1 = Math.max(x1, v) }, Y = (v) => { y0 = Math.min(y0, v); y1 = Math.max(y1, v) }
  for (const { d } of paths) {
    // absolute M/L/Q/C/H/V/Z (fontTools SVGPathPen); control points bound the curve, which is close enough for a viewBox
    for (const [, cmd, args] of d.matchAll(/([MLQCHVZ])([^MLQCHVZ]*)/g)) {
      const v = (args.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number)
      if (cmd === 'H') v.forEach(X); else if (cmd === 'V') v.forEach(Y); else for (let i = 0; i + 1 < v.length; i += 2) { X(v[i]); Y(v[i + 1]) }
    }
  }
  return [x0, y0, x1, y1].map(n)
}
const wordBody = (id, { fg, accent }) => WORD[id].paths.map((p) => `<path d="${p.d}" fill="${p.role === 'accent' ? accent : fg}"/>`).join('')
function wordmark(id, inks, pad = 2) {
  const [x0, y0, x1, y1] = bounds(WORD[id].paths)
  return svg(wordBody(id, inks), `${n(x0 - pad)} ${n(y0 - pad)} ${n(x1 - x0 + 2 * pad)} ${n(y1 - y0 + 2 * pad)}`)
}
// Lockup: the wordmark's x-height is 0.56 of the mark's 24-unit ink height, centred on the mark, 8 units to its right.
export const LOCKUP = { ratio: 0.56, gap: 8 }
function lockupParts(id) {
  const m = WORD[id]
  const k = (24 * LOCKUP.ratio) / m.xHeight
  const base = 16 + (m.xHeight * k) / 2
  const [x0, y0, x1, y1] = bounds(m.paths)
  const tx = 28 + LOCKUP.gap - x0 * k
  const top = Math.min(4, base + y0 * k) - 1, bottom = Math.max(28, base + y1 * k) + 1
  return { k: n(k), tx: n(tx), base: n(base), viewBox: `3 ${n(top)} ${n(tx + x1 * k - 3 + 1)} ${n(bottom - top)}` }
}
function lockup(id, inks) {
  const L = lockupParts(id)
  return svg(drawMark(inks) + `<g transform="translate(${L.tx} ${L.base}) scale(${L.k})">${wordBody(id, { fg: inks.word, accent: inks.accent })}</g>`, L.viewBox)
}

// ------------------------------------------------------------------ og / social image (1200 × 630)
// The cobalt field deepening to deep cobalt (as the website's flow band), the white lockup, the claim in white and the category line in haze.
function ogImage() {
  const W = 1200, H = 630, I = INKS.icon
  const L = lockupParts('wordmark')
  const [vx, vy, vw, vh] = L.viewBox.split(' ').map(Number)
  const s = 180 / vh, lw = vw * s
  const ts = 0.52, cs = 0.27, tw = WORD.tagline.advance * ts, cw = WORD.category.advance * cs
  const lx = (W - lw) / 2 - vx * s, ly = 130 - vy * s
  return svg(
    `<defs><linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="${I.bg}"/><stop offset="1" stop-color="${P['cobalt-900']}"/></linearGradient>` +
    `<radialGradient id="glow" cx="0.5" cy="0.42" r="0.55"><stop offset="0" stop-color="${P['sky-300']}" stop-opacity="0.18"/><stop offset="1" stop-color="${P['sky-300']}" stop-opacity="0"/></radialGradient></defs>` +
    `<rect width="${W}" height="${H}" fill="url(#bg)"/><rect width="${W}" height="${H}" fill="url(#glow)"/>` +
    `<g transform="translate(${n(lx)} ${n(ly)}) scale(${n(s)})">${drawMark({ fg: I.fg, accent: I.accent })}<g transform="translate(${L.tx} ${L.base}) scale(${L.k})">${wordBody('wordmark', { fg: I.fg, accent: I.accent })}</g></g>` +
    `<g transform="translate(${n((W - tw) / 2)} 425) scale(${ts})">${wordBody('tagline', { fg: P.white, accent: P.white })}</g>` +
    `<g transform="translate(${n((W - cw) / 2)} 484) scale(${cs})">${wordBody('category', { fg: P['cobalt-100'], accent: P['cobalt-100'] })}</g>` +
    `<rect x="${(W - 64) / 2}" y="${H - 64}" width="64" height="3" rx="1.5" fill="${P['sky-300']}" opacity="0.8"/>`,
    `0 0 ${W} ${H}`, ` width="${W}" height="${H}"`)
}

// ------------------------------------------------------------------ the mark in a terminal
/** The mark rasterised from MARK onto a `px` × `px` grid over its 24-unit ink box (a cell is lit when at least half of
 * it is ink) and drawn with half blocks, two grid rows per text line. At 12 the 6-unit band is 3 cells, the table 4
 * and the gap between them 1, so the art is exact. sdk/cli/tty.ts prints it; test/brand.test.ts keeps it in sync. */
export function terminalMark(px = 12) {
  const unit = 24 / px, ss = 6
  const inside = (x, y) => {
    const leg = (lx) => Math.hypot(x - lx, y - Math.min(ARCH.base, Math.max(ARCH.cy, y)))
    const arc = y <= ARCH.cy ? Math.abs(Math.hypot(x - 16, y - ARCH.cy) - R) : Infinity
    return Math.min(leg(ARCH.left), leg(ARCH.right), arc) <= ARCH.width / 2 || Math.hypot(x - MARK.table.cx, y - MARK.table.cy) <= MARK.table.r
  }
  const grid = Array.from({ length: px }, (_, j) => Array.from({ length: px }, (_, i) => {
    let hit = 0
    for (let a = 0; a < ss; a++) for (let b = 0; b < ss; b++) if (inside(4 + (i + (a + 0.5) / ss) * unit, 4 + (j + (b + 0.5) / ss) * unit)) hit++
    return hit * 2 >= ss * ss
  }))
  const lines = []
  for (let j = 0; j < px; j += 2) lines.push(grid[j].map((t, i) => (t && grid[j + 1][i] ? '█' : t ? '▀' : grid[j + 1][i] ? '▄' : ' ')).join('').trimEnd())
  return lines
}

// ------------------------------------------------------------------ colour helpers (tokens.json, contrast audit)
const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
const lum = (h) => { const [r, g, b] = hex2rgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
const CUBE = [0, 95, 135, 175, 215, 255]
/** Nearest xterm-256 colour by squared RGB distance; chromatic colours search only the 6×6×6 cube so a green never
 * lands on a grey, neutral ones also the 24 greys. */
export function ansi256(h) {
  const [r, g, b] = hex2rgb(h)
  const last = Math.max(r, g, b) - Math.min(r, g, b) > 40 ? 232 : 256
  let best = [1e9, 0]
  for (let i = 16; i < last; i++) {
    const c = i < 232 ? [CUBE[Math.floor((i - 16) / 36)], CUBE[Math.floor((i - 16) / 6) % 6], CUBE[(i - 16) % 6]] : Array(3).fill(8 + (i - 232) * 10)
    const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2
    if (d < best[0]) best = [d, i]
  }
  return best[1]
}
// OKLab as CSS Color 4 mixes it (color-mix(in oklab, a p%, b)): a straight line in L, a and b, so greys stay grey.
const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const toGamma = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
function oklab(h) {
  const [r, g, b] = hex2rgb(h).map((v) => toLinear(v / 255))
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), q = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * q, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * q, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * q]
}
function fromOklab([L, A, B]) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, q = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
  const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * q, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * q, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * q]
  return '#' + rgb.map((v) => Math.round(Math.min(1, Math.max(0, toGamma(v))) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()
}
/** CSS color-mix(in oklab, a p, b), p from 0 to 1. */
export function mixOklab(a, p, b) {
  const x = oklab(a), y = oklab(b)
  return fromOklab(x.map((v, i) => v * p + y[i] * (1 - p)))
}
/** The calm tokens of a theme (`contrast` 0 or 1): the steps, and the shadcn names the Studio uses mapped onto them. */
export function calmTokens(mode, contrast = 0) {
  const inp = STUDIO_CALM[mode]
  const t = { 'surface-0': inp.base, 'text-1': inp.ink }
  for (const [k, [from, pct, high, into]] of Object.entries(CALM_STEPS)) {
    const own = mode === 'dark' ? CALM_DARK[k] ?? pct : pct
    t[k] = mixOklab(inp[from], (own + high * contrast) / 100, mode === 'dark' && k === 'surface-1' ? inp.sidebarBase : inp[into])
  }
  return { ...t, background: t['surface-0'], card: t['surface-0'], popover: t['surface-0'], foreground: t['text-1'], muted: t['surface-2'], secondary: t['surface-2'],
    'muted-foreground': t['text-2'], border: t['line-1'], input: t['line-2'], accent: t['accent-tint'], 'accent-foreground': t['accent-text'], sidebar: t['surface-1'] }
}
/** The calm pairs: text 4.5 on every surface it sits on; the input edge 3 at high contrast (standard keeps Classic's). */
export const CALM_PAIRS = [
  ['text-1', 'surface-0', 4.5], ['text-1', 'surface-1', 4.5], ['text-1', 'surface-2', 4.5], ['text-1', 'surface-3', 4.5],
  ['text-2', 'surface-0', 4.5], ['text-2', 'surface-1', 4.5], ['text-2', 'surface-2', 4.5], ['text-3', 'surface-0', 4.5], ['text-3', 'surface-1', 4.5],
  ['accent-text', 'accent-tint', 4.5], ['accent-text', 'surface-0', 4.5], ['accent-text', 'surface-1', 4.5],
]
/** The calm surfaces, lines and accent tint against the page, each at least Classic's matching pair (calm, classic). */
export const CALM_NONTEXT = [
  [['surface-1', 'surface-0'], ['sidebar', 'background']], [['surface-2', 'surface-0'], ['muted', 'background']],
  [['line-1', 'surface-0'], ['border', 'background']], [['line-2', 'surface-0'], ['input', 'background']],
  [['accent-tint', 'surface-1'], ['sidebar-accent', 'sidebar']],
]
export const calmNontextAudit = (mode) => { const t = calmTokens(mode, 0), c = STUDIO[mode]; return CALM_NONTEXT.map(([[a, b], [x, y]]) => { const r = contrast(t[a], t[b]), min = contrast(c[x], c[y]); return { pair: `${a} on ${b}`, ratio: n(r), classic: n(min), pass: r >= min - 0.005 } }) }
export const CALM_HIGH_PAIRS = [...CALM_PAIRS, ['line-2', 'surface-0', 3], ['line-2', 'surface-1', 3]]
export const calmAudit = (mode, level) => { const t = calmTokens(mode, level); return (level ? CALM_HIGH_PAIRS : CALM_PAIRS).map(([a, b, min]) => { const r = contrast(t[a], t[b]); return { pair: `${a} on ${b}`, fg: t[a], bg: t[b], ratio: n(r), min, pass: r >= min } }) }

/** WCAG 2.2: 4.5 for text, 3 for UI components and large text. */
export const PAIRS = [
  ['foreground', 'background', 4.5], ['foreground', 'card', 4.5], ['muted-foreground', 'background', 4.5], ['muted-foreground', 'muted', 4.5],
  ['muted-foreground', 'card', 4.5], ['primary-foreground', 'primary', 4.5], ['secondary-foreground', 'secondary', 4.5], ['accent-foreground', 'accent', 4.5],
  ['brand-foreground', 'brand', 4.5], ['brand', 'background', 4.5], ['destructive', 'background', 4.5], ['destructive', 'card', 4.5],
  ['success', 'background', 4.5], ['warning', 'background', 4.5], ['ring', 'background', 3], ['primary', 'background', 3],
  ['sidebar-foreground', 'sidebar', 4.5], ['sidebar-accent-foreground', 'sidebar-accent', 4.5], ['sidebar-primary', 'sidebar', 3],
]
export const audit = (t) => PAIRS.map(([a, b, min]) => { const r = contrast(t[a], t[b]); return { pair: `${a} on ${b}`, fg: t[a], bg: t[b], ratio: n(r), min, pass: r >= min } })

// ------------------------------------------------------------------ ICO (PNG payloads, Vista and later)
function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length)
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4)
  let offset = head.length
  pngs.forEach(([size, buf], i) => {
    const e = 6 + 16 * i
    head.writeUInt8(size >= 256 ? 0 : size, e); head.writeUInt8(size >= 256 ? 0 : size, e + 1)
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6); head.writeUInt32LE(buf.length, e + 8); head.writeUInt32LE(offset, e + 12)
    offset += buf.length
  })
  return Buffer.concat([head, ...pngs.map(([, b]) => b)])
}

// ------------------------------------------------------------------ write everything
export function assets() {
  const light = { ...INKS.light, word: STUDIO.light.foreground }, dark = { ...INKS.dark, word: STUDIO.dark.foreground }
  return {
    'mark.svg': svg(drawMark(INKS.light)),
    'mark-on-dark.svg': svg(drawMark(INKS.dark)),
    'mark-mono.svg': svg(drawMark({ fg: '#000', accent: '#000' })),
    'mark-adaptive.svg': adaptive(),
    'favicon.svg': adaptive(),
    'app-icon.svg': appIcon(),
    'avatar.svg': avatar(),
    'wordmark.svg': wordmark('wordmark', { fg: light.word, accent: light.word }),
    'wordmark-on-dark.svg': wordmark('wordmark', { fg: dark.word, accent: dark.word }),
    'lockup.svg': lockup('wordmark', light),
    'lockup-on-dark.svg': lockup('wordmark', dark),
    'og-image.svg': ogImage(),
  }
}

export function tokens() {
  const roles = Object.fromEntries(Object.entries(ANSI).map(([role, [sgr, onDark, onLight]]) => [role, { ansi16: sgr, ansi256: ansi256(onDark), truecolor: onDark, ansi256OnLight: ansi256(onLight), truecolorOnLight: onLight }]))
  return {
    name: 'Separe', direction: 'C · Cobalt Room', chosen: '2026-11-13', applied: '2026-11-14',
    type: {
      wordmark: 'Funnel Display ExtraBold 800, lowercase separe, tracking -0.045 em (outlined)',
      display: 'Funnel Display 600 to 800 (Studio page titles, docs and marketing headings)',
      ui: 'Funnel Sans 400 to 700 (Studio interface and running text)',
      mono: 'DM Mono 400 and 500',
      license: 'SIL Open Font License 1.1: Funnel Display and Funnel Sans by NORD ID, DM Mono by Colophon Foundry',
    },
    palette: Object.fromEntries(Object.entries(PALETTE).map(([k, [hex, role]]) => [k, { hex, role }])),
    mark: INKS, light: STUDIO.light, dark: STUDIO.dark,
    ansi: { note: 'ansi16 is the SGR foreground code; 256 when COLORTERM is not truecolor; truecolor when it is; NO_COLOR, TERM=dumb and non-TTY output turn colour off.', roles },
    terminal: { note: 'The mark in half blocks (terminalMark in brand/build.mjs), one colour: the brand role.', mark: terminalMark() },
    contrast: { light: audit(STUDIO.light), dark: audit(STUDIO.dark) },
    calm: {
      note: 'TES-779: the calm Studio (html[data-calm]). Three inputs per theme; every step mixed from them in OKLCH (CALM_STEPS), at standard and high contrast.',
      inputs: STUDIO_CALM, steps: CALM_STEPS,
      light: calmTokens('light', 0), dark: calmTokens('dark', 0), lightHigh: calmTokens('light', 1), darkHigh: calmTokens('dark', 1),
      contrast: { light: calmAudit('light', 0), dark: calmAudit('dark', 0), lightHigh: calmAudit('light', 1), darkHigh: calmAudit('dark', 1) },
    },
  }
}

/** The geometry the Studio draws inline (Brand.tsx), so it follows the theme tokens and needs no extra request. */
function studioGeometry() {
  // The viewBox is centred on the x-height, so a flex row with items-center centres the x-height on the mark (LOCKUP).
  const [x0, y0, x1, y1] = bounds(WORD.wordmark.paths), mid = -WORD.wordmark.xHeight / 2
  const half = n(Math.max(mid - (y0 - 1), y1 + 1 - mid))
  const word = { viewBox: `${n(x0 - 1)} ${n(mid - half)} ${n(x1 - x0 + 2)} ${n(2 * half)}`, xHeight: WORD.wordmark.xHeight, paths: WORD.wordmark.paths.map((p) => p.d) }
  return `// Generated by brand/build.mjs from the brand geometry; do not edit. Run: node brand/build.mjs\n` +
    `export const MARK = ${JSON.stringify({ band: MARK.band, table: MARK.table })} as const\n` +
    `export const WORDMARK = ${JSON.stringify(word)} as const\n`
}

if (process.argv[1] === import.meta.filename) {
  mkdirSync(PUBLIC, { recursive: true })
  const files = assets()
  for (const [name, body] of Object.entries(files)) writeFileSync(resolve(BRAND, name), body)
  for (const name of ['mark.svg', 'mark-on-dark.svg', 'mark-mono.svg', 'mark-adaptive.svg', 'favicon.svg', 'app-icon.svg']) writeFileSync(resolve(PUBLIC, name), files[name])
  const t = tokens()
  writeFileSync(resolve(BRAND, 'tokens.json'), JSON.stringify(t, null, 2) + '\n')
  writeFileSync(resolve(ROOT, 'admin/src/components/app/brand-geometry.ts'), studioGeometry())

  const png = (src, size) => sharp(Buffer.from(src), { density: Math.max(72, Math.ceil((72 * size) / 32) * 4) }).resize(size, size).png({ compressionLevel: 9 }).toBuffer()
  const out = []
  const put = async (path, buf) => { writeFileSync(path, buf); out.push(path) }
  for (const [size, name] of [[180, 'apple-touch-icon.png'], [192, 'icon-192.png'], [512, 'icon-512.png']]) await put(resolve(PUBLIC, name), await png(files['app-icon.svg'], size))
  await put(resolve(PUBLIC, 'favicon-32.png'), await png(files['mark.svg'], 32))
  await put(resolve(BRAND, 'app-icon-512.png'), await png(files['app-icon.svg'], 512))
  await put(resolve(BRAND, 'mark-512.png'), await png(files['mark.svg'], 512))
  for (const size of [512, 1024]) await put(resolve(BRAND, `avatar-${size}.png`), await png(files['avatar.svg'], size))
  const fav = await Promise.all([16, 32, 48].map(async (s) => [s, await png(files['mark.svg'], s)]))
  await put(resolve(BRAND, 'favicon-16.png'), fav[0][1])
  await put(resolve(BRAND, 'favicon-32.png'), fav[1][1])
  await put(resolve(BRAND, 'favicon.ico'), ico(fav))
  await put(resolve(BRAND, 'og-image.png'), await sharp(Buffer.from(files['og-image.svg']), { density: 144 }).resize(1200, 630).png({ compressionLevel: 9 }).toBuffer())

  const failures = [...['light', 'dark'].flatMap((m) => t.contrast[m].filter((r) => !r.pass).map((r) => `${m}: ${r.pair} ${r.ratio} < ${r.min}`)),
    ...Object.entries(t.calm.contrast).flatMap(([m, rows]) => rows.filter((r) => !r.pass).map((r) => `calm ${m}: ${r.pair} ${r.ratio} < ${r.min}`))]
  for (const f of failures) console.warn(`contrast ${f}`)
  console.log(`brand: wrote ${Object.keys(files).length} SVGs, ${out.length} raster files, tokens.json and the Studio geometry; ${failures.length} contrast failures`)
  if (failures.length) process.exitCode = 1
}

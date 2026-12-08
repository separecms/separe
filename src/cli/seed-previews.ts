// WS-G: section preview thumbnails for the demo page builder.
// Each preview is a small SVG wireframe (no text, so no font dependencies) rasterized to a 960×600 PNG
// with sharp. The seed uploads them through the normal asset pipeline, so they are content-addressed,
// deduplicated on re-seed, included in exports/backups and served with on-the-fly transforms
// (`?w=480&auto=format`). The schema stores their relative `/images/...` path.
import sharp from 'sharp'

export const PREVIEW_W = 960
export const PREVIEW_H = 600

// The Cobalt Room palette (brand/tokens.json): chalk canvas, ink text, one cobalt accent.
const C = {
  canvas: '#F4F5F9', page: '#FFFFFF', line: '#E0E3EE', ink: '#0D1026', inkSoft: '#545A70', text: '#CBD0E0', textSoft: '#E0E3EE',
  accent: '#2B3FD8', accentSoft: '#E5E9FF', accentInk: '#1A2896', imgA: '#AFC0FF', imgB: '#E5E9FF', deep: '#141E6B', warm: '#F0B65A',
}

const bar = (x: number, y: number, w: number, h: number, fill: string, r = h / 2, extra = '') =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${extra}/>`

/** Heading: two thick lines. `align` positions them inside [x, x+w]. */
function heading(x: number, y: number, w: number, align: 'left' | 'center', fill = C.ink, widths = [0.82, 0.56]) {
  return widths.map((f, i) => {
    const bw = w * f
    const bx = align === 'center' ? x + (w - bw) / 2 : x
    return bar(bx, y + i * 38, bw, 24, fill, 7)
  }).join('')
}
function lines(x: number, y: number, w: number, n: number, align: 'left' | 'center', fill = C.text, gap = 22) {
  const widths = [1, 0.92, 0.7, 0.85, 0.6]
  return Array.from({ length: n }, (_, i) => {
    const bw = w * widths[i % widths.length]
    const bx = align === 'center' ? x + (w - bw) / 2 : x
    return bar(bx, y + i * gap, bw, 10, fill)
  }).join('')
}
const button = (x: number, y: number, w = 132, primary = true, fill = C.accent) =>
  primary ? bar(x, y, w, 40, fill, 20) : bar(x, y, w, 40, 'none', 20, `stroke="${C.text}" stroke-width="2"`)

let gradientId = 0
/** Image placeholder: soft gradient, a sun and two mountains. */
function image(x: number, y: number, w: number, h: number, r = 14) {
  const id = `g${gradientId++}`
  const m = Math.min(w, h)
  const base = y + h
  return `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${C.imgA}"/><stop offset="1" stop-color="${C.imgB}"/></linearGradient>
    <clipPath id="c${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/></clipPath></defs>
    <g clip-path="url(#c${id})">
      <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#${id})"/>
      <circle cx="${x + w * 0.72}" cy="${y + h * 0.32}" r="${m * 0.09}" fill="#ffffff" fill-opacity="0.85"/>
      <path d="M${x} ${base} L${x + w * 0.32} ${y + h * 0.52} L${x + w * 0.56} ${base} Z" fill="#ffffff" fill-opacity="0.55"/>
      <path d="M${x + w * 0.3} ${base} L${x + w * 0.62} ${y + h * 0.42} L${x + w} ${base} Z" fill="#ffffff" fill-opacity="0.75"/>
    </g>`
}
const eyebrow = (x: number, y: number, w = 96) => bar(x, y, w, 20, C.accentSoft, 10)

/** A page "frame" so every thumbnail reads as a section of a website. */
function frame(inner: string, bg = C.page) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${PREVIEW_W}" height="${PREVIEW_H}" viewBox="0 0 ${PREVIEW_W} ${PREVIEW_H}">
  <rect width="${PREVIEW_W}" height="${PREVIEW_H}" fill="${C.canvas}"/>
  <defs><clipPath id="frame"><rect x="48" y="48" width="864" height="504" rx="22"/></clipPath></defs>
  <rect x="48" y="48" width="864" height="504" rx="22" fill="${bg}"/>
  <g clip-path="url(#frame)">${inner}</g>
  <rect x="48" y="48" width="864" height="504" rx="22" fill="none" stroke="${C.line}" stroke-width="2"/>
</svg>`
}

const WIREFRAMES: Record<string, () => string> = {
  'hero-centered': () => frame(`
    <circle cx="180" cy="150" r="120" fill="${C.accentSoft}" fill-opacity="0.55"/>
    <circle cx="800" cy="470" r="150" fill="${C.imgB}" fill-opacity="0.35"/>
    ${eyebrow(432, 150)}
    ${heading(200, 196, 560, 'center')}
    ${lines(270, 296, 420, 2, 'center')}
    ${button(334, 368, 140)}${button(486, 368, 140, false)}`),
  'hero-split': () => frame(`
    ${eyebrow(104, 168)}
    ${heading(104, 212, 340, 'left', C.ink, [0.95, 0.7])}
    ${lines(104, 312, 320, 3, 'left')}
    ${button(104, 398, 132)}${button(248, 398, 120, false)}
    ${image(500, 96, 364, 408, 16)}`),
  'hero-background': () => frame(`
    ${image(48, 48, 864, 504, 22)}
    <defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0.35" stop-color="#18181b" stop-opacity="0"/><stop offset="1" stop-color="#18181b" stop-opacity="0.55"/></linearGradient></defs>
    <rect x="48" y="48" width="864" height="504" rx="22" fill="url(#shade)"/>
    ${heading(104, 348, 420, 'left', '#ffffff', [0.9, 0.62])}
    ${lines(104, 436, 340, 1, 'left', '#ffffff', 0).replace('fill="#ffffff"', 'fill="#ffffff" fill-opacity="0.7"')}
    ${button(104, 466, 140, true, '#ffffff')}`),
  'features-grid': () => frame(`
    ${heading(280, 104, 400, 'center', C.ink, [0.7])}
    ${lines(300, 146, 360, 1, 'center')}
    ${[0, 1, 2].map((i) => {
      const x = 104 + i * 260
      return `<rect x="${x}" y="206" width="232" height="282" rx="16" fill="#ffffff" stroke="${C.line}" stroke-width="2"/>
        <rect x="${x + 28}" y="234" width="52" height="52" rx="14" fill="${C.accentSoft}"/>
        <circle cx="${x + 54}" cy="260" r="11" fill="${C.accent}"/>
        ${bar(x + 28, 314, 132, 18, C.inkSoft, 6)}
        ${lines(x + 28, 352, 176, 3, 'left')}`
    }).join('')}`),
  'features-list': () => frame(`
    ${eyebrow(104, 128)}
    ${heading(104, 168, 300, 'left', C.ink, [0.9, 0.6])}
    ${lines(104, 268, 280, 3, 'left')}
    ${[0, 1, 2].map((i) => {
      const y = 112 + i * 132
      return `<rect x="456" y="${y}" width="408" height="112" rx="16" fill="#ffffff" stroke="${C.line}" stroke-width="2"/>
        <rect x="480" y="${y + 28}" width="56" height="56" rx="28" fill="${C.accentSoft}"/>
        ${bar(496, y + 46, 24, 20, C.accent, 5)}
        ${bar(560, y + 32, 170, 18, C.inkSoft, 6)}
        ${lines(560, y + 64, 260, 1, 'left')}`
    }).join('')}`),
  'cta-banner': () => frame(`
    <rect x="104" y="150" width="752" height="300" rx="24" fill="${C.accent}"/>
    <circle cx="790" cy="190" r="110" fill="#ffffff" fill-opacity="0.08"/>
    <circle cx="170" cy="430" r="90" fill="#ffffff" fill-opacity="0.08"/>
    ${heading(260, 214, 440, 'center', '#ffffff', [0.78])}
    ${lines(300, 262, 360, 2, 'center', '#ffffff').replace(/fill="#ffffff"/g, 'fill="#ffffff" fill-opacity="0.6"')}
    ${button(340, 336, 130, true, '#ffffff')}
    ${bar(486, 336, 130, 40, 'none', 20, 'stroke="#ffffff" stroke-opacity="0.7" stroke-width="2"')}`),
  'cta-card': () => frame(`
    <rect x="232" y="120" width="496" height="360" rx="22" fill="#ffffff" stroke="${C.line}" stroke-width="2"/>
    <rect x="452" y="160" width="56" height="56" rx="16" fill="${C.accentSoft}"/>
    <circle cx="480" cy="188" r="12" fill="${C.accent}"/>
    ${heading(292, 248, 376, 'center', C.ink, [0.8])}
    ${lines(312, 298, 336, 2, 'center')}
    ${button(326, 372, 148)}${button(486, 372, 148, false)}`, C.canvas),
  // The sections added for the Demo site (src/cli/seed/page-sections.ts).
  'hero-video': () => frame(`
    <rect x="48" y="48" width="864" height="504" fill="${C.deep}"/>
    ${image(48, 48, 864, 504, 0).replace(/fill="url\(#g\d+\)"/, `fill="${C.accent}"`)}
    <rect x="48" y="48" width="864" height="504" fill="${C.deep}" fill-opacity="0.45"/>
    <circle cx="480" cy="188" r="34" fill="#ffffff" fill-opacity="0.9"/><path d="M470 172v32l26-16z" fill="${C.accent}"/>
    ${heading(240, 252, 480, 'center', '#ffffff', [0.86, 0.6])}
    ${lines(300, 344, 360, 1, 'center', '#ffffff', 0).replace('fill="#ffffff"', 'fill="#ffffff" fill-opacity="0.7"')}
    ${button(334, 382, 140, true, '#ffffff')}${bar(486, 382, 140, 40, 'none', 20, 'stroke="#ffffff" stroke-opacity="0.7" stroke-width="2"')}`),
  'stats-row': () => frame(`
    ${eyebrow(104, 112)}${heading(104, 148, 420, 'left', C.ink, [0.8])}
    ${[0, 1, 2].map((i) => `<rect x="${104 + i * 256}" y="236" width="2" height="236" fill="${C.line}"/>
      ${bar(128 + i * 256, 268, 150, 64, C.accent, 12)}${bar(128 + i * 256, 360, 170, 16, C.inkSoft, 6)}${lines(128 + i * 256, 396, 180, 2, 'left')}`).join('')}`),
  'stats-band': () => frame(`
    <rect x="48" y="120" width="864" height="360" fill="${C.accent}"/>
    <circle cx="820" cy="150" r="140" fill="#ffffff" fill-opacity="0.07"/>
    ${heading(104, 168, 380, 'left', '#ffffff', [0.8])}
    ${[0, 1, 2].map((i) => `${bar(104 + i * 260, 250, 150, 64, '#ffffff', 12)}${bar(104 + i * 260, 342, 170, 14, '#ffffff', 6).replace('fill="#ffffff"', 'fill="#ffffff" fill-opacity="0.75"')}${bar(104 + i * 260, 372, 190, 10, '#ffffff', 5).replace('fill="#ffffff"', 'fill="#ffffff" fill-opacity="0.45"')}`).join('')}`),
  'steps-timeline': () => frame(`
    ${eyebrow(104, 112)}${heading(104, 148, 300, 'left', C.ink, [0.9, 0.6])}${lines(104, 248, 260, 3, 'left')}
    <rect x="476" y="104" width="3" height="392" fill="${C.line}"/>
    ${[0, 1, 2].map((i) => `<circle cx="477" cy="${136 + i * 136}" r="11" fill="${i === 0 ? C.accent : '#ffffff'}" stroke="${C.accent}" stroke-width="3"/>
      ${bar(512, 124 + i * 136, 72, 14, C.accent, 6)}${bar(512, 150 + i * 136, 230, 18, C.inkSoft, 6)}${lines(512, 184 + i * 136, 300, 1, 'left')}`).join('')}`),
  'steps-steps': () => frame(`
    ${heading(280, 104, 400, 'center', C.ink, [0.7])}
    ${[0, 1, 2, 3].map((i) => `<rect x="${104 + i * 192}" y="196" width="176" height="276" rx="16" fill="#ffffff" stroke="${C.line}" stroke-width="2"/>
      <circle cx="${140 + i * 192}" cy="236" r="18" fill="${i === 0 ? C.accent : C.accentSoft}"/>
      ${bar(124 + i * 192, 282, 120, 16, C.inkSoft, 6)}${lines(124 + i * 192, 318, 136, 3, 'left')}`).join('')}`),
  'faq-split': () => frame(`
    ${eyebrow(104, 128)}${heading(104, 168, 280, 'left', C.ink, [0.9, 0.6])}${lines(104, 268, 240, 2, 'left')}
    ${[0, 1, 2, 3].map((i) => `<rect x="440" y="${120 + i * 96}" width="424" height="2" fill="${C.line}"/>
      ${bar(440, 150 + i * 96, [300, 260, 320, 240][i], 16, C.inkSoft, 6)}
      <circle cx="846" cy="${158 + i * 96}" r="15" fill="${i === 0 ? C.accent : 'none'}" stroke="${i === 0 ? C.accent : C.text}" stroke-width="2"/>
      ${i === 0 ? lines(440, 184, 340, 1, 'left') : ''}`).join('')}`),
  'faq-stacked': () => frame(`
    ${heading(240, 100, 480, 'center', C.ink, [0.6])}
    ${[0, 1, 2, 3].map((i) => `<rect x="200" y="${168 + i * 88}" width="560" height="2" fill="${C.line}"/>
      ${bar(200, 196 + i * 88, [340, 300, 380, 280][i], 16, C.inkSoft, 6)}
      <circle cx="742" cy="${204 + i * 88}" r="15" fill="none" stroke="${C.text}" stroke-width="2"/>`).join('')}`),
  'team-grid': () => frame(`
    ${heading(280, 96, 400, 'center', C.ink, [0.72])}
    ${[0, 1, 2, 3].map((i) => `<rect x="${104 + i * 192}" y="170" width="176" height="310" rx="16" fill="#ffffff" stroke="${C.line}" stroke-width="2"/>
      ${image(116 + i * 192, 182, 152, 170, 10)}${bar(120 + i * 192, 372, 110, 16, C.inkSoft, 6)}${bar(120 + i * 192, 400, 80, 10, C.accent, 5)}${lines(120 + i * 192, 426, 140, 2, 'left')}`).join('')}`),
  'team-list': () => frame(`
    ${eyebrow(104, 112)}${heading(104, 148, 300, 'left', C.ink, [0.8])}
    ${[0, 1, 2].map((i) => `<rect x="104" y="${230 + i * 100}" width="760" height="84" rx="14" fill="#ffffff" stroke="${C.line}" stroke-width="2"/>
      <circle cx="148" cy="${272 + i * 100}" r="26" fill="${C.imgA}"/>${bar(192, 252 + i * 100, 160, 16, C.inkSoft, 6)}${bar(192, 280 + i * 100, 90, 10, C.accent, 5)}${lines(400, 262 + i * 100, 420, 2, 'left')}`).join('')}`),
  'location': () => frame(`
    ${eyebrow(104, 128)}${heading(104, 168, 300, 'left', C.ink, [0.9])}${lines(104, 224, 260, 3, 'left')}
    ${bar(104, 312, 200, 14, C.inkSoft, 6)}${lines(104, 340, 220, 2, 'left')}${button(104, 404, 140)}
    <rect x="440" y="96" width="424" height="408" rx="16" fill="${C.accentSoft}"/>
    <path d="M470 380L560 300L640 340L720 250L840 300L840 480L470 480Z" fill="${C.imgA}" fill-opacity="0.6"/>
    <path d="M440 210H864M600 96V504M440 400H864" stroke="#ffffff" stroke-width="6"/>
    <circle cx="660" cy="290" r="22" fill="${C.accent}" stroke="#ffffff" stroke-width="5"/>`),
  'rich-text': () => frame(`
    ${heading(200, 110, 420, 'left', C.ink, [0.7])}
    ${lines(200, 180, 560, 5, 'left', C.text, 26)}
    ${bar(200, 320, 260, 18, C.inkSoft, 6)}
    ${lines(200, 360, 560, 4, 'left', C.text, 26)}`),
  'media-image': () => frame(`
    ${image(104, 104, 380, 392, 16)}
    ${eyebrow(532, 136)}${heading(532, 176, 320, 'left', C.ink, [0.9, 0.6])}${lines(532, 276, 300, 2, 'left')}
    ${[0, 1, 2].map((i) => `<circle cx="542" cy="${338 + i * 30}" r="8" fill="${C.accent}"/>${bar(562, 332 + i * 30, [200, 170, 220][i], 12, C.text)}`).join('')}
    ${button(532, 436, 132)}`),
  'media-video': () => frame(`
    ${eyebrow(104, 136)}${heading(104, 176, 320, 'left', C.ink, [0.9, 0.6])}${lines(104, 276, 300, 3, 'left')}${button(104, 380, 132)}
    <rect x="476" y="124" width="388" height="300" rx="16" fill="${C.deep}"/>
    ${image(476, 124, 388, 300, 16).replace(/fill="url\(#g\d+\)"/, `fill="${C.accent}"`)}
    <circle cx="670" cy="274" r="36" fill="#ffffff" fill-opacity="0.92"/><path d="M660 256v36l28-18z" fill="${C.accent}"/>
    ${bar(476, 446, 388, 8, C.line)}${bar(476, 446, 140, 8, C.accent)}`),
  'gallery': () => frame(`
    ${image(104, 104, 380, 392, 14)}${image(500, 104, 176, 188, 14)}${image(688, 104, 176, 188, 14)}
    ${image(500, 308, 364, 188, 14)}`),
  'video': () => frame(`
    ${image(184, 96, 592, 360, 16).replace(/fill="url\(#g\d+\)"/, `fill="${C.deep}"`)}
    <circle cx="480" cy="276" r="44" fill="#ffffff" fill-opacity="0.92"/><path d="M466 252v48l36-24z" fill="${C.accent}"/>
    ${bar(184, 478, 592, 8, C.line)}${bar(184, 478, 220, 8, C.accent)}${lines(184, 504, 300, 1, 'left')}`),
  'podcast': () => frame(`
    <rect x="104" y="150" width="752" height="300" rx="20" fill="#ffffff" stroke="${C.line}" stroke-width="2"/>
    <rect x="136" y="182" width="236" height="236" rx="14" fill="${C.accent}"/>
    <path d="M196 380V300a58 58 0 0 1 116 0v80" fill="none" stroke="#ffffff" stroke-width="16" stroke-linecap="round"/>
    ${eyebrow(404, 196)}${heading(404, 232, 360, 'left', C.ink, [0.8])}
    ${[0.4, 0.7, 1, 0.55, 0.85, 0.3, 0.65, 0.9, 0.5, 0.75, 0.35, 0.6, 0.8, 0.45, 0.7, 0.25].map((h, i) => bar(404 + i * 26, 330 - h * 36, 12, h * 72, i < 6 ? C.accent : C.text, 6)).join('')}
    ${bar(404, 388, 420, 8, C.line)}${bar(404, 388, 150, 8, C.accent)}`),
  'embed': () => frame(`
    <rect x="184" y="150" width="592" height="300" rx="18" fill="#ffffff" stroke="${C.line}" stroke-width="2"/>
    ${image(208, 174, 220, 252, 12)}
    ${bar(456, 190, 96, 14, C.accent, 6)}${heading(456, 222, 280, 'left', C.ink, [0.9, 0.6])}${lines(456, 316, 280, 3, 'left')}`),
  'logos-row': () => frame(`
    ${lines(300, 200, 360, 1, 'center', C.inkSoft)}
    ${[0, 1, 2, 3, 4].map((i) => `<rect x="${112 + i * 152}" y="262" width="34" height="34" rx="8" fill="${C.inkSoft}"/>${bar(154 + i * 152, 270, [80, 64, 90, 70, 76][i], 18, C.inkSoft, 6)}`).join('')}
    <rect x="104" y="360" width="752" height="2" fill="${C.line}"/>`),
  'logos-grid': () => frame(`
    ${heading(280, 96, 400, 'center', C.ink, [0.66])}
    ${[0, 1, 2, 3, 4, 5].map((i) => { const x = 104 + (i % 3) * 256, y = 170 + Math.floor(i / 3) * 166
      return `<rect x="${x}" y="${y}" width="240" height="150" rx="14" fill="#ffffff" stroke="${C.line}" stroke-width="2"/><rect x="${x + 52}" y="${y + 58}" width="34" height="34" rx="8" fill="${C.inkSoft}"/>${bar(x + 96, y + 66, 92, 18, C.inkSoft, 6)}` }).join('')}`),
  'quotes-single': () => frame(`
    <path d="M190 150h50l-24 80h-40zM262 150h50l-24 80h-40z" fill="${C.accent}"/>
    ${heading(190, 260, 580, 'left', C.ink, [1, 0.94, 0.6])}
    <circle cx="214" cy="440" r="26" fill="${C.imgA}"/>${bar(256, 424, 160, 16, C.inkSoft, 6)}${bar(256, 450, 110, 10, C.text)}`),
  'quotes-grid': () => frame(`
    ${heading(280, 96, 400, 'center', C.ink, [0.6])}
    ${[0, 1, 2].map((i) => `<rect x="${104 + i * 256}" y="170" width="240" height="310" rx="16" fill="#ffffff" stroke="${C.line}" stroke-width="2"/>
      <path d="M${130 + i * 256} 200h26l-12 40h-20z" fill="${C.accent}"/>
      ${lines(130 + i * 256, 262, 190, 5, 'left', C.inkSoft, 24)}
      <circle cx="${150 + i * 256}" cy="436" r="20" fill="${C.imgA}"/>${bar(180 + i * 256, 428, 110, 14, C.inkSoft, 6)}`).join('')}`),
  'pricing': () => frame(`
    ${heading(280, 92, 400, 'center', C.ink, [0.56])}
    ${[0, 1, 2].map((i) => { const x = 104 + i * 256, on = i === 1
      return `<rect x="${x}" y="160" width="240" height="340" rx="18" fill="${on ? C.accent : '#ffffff'}" stroke="${on ? C.accent : C.line}" stroke-width="2"/>
        ${bar(x + 26, 190, 90, 14, on ? '#ffffff' : C.inkSoft, 6)}${bar(x + 26, 222, 130, 40, on ? '#ffffff' : C.ink, 10)}
        ${[0, 1, 2, 3].map((k) => `<circle cx="${x + 34}" cy="${300 + k * 30}" r="7" fill="${on ? '#ffffff' : C.accent}"/>${bar(x + 50, 294 + k * 30, [140, 120, 150, 100][k], 12, on ? C.accentSoft : C.text)}`).join('')}
        ${bar(x + 26, 440, 188, 38, on ? '#ffffff' : C.accentSoft, 19)}` }).join('')}`),
}

export function previewSvg(name: string): string {
  const make = WIREFRAMES[name]
  if (!make) throw new Error(`Unknown section preview "${name}"`)
  gradientId = 0
  return make()
}

/** Rasterize one wireframe to PNG bytes. */
export async function renderPreview(name: string): Promise<Uint8Array> {
  return new Uint8Array(await sharp(Buffer.from(previewSvg(name))).png({ compressionLevel: 9, palette: true, quality: 100, dither: 1 }).toBuffer())
}

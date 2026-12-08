// The Demo site's pictures, drawn at seed time (no downloads, no licences, no network): flat
// illustrations in the Cobalt Room palette (cobalt, deep cobalt, haze, sky, chalk and ink, with one warm accent), so the
// website looks intentional rather than filled with placeholder gradients. Each picture is an SVG made of plain shapes
// (no text, so no font dependencies) and rasterised once by sharp. Every function is deterministic: the same bytes on
// every run, so a second seed deduplicates them in the media library.
import sharp from 'sharp'

const C = {
  cobalt: '#2B3FD8', cobalt2: '#2236C4', cobalt8: '#1A2896', deep: '#141E6B', deeper: '#0B1045', line: '#4A5EEA', line2: '#6E80F5',
  haze: '#E5E9FF', sky: '#AFC0FF', sky2: '#C9D3FF', ink: '#0D1026', slate: '#545A70', mute: '#A3A9C6', rule: '#CBD0E0', soft: '#E0E3EE',
  chalk: '#F4F5F9', white: '#FFFFFF', amber: '#F0B65A', coral: '#F2867A', mint: '#6FCF97', green: '#0F7B47',
}

const svg = (w: number, h: number, inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${inner}</svg>`
const rect = (x: number, y: number, w: number, h: number, fill: string, r = 0, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" ${extra}/>`
const bar = (x: number, y: number, w: number, h: number, fill: string) => rect(x, y, w, h, fill, h / 2)
const lin = (id: string, a: string, b: string, x2 = 1, y2 = 1) => `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`
/** The mark's doorway, repeated: concentric arches standing on the bottom edge (the brand's backdrop motif). */
function arches(cx: number, base: number, radii: number[], stroke: string, opacity = 0.35, width = 2) {
  return radii.map((r) => `<path d="M${cx - r} ${base}V${base - r * 0.55}a${r} ${r} 0 0 1 ${2 * r} 0V${base}" fill="none" stroke="${stroke}" stroke-opacity="${opacity}" stroke-width="${width}"/>`).join('')
}
/** A soft drop shadow without filters (librsvg blurs are slow at this size): three translucent offset layers. */
const shadow = (x: number, y: number, w: number, h: number, r: number, color = C.deeper) =>
  [[10, 0.10], [22, 0.08], [36, 0.06]].map(([d, o]) => rect(x - d / 4, y + d, w + d / 2, h, color, r + d / 3, `fill-opacity="${o}"`)).join('')

async function jpeg(markup: string, quality = 84): Promise<Uint8Array> {
  return new Uint8Array(await sharp(Buffer.from(markup)).jpeg({ quality, chromaSubsampling: '4:4:4' }).toBuffer())
}

/** A browser window with the Studio on the left and the website on the right: the product, drawn flat. */
function studio(w = 1600, h = 1000) {
  const x = 150, y = 140, ww = 1300, wh = 760
  const sidebar = Array.from({ length: 8 }, (_, i) => i === 2
    ? rect(x + 24, y + 112 + i * 52, 210, 38, C.haze, 10) + bar(x + 44, y + 125 + i * 52, 120, 12, C.cobalt)
    : bar(x + 44, y + 125 + i * 52, [130, 96, 0, 150, 110, 84, 140, 100][i], 12, C.rule)).join('')
  const field = (fy: number, label: number, hgt: number, focus = false) => bar(x + 290, fy, label, 10, C.mute)
    + rect(x + 290, fy + 22, 400, hgt, C.white, 10, `stroke="${focus ? C.cobalt : C.soft}" stroke-width="${focus ? 3 : 2}"`)
    + bar(x + 310, fy + 22 + hgt / 2 - 6, focus ? 230 : 180, 12, focus ? C.ink : C.rule)
  return svg(w, h, `<defs>${lin('bg', C.cobalt, C.deep)}${lin('img', C.sky, C.haze, 0, 1)}
    <radialGradient id="glow" cx="0.78" cy="0.12" r="0.75"><stop offset="0" stop-color="${C.line2}" stop-opacity=".6"/><stop offset="1" stop-color="${C.line2}" stop-opacity="0"/></radialGradient></defs>
    ${rect(0, 0, w, h, 'url(#bg)')}${rect(0, 0, w, h, 'url(#glow)')}
    ${arches(w / 2, h, [260, 380, 500, 620, 740, 860], C.line2, 0.3)}
    ${shadow(x, y, ww, wh, 28)}${rect(x, y, ww, wh, C.white, 28)}
    ${rect(x, y, ww, 64, C.chalk, 28)}${rect(x, y + 36, ww, 28, C.chalk)}
    ${[0, 1, 2].map((i) => `<circle cx="${x + 34 + i * 24}" cy="${y + 32}" r="7" fill="${C.soft}"/>`).join('')}
    ${rect(x + 470, y + 18, 360, 28, C.white, 14)}${bar(x + 494, y + 27, 150, 10, C.rule)}
    ${rect(x, y + 64, 260, wh - 64, C.chalk)}${sidebar}
    ${bar(x + 290, y + 100, 260, 22, C.ink)}${bar(x + 290, y + 136, 180, 12, C.mute)}
    ${field(y + 180, 70, 52)}${field(y + 290, 110, 52, true)}${field(y + 400, 90, 150)}
    ${rect(x + 290, y + 610, 150, 46, C.cobalt, 10)}${bar(x + 320, y + 627, 90, 12, C.white)}
    ${rect(x + 730, y + 90, 540, 640, C.chalk, 20)}
    ${rect(x + 760, y + 120, 480, 270, 'url(#img)', 14)}
    ${arches(x + 1000, y + 390, [70, 110, 150], C.cobalt, 0.5, 6)}
    <circle cx="${x + 1000}" cy="${y + 352}" r="22" fill="${C.cobalt}"/>
    ${bar(x + 760, y + 420, 400, 22, C.ink)}${bar(x + 760, y + 456, 300, 22, C.ink)}
    ${bar(x + 760, y + 506, 460, 11, C.rule)}${bar(x + 760, y + 530, 420, 11, C.rule)}${bar(x + 760, y + 554, 320, 11, C.rule)}
    ${rect(x + 760, y + 600, 150, 46, C.cobalt, 23)}${rect(x + 924, y + 600, 130, 46, C.white, 23, `stroke="${C.rule}" stroke-width="2"`)}
    ${rect(x + 288, y + 288, 404, 78, 'none', 12, `stroke="${C.amber}" stroke-width="3" stroke-dasharray="10 8"`)}`)
}

/** A page built from sections: a hero, a grid of cards, a quote and a call to action, stacked like the page builder. */
function pages(w = 1600, h = 1000) {
  const card = (x: number, y: number, ww: number, hh: number, inner: string) => shadow(x, y, ww, hh, 22, C.ink) + rect(x, y, ww, hh, C.white, 22) + inner
  return svg(w, h, `<defs>${lin('bg', C.chalk, C.haze)}${lin('img', C.cobalt, C.deep)}</defs>
    ${rect(0, 0, w, h, 'url(#bg)')}${arches(1280, h, [200, 320, 440], C.cobalt, 0.12, 3)}
    ${card(200, 110, 760, 300, `${rect(560, 134, 376, 252, 'url(#img)', 14)}${arches(748, 386, [60, 100, 140], C.line2, 0.6, 5)}
      ${bar(236, 170, 280, 24, C.ink)}${bar(236, 208, 220, 24, C.ink)}${bar(236, 258, 290, 10, C.rule)}${bar(236, 280, 250, 10, C.rule)}${rect(236, 320, 120, 40, C.cobalt, 20)}`)}
    ${[0, 1, 2].map((i) => card(200 + i * 260, 450, 240, 200, `${rect(224 + i * 260, 474, 44, 44, C.haze, 12)}<circle cx="${246 + i * 260}" cy="496" r="9" fill="${C.cobalt}"/>
      ${bar(224 + i * 260, 540, 150, 14, C.ink)}${bar(224 + i * 260, 570, 190, 9, C.rule)}${bar(224 + i * 260, 590, 160, 9, C.rule)}`)).join('')}
    ${card(200, 690, 760, 190, `${rect(200, 690, 760, 190, C.cobalt, 22)}${bar(380, 750, 400, 22, C.white)}${bar(430, 790, 300, 10, C.sky)}${rect(500, 820, 160, 34, C.white, 17)}`)}
    ${card(1040, 200, 360, 600, `${bar(1076, 240, 120, 12, C.mute)}
      ${[0, 1, 2, 3, 4, 5].map((i) => `${rect(1072, 276 + i * 82, 296, 66, i === 1 ? C.haze : C.chalk, 12, i === 1 ? `stroke="${C.cobalt}" stroke-width="2"` : '')}${rect(1088, 290 + i * 82, 38, 38, i === 1 ? C.cobalt : C.soft, 8)}${bar(1140, 297 + i * 82, [140, 120, 160, 100, 150, 130][i], 12, i === 1 ? C.cobalt8 : C.slate)}${bar(1140, 317 + i * 82, 90, 8, C.rule)}`).join('')}`)}`)
}

/** A dashboard card with a line chart and bars: Analytics, drawn flat. */
function chart(w = 1600, h = 1000) {
  const pts = [0.62, 0.58, 0.66, 0.5, 0.55, 0.42, 0.46, 0.34, 0.38, 0.27, 0.3, 0.2]
  const x0 = 260, x1 = 1340, y0 = 330, y1 = 760
  const xy = pts.map((p, i) => [x0 + (i * (x1 - x0)) / (pts.length - 1), y0 + p * (y1 - y0)])
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(0)} ${y.toFixed(0)}`).join('')
  return svg(w, h, `<defs>${lin('bg', C.haze, C.white, 0, 1)}${lin('area', C.cobalt, C.white, 0, 1)}</defs>
    ${rect(0, 0, w, h, 'url(#bg)')}${shadow(180, 130, 1240, 740, 28, C.ink)}${rect(180, 130, 1240, 740, C.white, 28)}
    ${bar(240, 180, 240, 22, C.ink)}${bar(240, 216, 160, 12, C.mute)}
    ${[0, 1, 2].map((i) => rect(900 + i * 150, 176, 130, 52, i === 0 ? C.haze : C.chalk, 12) + bar(922 + i * 150, 197, 80, 10, i === 0 ? C.cobalt : C.rule)).join('')}
    ${[0, 1, 2, 3].map((i) => `<path d="M${x0} ${y0 + i * 143}H${x1}" stroke="${C.soft}" stroke-width="2"/>`).join('')}
    ${xy.map(([x], i) => rect(x - 18, 790 - (i % 3 === 0 ? 46 : i % 3 === 1 ? 30 : 20), 36, i % 3 === 0 ? 46 : i % 3 === 1 ? 30 : 20, C.sky, 6)).join('')}
    <path d="${line}L${x1} ${y1}L${x0} ${y1}Z" fill="url(#area)" fill-opacity=".14"/>
    <path d="${line}" fill="none" stroke="${C.cobalt}" stroke-width="6" stroke-linejoin="round" stroke-linecap="round"/>
    ${xy.filter((_, i) => i === 7).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="14" fill="${C.white}" stroke="${C.cobalt}" stroke-width="6"/>${rect(x - 70, y - 86, 140, 52, C.ink, 12)}${bar(x - 46, y - 66, 92, 12, C.white)}`).join('')}`)
}

/** A blank notebook, a pen and a coffee on a pale desk, seen from above: the first post. */
function notebook(w = 1600, h = 1000) {
  return svg(w, h, `<defs>${lin('desk', '#EEF0F8', '#DCE2F5')}${lin('cup', C.cobalt, C.deep)}</defs>
    ${rect(0, 0, w, h, 'url(#desk)')}
    ${shadow(420, 170, 640, 700, 18, C.ink)}<g transform="rotate(-6 740 520)">${rect(420, 170, 640, 700, C.white, 18)}${rect(420, 170, 46, 700, C.haze, 18)}
      ${Array.from({ length: 13 }, (_, i) => `<path d="M500 ${270 + i * 46}H1010" stroke="${C.soft}" stroke-width="3"/>`).join('')}
      ${bar(520, 236, 260, 18, C.ink)}${bar(520, 300, 380, 9, C.mute)}${bar(520, 346, 300, 9, C.mute)}</g>
    <g transform="rotate(28 1180 640)">${rect(1040, 626, 300, 26, C.ink, 13)}${rect(1300, 626, 48, 26, C.amber, 13)}<path d="M1040 626l-36 13 36 13z" fill="${C.slate}"/></g>
    <circle cx="1270" cy="270" r="150" fill="${C.white}"/><circle cx="1270" cy="270" r="118" fill="url(#cup)"/><circle cx="1240" cy="240" r="34" fill="${C.line2}" fill-opacity=".45"/>
    ${rect(1400, 250, 90, 40, C.white, 20)}
    ${rect(160, 640, 180, 180, C.amber, 10, 'transform="rotate(8 250 730)"')}${bar(196, 700, 100, 10, '#9A5800')}${bar(196, 724, 70, 10, '#9A5800')}`)
}

/** Three paragraphs at different measures: the "Readable type" gallery (45, 66 and 95 characters a line). */
function measure(chars: 45 | 66 | 95, w = 1200, h = 800) {
  const width = Math.round((chars / 95) * 980)
  const x = (w - width) / 2
  const widths = [1, 0.94, 0.98, 0.9, 0.96, 0.72, 1, 0.93, 0.97, 0.6]
  const gap = chars === 95 ? 40 : 46
  return svg(w, h, `${rect(0, 0, w, h, C.chalk)}${shadow(x - 50, 90, width + 100, h - 180, 18, C.ink)}${rect(x - 50, 90, width + 100, h - 180, C.white, 18)}
    ${bar(x, 150, Math.min(width, 420), 26, C.ink)}
    ${widths.map((f, i) => bar(x, 220 + i * gap, Math.round(width * f), 12, i % 5 === 4 ? C.mute : C.slate)).join('')}
    <path d="M${x} ${h - 120}H${x + width}" stroke="${C.cobalt}" stroke-width="4"/><path d="M${x} ${h - 134}v28M${x + width} ${h - 134}v28" stroke="${C.cobalt}" stroke-width="4"/>`)
}

/** A scene for the photo story and the galleries: flat, layered landscapes and interiors. */
type Scene = 'city' | 'hall' | 'mountains' | 'workshop' | 'oldtown' | 'flower'
function scene(kind: Scene, w = 1600, h = 1066) {
  switch (kind) {
    case 'city': // Bratislava at dusk: the castle hill, the bridge and the river
      return svg(w, h, `<defs>${lin('sky', '#1A2896', '#F2867A', 0, 1)}${lin('water', '#2236C4', '#141E6B', 0, 1)}</defs>
        ${rect(0, 0, w, h, 'url(#sky)')}<circle cx="1180" cy="520" r="90" fill="${C.amber}" fill-opacity=".9"/>
        <path d="M0 640L180 600L320 620L420 560L520 590L640 520L700 540L820 470L900 500L1040 460L1160 520L1300 500L1460 560L1600 540V760H0Z" fill="${C.cobalt8}"/>
        ${rect(660, 380, 230, 130, '#E5E9FF')}${[0, 1, 2, 3].map((i) => rect(660 + (i % 2) * 196, 330 + (i > 1 ? 0 : 0), 34, 60, '#E5E9FF')).slice(0, 2).join('')}
        ${rect(640, 330, 40, 180, '#C9D3FF')}${rect(870, 330, 40, 180, '#C9D3FF')}<path d="M640 330h40l-20-34zM870 330h40l-20-34z" fill="#C9D3FF"/>
        <path d="M0 700H1600V760H0Z" fill="${C.deep}"/>
        <path d="M80 700Q500 560 920 700" fill="none" stroke="${C.sky2}" stroke-width="10"/>
        ${[160, 300, 440, 580, 720, 860].map((x) => `<path d="M${x} 700V${640 - Math.abs(500 - x) / 8}" stroke="${C.sky2}" stroke-width="5"/>`).join('')}
        ${rect(0, 760, w, h - 760, 'url(#water)')}
        ${[0, 1, 2, 3, 4, 5, 6].map((i) => bar(140 + i * 200, 800 + (i % 3) * 60, 120 + (i % 2) * 80, 6, C.amber)).join('')}`)
    case 'hall': // the main hall: a lit screen, the stage and rows of seats
      return svg(w, h, `<defs>${lin('room', '#141E6B', '#0B1045', 0, 1)}<radialGradient id="beam" cx=".5" cy=".3" r=".6"><stop offset="0" stop-color="${C.line2}" stop-opacity=".55"/><stop offset="1" stop-color="${C.line2}" stop-opacity="0"/></radialGradient></defs>
        ${rect(0, 0, w, h, 'url(#room)')}${rect(0, 0, w, h, 'url(#beam)')}
        ${rect(420, 130, 760, 420, C.cobalt, 16)}${arches(800, 550, [90, 150, 210], C.white, 0.5, 6)}<circle cx="800" cy="480" r="34" fill="${C.white}"/>
        ${rect(260, 600, 1080, 40, C.cobalt8)}${rect(760, 540, 80, 60, C.sky2, 8)}
        ${Array.from({ length: 5 }, (_, r) => Array.from({ length: 13 - (r % 2) }, (_, c) => `<circle cx="${110 + c * 120 + (r % 2) * 60}" cy="${730 + r * 72}" r="${28 + r * 2}" fill="${r % 2 ? '#1A2896' : '#2236C4'}"/>`).join('')).join('')}`)
    case 'mountains': // the speakers' trip: a lake in the High Tatras
      return svg(w, h, `<defs>${lin('sky', '#AFC0FF', '#E5E9FF', 0, 1)}${lin('lake', '#2B3FD8', '#141E6B', 0, 1)}</defs>
        ${rect(0, 0, w, h, 'url(#sky)')}<circle cx="1260" cy="210" r="70" fill="${C.white}"/>
        <path d="M0 640L260 330L420 470L640 180L860 450L1020 300L1260 560L1420 410L1600 600V700H0Z" fill="${C.cobalt8}"/>
        <path d="M640 180L700 260L660 250L620 300L590 250zM260 330L300 380L240 400zM1020 300L1060 350L1000 360z" fill="${C.white}"/>
        <path d="M0 700L200 560L380 650L560 520L760 660L980 560L1200 680L1400 600L1600 690V720H0Z" fill="${C.deep}"/>
        ${rect(0, 720, w, h - 720, 'url(#lake)')}
        <path d="M0 720L260 960L420 840L640 1066H0Z" fill="${C.cobalt8}" fill-opacity=".45"/>
        ${[0, 1, 2, 3, 4].map((i) => bar(220 + i * 260, 790 + i * 50, 160, 5, C.sky2)).join('')}
        ${rect(120, 930, 260, 70, '#4A5EEA', 35)}${rect(1180, 960, 200, 56, '#4A5EEA', 28)}`)
    case 'workshop': // a workshop table from above: laptops, notes, cups
      return svg(w, h, `${rect(0, 0, w, h, '#DCE2F5')}${rect(120, 120, 1360, 826, '#EEF0F8', 40)}
        ${[[220, 220, -4], [900, 200, 5], [560, 600, 2]].map(([x, y, r]) => `<g transform="rotate(${r} ${x + 220} ${y + 150})">${rect(x, y, 440, 290, C.ink, 18)}${rect(x + 18, y + 18, 404, 254, C.white, 8)}${rect(x + 18, y + 18, 120, 254, C.chalk)}${bar(x + 160, y + 50, 200, 14, C.ink)}${bar(x + 160, y + 80, 230, 9, C.rule)}${bar(x + 160, y + 100, 180, 9, C.rule)}${rect(x + 160, y + 130, 230, 110, C.haze, 8)}</g>`).join('')}
        ${[[220, 640, C.amber], [330, 700, C.mint], [1240, 640, C.coral], [1300, 540, C.amber]].map(([x, y, c]) => rect(x as number, y as number, 120, 120, c as string, 8, `transform="rotate(${(x as number) % 7 - 3} ${(x as number) + 60} ${(y as number) + 60})"`)).join('')}
        ${[[1180, 860], [480, 220], [1420, 330]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="58" fill="${C.white}"/><circle cx="${x}" cy="${y}" r="44" fill="${C.cobalt}"/>`).join('')}`)
    case 'oldtown': // Michael's Gate: a tower with a green roof over a street of pastel houses
      return svg(w, h, `<defs>${lin('sky', '#C9D3FF', '#F4F5F9', 0, 1)}</defs>${rect(0, 0, w, h, 'url(#sky)')}
        ${[[0, 380, '#F0B65A'], [300, 430, '#F2867A'], [1040, 420, '#E5E9FF'], [1300, 360, '#6FCF97']].map(([x, y, c]) => `${rect(x as number, y as number, 300, h, c as string)}<path d="M${x} ${y}l150 -90l150 90z" fill="${C.cobalt8}"/>${[0, 1, 2].map((r) => [0, 1].map((k) => rect((x as number) + 60 + k * 120, (y as number) + 60 + r * 150, 60, 90, C.white, 30)).join('')).join('')}`).join('')}
        ${rect(640, 300, 320, h, C.white)}${rect(700, 160, 200, 160, C.white)}<path d="M690 170L800 -40L910 170Z" fill="${C.green}"/><path d="M800 -40V-120" stroke="${C.ink}" stroke-width="8"/>
        <path d="M720 1066V760a80 80 0 0 1 160 0V1066z" fill="${C.deep}"/><circle cx="800" cy="240" r="44" fill="${C.cobalt}"/><circle cx="800" cy="240" r="34" fill="${C.white}"/>
        ${rect(0, 980, w, 86, C.slate)}`)
    case 'flower': // the poster of the CC0 flower clip: petals in close-up on green
      return svg(w, h, `<defs><radialGradient id="bg" cx=".5" cy=".5" r=".8"><stop offset="0" stop-color="#6FCF97"/><stop offset="1" stop-color="#0F7B47"/></radialGradient></defs>
        ${rect(0, 0, w, h, 'url(#bg)')}
        ${Array.from({ length: 10 }, (_, i) => `<ellipse cx="800" cy="300" rx="120" ry="250" fill="${i % 2 ? '#F2867A' : '#F7B2A8'}" transform="rotate(${i * 36} 800 533)"/>`).join('')}
        <circle cx="800" cy="533" r="110" fill="${C.amber}"/>${Array.from({ length: 14 }, (_, i) => `<circle cx="${800 + Math.cos(i) * 60}" cy="${533 + Math.sin(i * 1.7) * 60}" r="9" fill="#9A5800"/>`).join('')}`)
  }
}

/** The podcast's cover: sound waves under the doorway arch, on the cobalt field (square). */
function podcastCover(s = 1200) {
  const bars = [0.25, 0.5, 0.8, 0.45, 1, 0.65, 0.35, 0.9, 0.55, 0.3, 0.7, 0.4, 0.2]
  return svg(s, s, `<defs>${lin('bg', C.cobalt, C.deep)}</defs>${rect(0, 0, s, s, 'url(#bg)')}
    ${arches(s / 2, s, [180, 300, 420, 540], C.line2, 0.4, 3)}
    <path d="M${s / 2 - 260} ${s * 0.72}V${s * 0.5}a260 260 0 0 1 520 0V${s * 0.72}" fill="none" stroke="${C.white}" stroke-width="64" stroke-linecap="round"/>
    ${bars.map((b, i) => bar(s / 2 - 186 + i * 30, s * 0.6 - b * 120, 16, b * 240, i === 4 ? C.amber : C.white)).join('')}`)
}

/** A portrait without a photo: shoulders, a head and hair in one of the palette's pairs (square). */
const FACES: { bg: [string, string]; skin: string; hair: string; top: string; style: 'short' | 'long' | 'bun' | 'curly' | 'bald' }[] = [
  { bg: [C.haze, C.sky], skin: '#F2C7A5', hair: '#3A2A20', top: C.cobalt, style: 'bun' }, // Ada
  { bg: ['#FBF0DF', '#F0B65A'], skin: '#E8B48F', hair: '#7A4B2A', top: C.deep, style: 'long' }, // Mira
  { bg: ['#E4F3EA', '#6FCF97'], skin: '#F0C9A8', hair: '#1E1E24', top: C.cobalt8, style: 'short' }, // Leo
  { bg: [C.chalk, C.sky2], skin: '#8D5B3E', hair: '#141414', top: C.green, style: 'curly' }, // Sam
  { bg: ['#FDE8E4', '#F2867A'], skin: '#F3CDB3', hair: '#B5651D', top: C.cobalt, style: 'long' }, // Lena
  { bg: [C.haze, C.cobalt], skin: '#EBC2A0', hair: '#C9CCD6', top: C.ink, style: 'short' }, // Grace
  { bg: ['#FBF0DF', C.sky], skin: '#C68A62', hair: '#2B1B12', top: C.coral, style: 'bun' }, // Petra
  { bg: ['#E4F3EA', C.haze], skin: '#F5D3BA', hair: '#5C3B22', top: C.slate, style: 'bald' }, // Tomas
  { bg: [C.chalk, '#F0B65A'], skin: '#A86F4C', hair: '#1A1A1A', top: C.cobalt8, style: 'curly' }, // Nadia
  // TES-492: more of the team (src/cli/seed/people.ts)
  { bg: ['#FDE8E4', C.sky], skin: '#6B4430', hair: '#121212', top: C.amber, style: 'curly' }, // Amara
  { bg: [C.chalk, '#6FCF97'], skin: '#EDC9A6', hair: '#18181C', top: C.slate, style: 'short' }, // Kenji
  { bg: ['#FBF0DF', '#F2867A'], skin: '#D9A47E', hair: '#3B2416', top: C.cobalt, style: 'long' }, // Sofia
  { bg: [C.haze, '#F0B65A'], skin: '#F6D7C0', hair: '#D8B25A', top: C.green, style: 'bun' }, // Anna
]
function face(i: number, s = 600) {
  const f = FACES[i % FACES.length]
  const hair: Record<typeof f.style, string> = {
    short: `<path d="M206 258a94 112 0 0 1 188 0c-44-30-144-30-188 0z" fill="${f.hair}"/>`,
    long: `<path d="M196 330V240a104 110 0 0 1 208 0v90l-30 20V250H226v100z" fill="${f.hair}"/>`,
    bun: `<circle cx="300" cy="128" r="40" fill="${f.hair}"/><path d="M206 250a94 104 0 0 1 188 0z" fill="${f.hair}"/>`,
    curly: Array.from({ length: 9 }, (_, k) => `<circle cx="${222 + k * 19.5}" cy="${168 + (k % 2) * 14}" r="30" fill="${f.hair}"/>`).join(''),
    bald: `<path d="M214 214a86 60 0 0 1 172 0" fill="none" stroke="${f.hair}" stroke-width="10"/>`,
  }
  return svg(s, s, `<defs>${lin('bg', f.bg[0], f.bg[1])}</defs>${rect(0, 0, s, s, 'url(#bg)')}
    <path d="M90 600c0-120 90-190 210-190s210 70 210 190z" fill="${f.top}"/>
    ${rect(266, 330, 68, 90, f.skin, 30)}<ellipse cx="300" cy="262" rx="88" ry="104" fill="${f.skin}"/>${hair[f.style]}`)
}

/** The fictional companies of the logo strip: a small symbol and the name, one ink (SVG, uploaded as is). */
export const DEMO_LOGOS: { key: string; name: string; url: string; symbol: string }[] = [
  { key: 'northwind', name: 'Northwind', url: 'https://example.com/northwind', symbol: '<path d="M4 22L14 4l10 18z" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round"/>' },
  { key: 'kestrel', name: 'Kestrel', url: 'https://example.com/kestrel', symbol: '<path d="M2 16c6-10 18-12 24-6-8-1-12 3-14 9z" fill="currentColor"/>' },
  { key: 'lumen', name: 'Lumen Health', url: 'https://example.com/lumen', symbol: '<circle cx="14" cy="14" r="10" fill="none" stroke="currentColor" stroke-width="3.5"/><path d="M14 8v12M8 14h12" stroke="currentColor" stroke-width="3.5"/>' },
  { key: 'fieldnote', name: 'Fieldnote', url: 'https://example.com/fieldnote', symbol: '<rect x="5" y="3" width="18" height="22" rx="3" fill="none" stroke="currentColor" stroke-width="3.5"/><path d="M10 10h8M10 16h5" stroke="currentColor" stroke-width="3"/>' },
  { key: 'halcyon', name: 'Halcyon Hotels', url: 'https://example.com/halcyon', symbol: '<path d="M3 24V12l11-8 11 8v12" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linejoin="round"/><rect x="11" y="15" width="6" height="9" fill="currentColor"/>' },
  { key: 'orbit', name: 'Orbit Freight', url: 'https://example.com/orbit', symbol: '<ellipse cx="14" cy="14" rx="12" ry="6" fill="none" stroke="currentColor" stroke-width="3" transform="rotate(-20 14 14)"/><circle cx="14" cy="14" r="5" fill="currentColor"/>' },
]
function logoSvg(l: (typeof DEMO_LOGOS)[number], color = '#0D1026') {
  const w = 40 + l.name.length * 15
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w * 4}" height="128" viewBox="0 0 ${w} 32" color="${color}"><g transform="translate(0 2)">${l.symbol}</g><text x="36" y="23" font-family="Helvetica, Arial, sans-serif" font-size="20" font-weight="700" letter-spacing="-0.5" fill="${color}">${l.name}</text></svg>`
}
/** TES-545: a client logo in other colours (the demo's earlier version of the Northwind logo). */
export function clientLogoSvg(key: string, color: string): Uint8Array {
  const l = DEMO_LOGOS.find((x) => x.key === key)
  if (!l) throw new Error(`seed: no client logo "${key}"`)
  return new TextEncoder().encode(logoSvg(l, color))
}

/** Every picture the seed uploads, by key, with its file name and alt text. Rendered in parallel (sharp's thread pool). */
export const DEMO_PICTURES = {
  studio: { file: 'studio-and-website.jpg', alt: 'The Studio and the website side by side in a browser window, drawn in flat cobalt shapes', make: () => studio() },
  pages: { file: 'page-builder-sections.jpg', alt: 'A page assembled from sections: a hero, three cards and a call to action, next to the section list', make: () => pages() },
  chart: { file: 'analytics-chart.jpg', alt: 'A dashboard card with a rising line chart and small bars', make: () => chart() },
  notebook: { file: 'blank-notebook.jpg', alt: 'A blank notebook, a pen and a cup of coffee on a pale desk, seen from above', make: () => notebook() },
  measure45: { file: 'measure-45.jpg', alt: 'A paragraph set 45 characters wide', make: () => measure(45) },
  measure66: { file: 'measure-66.jpg', alt: 'A paragraph set 66 characters wide', make: () => measure(66) },
  measure95: { file: 'measure-95.jpg', alt: 'A paragraph set 95 characters wide', make: () => measure(95) },
  city: { file: 'bratislava-at-dusk.jpg', alt: 'Bratislava at dusk: the castle on its hill, the bridge and the Danube under an orange sky', make: () => scene('city') },
  hall: { file: 'main-hall.jpg', alt: 'The main hall from the back: a lit screen above the stage and rows of seats', make: () => scene('hall') },
  mountains: { file: 'tatras-lake.jpg', alt: 'A still lake below snowy peaks in the High Tatras', make: () => scene('mountains') },
  workshop: { file: 'workshop-table.jpg', alt: 'A workshop table from above: three laptops, sticky notes and coffee cups', make: () => scene('workshop') },
  oldtown: { file: 'michaels-gate.jpg', alt: 'Michael\'s Gate: a white tower with a green roof above a street of pastel houses', make: () => scene('oldtown') },
  flower: { file: 'flower-poster.jpg', alt: 'A pink flower in close-up on a green background', make: () => scene('flower') },
  podcast: { file: 'separe-sessions-cover.jpg', alt: 'The Separe Sessions cover: sound waves under a white arch on cobalt', make: () => podcastCover() },
} as const
export type PictureKey = keyof typeof DEMO_PICTURES

/** Media library metadata of each picture: a title, where it is used, tags. */
export const PICTURE_META: Record<PictureKey, { title: string; description: string; tags: string[] }> = {
  studio: { title: 'Studio and website', description: 'The product, drawn flat: the home page hero, the main image of "Connect an AI agent" and the Web design gallery.', tags: ['illustration', 'product', 'hero'] },
  pages: { title: 'Page builder sections', description: 'A page built from sections, for the home page and Web design.', tags: ['illustration', 'product', 'page builder'] },
  chart: { title: 'Analytics chart', description: 'A dashboard card with a line chart, for Content strategy.', tags: ['illustration', 'analytics'] },
  notebook: { title: 'Blank notebook', description: 'A notebook, a pen and a coffee: the main image of "Hello world" and the Journal\'s hero.', tags: ['illustration', 'writing', 'blog'] },
  measure45: { title: 'Measure: 45 characters', description: 'A paragraph set 45 characters wide, in "Readable type for long articles".', tags: ['illustration', 'typography'] },
  measure66: { title: 'Measure: 66 characters', description: 'A paragraph set 66 characters wide, the main image of "Readable type for long articles".', tags: ['illustration', 'typography'] },
  measure95: { title: 'Measure: 95 characters', description: 'A paragraph set 95 characters wide, in "Readable type for long articles".', tags: ['illustration', 'typography'] },
  city: { title: 'Bratislava at dusk', description: 'The castle and the Danube at dusk, in the photo story and the summit gallery.', tags: ['illustration', 'bratislava', 'events'] },
  hall: { title: 'The main hall', description: 'The summit\'s main hall: the event cover and the photo story\'s main image.', tags: ['illustration', 'events', 'conference'] },
  mountains: { title: 'Lake in the High Tatras', description: 'The speakers\' trip after the summit, in the photo story and on Careers.', tags: ['illustration', 'tatras', 'nature'] },
  workshop: { title: 'Workshop table', description: 'Laptops and sticky notes from above, on Careers, Consultation and in the photo story.', tags: ['illustration', 'team', 'workshop'] },
  oldtown: { title: 'Michael\'s Gate', description: 'Bratislava\'s Old Town near the office, on Team, Careers and in the photo story.', tags: ['illustration', 'bratislava', 'office'] },
  flower: { title: 'Flower poster', description: 'The poster of the CC0 flower clip, in About and "Video on a fast website".', tags: ['illustration', 'video', 'poster'] },
  podcast: { title: 'Separe Sessions cover', description: 'The podcast\'s cover art, on the episode post and the Journal\'s front page.', tags: ['illustration', 'podcast', 'audio'] },
}

/** The people of the demo: the authors (the team) and the clients quoted on the site, each with a drawn portrait. */
export const DEMO_FACES = ['ada', 'mira', 'leo', 'sam', 'lena', 'grace', 'petra', 'tomas', 'nadia', 'amara', 'kenji', 'sofia', 'anna'] as const
export type FaceKey = (typeof DEMO_FACES)[number]

/** Renders every picture, portrait and logo at once. */
export async function renderDemoPictures(): Promise<{ pictures: Record<PictureKey, Uint8Array>; faces: Record<FaceKey, Uint8Array>; logos: Record<string, Uint8Array> }> {
  const keys = Object.keys(DEMO_PICTURES) as PictureKey[]
  const [pics, faces] = await Promise.all([
    Promise.all(keys.map((k) => jpeg(DEMO_PICTURES[k].make()))),
    Promise.all(DEMO_FACES.map((_, i) => jpeg(face(i), 86))),
  ])
  return {
    pictures: Object.fromEntries(keys.map((k, i) => [k, pics[i]])) as Record<PictureKey, Uint8Array>,
    faces: Object.fromEntries(DEMO_FACES.map((k, i) => [k, faces[i]])) as Record<FaceKey, Uint8Array>,
    logos: Object.fromEntries(DEMO_LOGOS.map((l) => [l.key, new TextEncoder().encode(logoSvg(l))])),
  }
}

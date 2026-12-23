// The cards of the picture tests (test/plugin-seo-card-pictures.test.ts): each built-in template with a photo, without one,
// with the longest title, on a dark background and with a light accent. The references are test/fixtures/share-cards/
// (plugins/seo/scripts/build-references.mjs draws them). Then the layouts: every block at least once, each place of the
// picture, both grounds, the rows with too much text and a text that reads from right to left.
import { createRequire } from 'node:module'
import { ogLayoutRoot, type OgLayout } from '../sdk/og.js'
const { STARTERS } = (await import('../plugins/seo/studio/lib/templates.js' as string)) as { STARTERS: Record<string, OgLayout> }

const sharp = createRequire(import.meta.url)('sharp')
/** References are half the size of a card: large enough to see a line break move, small enough for the repository. */
export const REFERENCE = { width: 600, height: 315 }
export const TEMPLATES = ['standard', 'split', 'banner', 'minimal']

/** A photo made of numbers, so that it is the same everywhere: a sky, a sun and a hill. */
async function photo() {
  const w = 1200, h = 800, px = Buffer.alloc(w * h * 3)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const hill = y > 520 + 90 * Math.sin(x / 170), sun = (x - 800) ** 2 + (y - 220) ** 2 < 90 ** 2, i = (y * w + x) * 3
    const c = hill ? [60 + x / 20, 110, 80] : sun ? [255, 214, 110] : [120 + y / 6, 170 + y / 10, 225]
    px[i] = c[0]!; px[i + 1] = c[1]!; px[i + 2] = c[2]!
  }
  return `data:image/jpeg;base64,${(await sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90 }).toBuffer()).toString('base64')}`
}
/** A logo: a square with a hole. */
async function logo() {
  const s = 96, px = Buffer.alloc(s * s * 4)
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) if (!(x > 30 && x < 66 && y > 30 && y < 66)) px.set([43, 63, 216, 255], (y * s + x) * 4)
  return `data:image/png;base64,${(await sharp(px, { raw: { width: s, height: s, channels: 4 } }).png().toBuffer()).toString('base64')}`
}

const LONGEST = 'The complete guide to planning, writing, reviewing, translating, scheduling and publishing content for organisations with more than one brand, more than one language and far more than one opinion about commas, headlines and images in the year ahead'
const THEME = { background: '#ffffff', text: '#111827', muted: '#4b5563', accent: '#2b3fd8', fallbackBackground: '#e5e7eb', headingFont: 'Inter', bodyFont: 'Inter' }
const DARK = { background: '#0b0b14', text: '#f5f5fa', muted: '#a0a0b4', accent: '#7c8cff', fallbackBackground: '#1c1c2b', headingFont: 'Funnel Display' }

/** Every block a layout has, the rows filled to the brim. */
const EVERY: OgLayout = {
  image: { place: 'right', size: 'third' }, ground: 'background',
  top: [{ block: 'logo' }, { block: 'siteName' }, { block: 'text', text: 'New listing' }],
  middle: [{ block: 'eyebrow' }, { block: 'title', size: 's', lines: 2 }, { block: 'line' }, { block: 'subtitle', lines: 2 }, { block: 'field', field: 'price', before: 'From ', after: ' €' }],
  bottom: [{ block: 'author' }, { block: 'date' }, { block: 'siteAddress' }],
}
const LAYOUTS: Record<string, { layout: OgLayout; values?: Record<string, string>; theme?: Record<string, string> }> = {
  'standard': { layout: STARTERS.standard as OgLayout },
  'split-left-accent': { layout: STARTERS.split as OgLayout, theme: { accent: '#ffd400' } },
  'behind': { layout: STARTERS.banner as OgLayout },
  'behind-no-photo': { layout: STARTERS.banner as OgLayout, values: { image: '' } },
  'minimal-longest': { layout: STARTERS.minimal as OgLayout, values: { title: LONGEST } },
  'every-block': { layout: EVERY },
  'every-block-no-photo': { layout: EVERY, values: { image: '' } },
  'rows-too-long': { layout: EVERY, values: { title: LONGEST, author: 'Alexandra Konstantinopoulou-Montgomery, Bartholomew Featherstonehaugh', 'site.host': 'a-very-long-website-address.northwind-traders.example' } },
  'right-to-left': { layout: { ...EVERY, image: { place: 'left', size: 'half' } }, values: { title: 'איך אנחנו מתכננים השקה בשבוע אחד', subtitle: 'מדריך קצר לצוותים קטנים', author: 'נועה לוי' } },
}

/** Every case: `{ name, template, values, theme }` with the values a card binds. */
export async function shareCardCases() {
  const image = await photo(), mark = await logo()
  const cases: Record<string, { title?: string; image?: string; theme?: Record<string, string> }> = {
    'photo': {}, 'no-photo': { image: '' }, 'longest-title': { title: LONGEST }, 'dark': { theme: DARK },
    'light-accent': { theme: { accent: '#ffd400', headingFont: 'Source Serif 4' } },
  }
  const card = (name: string, template: string, def: { root: unknown } | null, c: { title?: string; image?: string; theme?: Record<string, string> }, more: Record<string, string> = {}) => {
    const theme = { ...THEME, ...c.theme }
    return {
      name, template, def, theme,
      values: {
        title: c.title ?? 'How we plan a launch in one week', subtitle: 'A short guide for small teams, from the first draft to the day it goes live.', eyebrow: 'Guide',
        image: c.image ?? image, logo: mark, alt: '', date: '1 Jan 2026', 'site.name': 'Northwind', 'site.host': 'northwind.example', 'type.title': 'Guide',
        ...Object.fromEntries(Object.entries(theme).map(([k, v]) => [`theme.${k}`, v])), ...more,
      } as Record<string, string>,
    }
  }
  return [
    ...TEMPLATES.flatMap((template) => Object.entries(cases).map(([name, c]) => card(`${template}-${name}`, template, null, c))),
    ...Object.entries(LAYOUTS).map(([name, l]) => card(`layout-${name}`, `layout-${name}`, { root: ogLayoutRoot(l.layout) }, { theme: l.theme }, { author: 'Mira Novak', 'field.price': '420,000', ...l.values })),
  ]
}

/** How far a card is from its reference: the mean difference of a channel (0 to 255) and the share of pixels that differ clearly. */
export async function distance(card: Buffer, reference: Buffer) {
  const raw = (b: Buffer) => sharp(b).flatten({ background: '#ffffff' }).resize(REFERENCE.width, REFERENCE.height).removeAlpha().toColourspace('srgb').raw().toBuffer()
  const [a, b] = await Promise.all([raw(card), raw(reference)])
  let sum = 0, off = 0
  for (let i = 0; i < a.length; i += 3) {
    const d = [0, 1, 2].map((k) => Math.abs(a[i + k]! - b[i + k]!))
    sum += d[0]! + d[1]! + d[2]!
    if (Math.max(...d) > 48) off++
  }
  return { mean: sum / a.length, off: off / (a.length / 3) }
}
/** A card as a reference file. */
export const asReference = (card: Buffer): Promise<Buffer> => sharp(card).flatten({ background: '#ffffff' }).resize(REFERENCE.width, REFERENCE.height).jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toBuffer()

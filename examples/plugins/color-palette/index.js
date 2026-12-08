// color-palette: a swatch picker input for `color` (or `string`) fields plus a validator that keeps values on-brand.
// Example plugin for Separe (docs/extending/plugins.md).
//
// Schema usage:
//   defineField({ name: 'accent', type: 'color', options: { component: 'color-palette' },
//     validation: [{ plugin: 'color-palette.inPalette' }] })
// A field can bring its own palette: options: { component: 'color-palette', palette: [{ title: 'Ink', value: '#111827' }] }
import { readFileSync } from 'node:fs'
import { definePlugin } from 'separe/schema'

/** TES-419: the version (and listing data) lives in manifest.json, the plugin's one version source. */
const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

export const DEFAULT_PALETTE = [
  { title: 'Ink', value: '#111827' }, { title: 'Slate', value: '#475569' }, { title: 'Paper', value: '#f8fafc' },
  { title: 'Blue', value: '#2563eb' }, { title: 'Teal', value: '#0d9488' }, { title: 'Green', value: '#16a34a' },
  { title: 'Amber', value: '#d97706' }, { title: 'Red', value: '#dc2626' }, { title: 'Violet', value: '#7c3aed' },
]

/** Palette for a field: the field's own `options.palette`, else the project option, else the defaults. */
export function paletteFor(field, options) {
  const own = field?.options?.palette
  const list = Array.isArray(own) && own.length ? own : Array.isArray(options?.palette) && options.palette.length ? options.palette : DEFAULT_PALETTE
  return list.map((c) => (typeof c === 'string' ? { title: c, value: c } : c)).filter((c) => c && HEX.test(c.value))
}

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase()

export default definePlugin({
  name: manifest.name,
  version: manifest.version,
  title: manifest.title,
  description: manifest.description,
  manifest: new URL('./manifest.json', import.meta.url),
  icon: new URL('./icon.svg', import.meta.url), // the plugin's own icon (docs/reference/plugin-catalog.md#icons)
  options: [
    {
      name: 'palette', type: 'array', title: 'Swatches', description: 'The colours editors can pick, each with a name they recognise (Ink, Brand blue). Drag to change the order.',
      of: [{ type: 'object', name: 'swatch', title: 'Swatch', fields: [{ name: 'title', type: 'string', title: 'Name', validation: { required: true }, options: { placeholder: 'e.g. Brand blue' } }, { name: 'value', type: 'color', title: 'Colour', validation: { required: true } }] }],
      options: { docsAnchor: 'settings' },
      initialValue: DEFAULT_PALETTE,
    },
    { name: 'allowCustom', type: 'boolean', title: 'Allow other colours', description: 'Let editors type any hex colour next to the swatches. Off keeps every colour on brand: other colours get a warning.', initialValue: false },
  ],
  validators: {
    /** Value must be one of the palette colours (unless allowCustom). Empty values pass. */
    inPalette(value, { field, options }) {
      if (value == null || value === '') return true
      if (typeof value !== 'string' || !HEX.test(value)) return 'Use a hex colour like #2563eb'
      if (options.allowCustom) return true
      const palette = paletteFor(field, options)
      return palette.some((c) => same(c.value, value)) || `${value} is not in the palette (${palette.map((c) => c.title).join(', ')})`
    },
  },
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
})

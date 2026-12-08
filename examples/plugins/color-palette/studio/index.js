// color-palette Studio module: a keyboard-accessible swatch picker (radio group semantics) for colour fields.
import { createElement as h, useRef } from 'react'
import { Badge, Button, Input, cn, defineStudioPlugin, icons, usePluginOptions } from '@separecms/studio'

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const FALLBACK = ['#111827', '#475569', '#f8fafc', '#2563eb', '#0d9488', '#16a34a', '#d97706', '#dc2626', '#7c3aed'].map((value) => ({ title: value, value }))

function palette(field, options) {
  const own = field?.options?.palette
  const list = Array.isArray(own) && own.length ? own : Array.isArray(options.palette) && options.palette.length ? options.palette : FALLBACK
  return list.map((c) => (typeof c === 'string' ? { title: c, value: c } : c)).filter((c) => c && HEX.test(c.value))
}

/** Perceived brightness, to pick a readable check mark colour. */
const light = (hex) => {
  const v = hex.length === 4 ? hex.slice(1).split('').map((c) => c + c).join('') : hex.slice(1, 7)
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16))
  return r * 0.299 + g * 0.587 + b * 0.114 > 160
}

function ColorPaletteInput({ field, value, onChange, id, readOnly }) {
  const options = usePluginOptions('color-palette')
  const swatches = palette(field, options)
  const refs = useRef([])
  const current = swatches.findIndex((c) => typeof value === 'string' && c.value.toLowerCase() === value.toLowerCase())
  const custom = typeof value === 'string' && value && current === -1
  const focusAt = (i) => { const n = (i + swatches.length) % swatches.length; refs.current[n]?.focus(); if (!readOnly) onChange(swatches[n].value) }
  const onKey = (e, i) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); focusAt(i + 1) }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); focusAt(i - 1) }
  }
  const Check = icons.Check
  return h('div', { className: 'space-y-2' },
    h('div', { id, role: 'radiogroup', 'aria-label': field.title ?? field.name, className: 'flex flex-wrap gap-2' },
      swatches.map((c, i) => {
        const selected = i === current
        return h('button', {
          key: c.value, type: 'button', role: 'radio', 'aria-checked': selected, 'aria-label': `${c.title} ${c.value}`, title: `${c.title} · ${c.value}`,
          ref: (el) => { refs.current[i] = el },
          tabIndex: selected || (current === -1 && i === 0) ? 0 : -1, disabled: readOnly,
          onClick: () => onChange(selected ? undefined : c.value), onKeyDown: (e) => onKey(e, i),
          className: cn('flex size-8 items-center justify-center rounded-md border shadow-xs transition-shadow focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60',
            selected && 'ring-2 ring-ring ring-offset-2 ring-offset-background'),
          style: { background: c.value },
        }, selected ? h(Check, { className: cn('size-4', light(c.value) ? 'text-black' : 'text-white') }) : null)
      })),
    h('div', { className: 'flex items-center gap-2 text-xs text-muted-foreground' },
      value ? h('span', { className: 'font-mono' }, `${current >= 0 ? swatches[current].title + ' · ' : ''}${value}`) : h('span', null, 'No colour'),
      custom && !options.allowCustom ? h('span', { className: 'text-amber-600 dark:text-amber-400' }, 'not in the palette') : null,
      value && !readOnly ? h(Button, { type: 'button', variant: 'ghost', size: 'xs', onClick: () => onChange(undefined) }, 'Clear') : null),
    options.allowCustom ? h(Input, {
      'aria-label': 'Custom hex colour', placeholder: '#2563eb', className: 'max-w-40 font-mono', readOnly, defaultValue: custom ? value : '',
      onBlur: (e) => { const v = e.target.value.trim(); if (!v) return; if (HEX.test(v)) onChange(v.toLowerCase()) },
    }) : null)
}

// 2026-11-17: the "Preview" settings page (manifest `settings`, `component: "palette-preview"`): the palette in effect in
// this project as editors see it, with the contrast of white and black text on each swatch (WCAG 2.2: 4.5 for body text).
const channel = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
const luminance = (hex) => {
  const v = hex.length === 4 ? hex.slice(1).split('').map((c) => c + c).join('') : hex.slice(1, 7)
  const [r, g, b] = [0, 2, 4].map((i) => channel(parseInt(v.slice(i, i + 2), 16)))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05) }

function PalettePreview() {
  const options = usePluginOptions('color-palette')
  const swatches = palette(null, options)
  return h('div', { className: 'space-y-4', 'data-testid': 'palette-preview' },
    h('p', { className: 'text-sm text-muted-foreground' },
      swatches.length ? `${swatches.length} swatch${swatches.length === 1 ? '' : 'es'} in colour fields of this project. ` : 'No swatches. ',
      options.allowCustom ? 'Editors may also type their own colour.' : 'Editors pick from these only.'),
    h('ul', { className: 'grid gap-3 sm:grid-cols-2 lg:grid-cols-3' }, swatches.map((c) => {
      const white = contrast(c.value, '#ffffff')
      const black = contrast(c.value, '#000000')
      const best = white >= black ? { text: '#ffffff', ratio: white, label: 'White text' } : { text: '#000000', ratio: black, label: 'Black text' }
      return h('li', { key: c.value + c.title, className: 'overflow-hidden rounded-xl border bg-card' },
        h('div', { className: 'flex h-20 items-end p-3 text-lg font-semibold', style: { background: c.value, color: best.text } }, 'Aa'),
        h('div', { className: 'flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm' },
          h('span', { className: 'min-w-0' }, h('span', { className: 'block truncate font-medium' }, c.title), h('span', { className: 'font-mono text-xs text-muted-foreground' }, c.value)),
          h(Badge, { variant: best.ratio >= 4.5 ? 'secondary' : 'outline', className: cn('h-5 px-1.5 text-[11px] font-normal', best.ratio < 4.5 && 'border-amber-500/40 text-amber-700 dark:text-amber-400'), title: `${best.label}: contrast ${best.ratio.toFixed(1)}:1` },
            best.ratio >= 4.5 ? null : h(icons.AlertTriangle, { className: 'size-3', 'aria-hidden': true }), `${best.ratio.toFixed(1)}:1`)))
    })))
}

export default defineStudioPlugin({
  name: 'color-palette',
  fieldComponents: { 'color-palette': ColorPaletteInput },
  settings: { 'palette-preview': PalettePreview },
})

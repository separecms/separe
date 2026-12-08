// slug, color, json.
import { defineFieldType, setting, type AnyField, type FieldIssue } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkSettings, settingPath } from '../check.ts'
import { SLUG_RE } from '../../../lib/text.ts' // TES-744

const COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

export const slugType = defineFieldType({
  name: 'slug', title: 'Slug', category: 'basic',
  description: 'URL-safe identifier { _type: "slug", current }, generated from options.source on create; unique per type unless validation.unique is false.',
  checkDef(f, ctx) {
    if (f.options?.source !== undefined && typeof f.options.source !== 'string') return [{ path: `${ctx.path}.options.source`, message: 'Slug source must be a field name' }]
    return checkSettings(f, ctx.path, { maxLength: 'number' })
  },
  validate(value, f, ctx) {
    if (!isObj(value) || typeof value.current !== 'string') return [ctx.mismatch('{_type:"slug", current}', value)]
    const out: FieldIssue[] = []
    const max = (f.options?.maxLength as number | undefined) ?? 96
    if (value.current.length > max) out.push({ code: 'max', level: 'error', at: 'current', message: `Slug longer than ${max} characters` })
    // TES-744: letters of any script (a site with Cyrillic, Greek or accented URLs keeps them), not spaces or punctuation.
    if (!SLUG_RE.test(value.current)) out.push({ code: 'regex', level: 'error', at: 'current', received: value.current, message: 'Slug may contain letters (of any script), digits, "-", "_" and "/", and starts and ends with a letter or digit',
      hint: 'e.g. "hello-world", "dobryj-den" or "добрый-день"; spaces and punctuation become "-". To keep an old URL that no slug can express, give the page a new slug and add a redirect from the old path (POST /v1/projects/<project>/redirects/<dataset>)' })
    const uniqueOff = ctx.rules.some((r) => r.unique === false)
    if (!uniqueOff && !ctx.isUnique(value.current, 'current')) {
      // A free variant (`-2`, `-3`, …) for the Studio and agents, found with the same uniqueness check.
      const base = value.current.replace(/-\d+$/, '')
      let suggestion: string | undefined
      for (let i = 2; i <= 50 && !suggestion; i++) {
        const s = `${base.slice(0, Math.max(1, max - String(i).length - 1))}-${i}`
        if (s !== value.current && ctx.isUnique(s, 'current')) suggestion = s
      }
      out.push({ code: 'unique', level: 'error', at: 'current', received: value.current, message: `Slug "${value.current}" is already used by another ${ctx.docType}`,
        ...(suggestion ? { suggestion, hint: `Choose another slug, for example "${suggestion}"` } : { hint: 'Choose another slug' }) })
    }
    return out
  },
  normalize(v) {
    // TES-744: one spelling of each letter (NFC), so "č" typed or pasted decomposed is the same slug and the same URL.
    if (typeof v === 'string') return { _type: 'slug', current: v.normalize('NFC') }
    if (isObj(v)) {
      v._type = 'slug'
      if (typeof v.current === 'string') v.current = v.current.normalize('NFC')
    }
    return v
  },
  tsType: () => 'Slug',
  agentHint: () => '{"_type":"slug","current":"hello-world"}; a plain string "hello-world" is accepted; letters of any script are allowed ("добрый-день")',
  translatable: () => true,
  optionsSchema: { type: 'object', properties: { source: { type: 'string', title: 'Generate from field' }, maxLength: { type: 'integer', default: 96 } } },
})

/** Palette colours: hex strings or `{ value, title? }` (the 0.2 color-palette plugin format). */
const paletteOf = (f: AnyField): string[] | undefined => {
  const p = setting<unknown[]>(f, 'palette')
  return Array.isArray(p) ? p.map((c) => (typeof c === 'string' ? c : isObj(c) ? String(c.value) : String(c))) : undefined
}

export const colorType = defineFieldType({
  name: 'color', title: 'Color', category: 'basic', primitive: 'string',
  description: 'A hex colour ("#4f46e5"; 8 digits with alpha). options.palette offers swatches; options.paletteOnly restricts to them.',
  checkDef(f, ctx) {
    const out = checkSettings(f, ctx.path, { alpha: 'boolean', paletteOnly: 'boolean' })
    const raw = setting(f, 'palette')
    if (raw !== undefined && !Array.isArray(raw)) out.push({ path: settingPath(f, 'palette', ctx.path), message: 'palette must be an array of hex colours or { value, title }' })
    const palette = paletteOf(f)
    if (Array.isArray(palette)) palette.forEach((c, i) => { if (!COLOR_RE.test(c)) out.push({ path: `${settingPath(f, 'palette', ctx.path)}[${i}]`, message: 'Palette colours are hex strings like "#ff8800" (or { value, title })' }) })
    if (setting(f, 'paletteOnly') && !palette?.length) out.push({ path: settingPath(f, 'paletteOnly', ctx.path), message: 'paletteOnly needs a non-empty palette' })
    return out
  },
  validate(value, f, ctx) {
    if (typeof value !== 'string' || !COLOR_RE.test(value)) return [ctx.mismatch('hex colour like #ff8800', value)]
    if (setting(f, 'alpha') === false && value.length === 9) return [{ code: 'invalid_color', level: 'error', received: value, message: 'This colour has no alpha channel; use 3 or 6 hex digits' }]
    const palette = paletteOf(f)
    if (setting(f, 'paletteOnly') && palette?.length && !palette.some((c) => c.toLowerCase() === value.toLowerCase())) {
      return [{ code: 'choice_not_allowed', level: 'error', received: value, message: 'Pick one of the palette colours', hint: `Palette: ${palette.join(', ')}` }]
    }
  },
  normalize: (v) => (typeof v === 'string' && /^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(v.trim()) ? `#${v.trim()}` : typeof v === 'string' ? v.trim() : v),
  tsType: () => 'string',
  agentHint: (f) => { const p = paletteOf(f); return `a hex colour string, e.g. "#4f46e5"${setting(f, 'paletteOnly') && p?.length ? ` (one of ${p.join(', ')})` : ''}` },
  optionsSchema: { type: 'object', properties: { alpha: { type: 'boolean', title: 'Allow transparency' }, palette: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { value: { type: 'string' }, title: { type: 'string' } }, required: ['value'] }] }, title: 'Palette' }, paletteOnly: { type: 'boolean', title: 'Only palette colours' } } },
})

export const jsonType = defineFieldType({
  name: 'json', title: 'JSON', category: 'advanced',
  description: 'Any JSON value, stored without validation.',
  fromForm: (s) => { try { return JSON.parse(s) } catch { return s } },
  tsType: () => 'unknown',
  agentHint: () => 'any JSON value',
})

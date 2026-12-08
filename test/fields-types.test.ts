// WS-L: every field type end to end through the write pipeline: normalization of loose input, validation codes,
// conditions, typegen and the agent digest. 0.17: Sanity's types only (lists, arrays of objects, references).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './fields-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { schemaDigest } from '../src/schema/digest.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { isTranslatableField } from '../src/schema/i18n.ts'
import type { SchemaDefinition, TypeDef } from '../src/schema/types.ts'
import { formatDateValue, phpDateFormatToPattern, isPhpDateFormat } from '../src/schema/fields/shared/dateformat.ts'

const SHOWCASE: TypeDef = {
  name: 'showcase', type: 'document',
  fieldsets: [{ name: 'cta', title: 'Call to action', collapsible: true }],
  fields: [
    { name: 'title', type: 'string', validation: { required: true }, width: '1/2', placeholder: 'Title' },
    { name: 'volume', type: 'range', options: { min: 0, max: 10, step: 2 } },
    // 0.17: Sanity's choices: a string with options.list, an array of strings with options.list (checkboxes) or tags.
    { name: 'size', type: 'string', options: { list: [{ value: 'sm', title: 'Small' }, { value: 'lg', title: 'Large' }], layout: 'radio' } },
    { name: 'tags', type: 'array', of: [{ type: 'string' }], validation: { max: 2 }, options: { list: ['a', 'b', 'c'] } },
    { name: 'free', type: 'array', of: [{ type: 'string' }], options: { layout: 'tags' } },
    { name: 'flag', type: 'boolean', options: { layout: 'checkbox' } },
    { name: 'brand', type: 'color', options: { palette: ['#ff0000', { value: '#00ff00', title: 'Green' }], paletteOnly: true } },
    { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'callout' }] },
    { name: 'photos', type: 'array', of: [{ type: 'image', fields: [{ name: 'alt', type: 'string' }] }], options: { layout: 'grid' }, validation: { max: 3 } },
    { name: 'video', type: 'embed', options: { providers: ['youtube', 'vimeo'] } },
    { name: 'related', type: 'array', of: [{ type: 'reference', to: [{ type: 'showcase' }] }], validation: { max: 2 } },
    { name: 'cta', type: 'link', fieldset: 'cta', options: { kinds: ['internal', 'external', 'email', 'phone', 'anchor'], text: 'required' } },
    { name: 'owner', type: 'user', options: { roles: ['editor'] } },
    { name: 'opens', type: 'time', options: { step: 15 } },
    { name: 'place', type: 'geopoint', options: { search: true } },
    { name: 'faq', type: 'array', validation: { max: 2 }, of: [{ type: 'object', name: 'faqItem', fields: [{ name: 'q', type: 'string', validation: { required: true } }, { name: 'a', type: 'text' }] }] },
    { name: 'sections', type: 'array', options: { visibility: true }, of: [
      { type: 'object', name: 'hero', title: 'Hero', fields: [{ name: 'heading', type: 'string' }] },
      { type: 'object', name: 'quote', fields: [{ name: 'text', type: 'text' }] },
      { type: 'callout', name: 'note' },
    ] },
    { name: 'seo', type: 'seoFields' },
    { name: 'help', type: 'message', description: 'Fill the **CTA** only for landing pages.', options: { tone: 'info' } },
    { name: 'hasCta', type: 'boolean' },
    { name: 'ctaLabel', type: 'string', validation: { required: true }, hidden: { field: 'hasCta', op: '!=', value: true } },
    { name: 'ctaNote', type: 'string', validation: { required: { all: [{ field: 'hasCta', op: '==', value: true }, { field: 'size', op: 'in', value: ['lg'] }] } } },
    { name: 'internal', type: 'string', hidden: true, validation: { max: 3 } },
    { name: 'locked', type: 'string', readOnly: { field: 'hasCta', op: '==', value: true } },
    { name: 'starts', type: 'date', initialValue: '2026-01-01' },
  ],
}
const CALLOUT: TypeDef = { name: 'callout', type: 'object', fields: [{ name: 'text', type: 'string' }] }
const SEO: TypeDef = { name: 'seoFields', type: 'object', fields: [{ name: 'title', type: 'string' }, { name: 'description', type: 'text' }] }
const SCHEMA: SchemaDefinition = { types: [SHOWCASE, CALLOUT, SEO] }

test('the showcase schema with Sanity\'s types is valid and stored as written', () => {
  assert.deepEqual(checkSchema(SCHEMA), [])
  const idx = new SchemaIndex(SCHEMA)
  assert.deepEqual(idx.get('showcase'), SHOWCASE, 'no sugar: the expanded type is the stored one')
  // The ACF-style types are gone: each one names its Sanity replacement in the error.
  for (const type of ['select', 'repeater', 'flexible', 'relationship', 'richText', 'clone', 'terms']) {
    const issues = checkSchema({ types: [{ name: 'x', type: 'document', fields: [{ name: 'f', type }] }] } as never)
    assert.ok(issues.some((i) => i.path === 'types[0].fields[0].type' && /Unknown field type/.test(i.message)), type)
  }
})

test('range, string lists, array lists, boolean, color, time, date and geopoint: loose input is normalized, bad values get codes', () => {
  const { write } = setup(SCHEMA)
  const ok = write('showcase', {
    title: 'A', volume: '4', size: 'Large', tags: ['a', 'c'], free: ['anything'], flag: 'yes', brand: '00FF00', opens: '9:15 pm',
    place: '48.1486, 17.1077', starts: '2026-11-06T10:00:00Z',
  })
  assert.deepEqual(ok.codes, [])
  assert.equal(ok.doc.volume, 4)
  assert.equal(ok.doc.size, 'lg') // title → value
  assert.deepEqual(ok.doc.tags, ['a', 'c'])
  assert.equal(ok.doc.flag, true)
  assert.equal(ok.doc.brand, '#00FF00')
  assert.equal(ok.doc.opens, '21:15')
  assert.deepEqual(ok.doc.place, { _type: 'geopoint', lat: 48.1486, lng: 17.1077 })
  assert.equal(ok.doc.starts, '2026-11-06')

  const bad = write('showcase', { title: 'B', volume: 5, size: 'xl', tags: ['a', 'b', 'c'], brand: '#123456', opens: '09:10', place: { lat: 91, lng: 0 } })
  assert.ok(bad.codes.includes('volume:step'), bad.codes.join())
  assert.ok(bad.codes.includes('size:not_in_list'))
  assert.ok(bad.codes.includes('tags:max'))
  assert.ok(write('showcase', { title: 'B2', tags: ['a', 'z'] }).codes.includes('tags[1]:not_in_list'))
  assert.ok(bad.codes.includes('brand:choice_not_allowed'))
  assert.ok(bad.codes.includes('opens:step'))
  assert.ok(bad.codes.includes('place.lat:invalid_geopoint'))
  const time = write('showcase', { title: 'C', opens: '25:00' })
  assert.ok(time.codes.includes('opens:invalid_time'))
  const range = write('showcase', { title: 'D', volume: 12 })
  assert.ok(range.codes.includes('volume:max'))
})

test('link: plain strings become typed links; kinds, hrefs and required text are checked', () => {
  const { write } = setup(SCHEMA)
  const base = { title: 'L' }
  const ext = write('showcase', { ...base, cta: { href: 'https://example.com', text: 'Go' } })
  assert.deepEqual(ext.doc.cta, { _type: 'link', kind: 'external', href: 'https://example.com', text: 'Go' })
  assert.deepEqual(ext.codes, [])
  assert.equal(write('showcase', { ...base, cta: { href: 'mailto:hi@example.com', text: 'Mail' } }).doc.cta.kind, 'email')
  assert.equal(write('showcase', { ...base, cta: { href: 'tel:+421 900 123 456', text: 'Call' } }).doc.cta.href, '+421 900 123 456')
  assert.deepEqual(write('showcase', { ...base, cta: '#contact' }).doc.cta, { _type: 'link', kind: 'anchor', anchor: 'contact' })
  assert.ok(write('showcase', { ...base, cta: '#contact' }).codes.includes('cta.text:required'))
  assert.ok(write('showcase', { ...base, cta: { kind: 'external', href: 'javascript:alert(1)', text: 'x' } }).codes.includes('cta.href:invalid_link'))
  assert.ok(write('showcase', { ...base, cta: { kind: 'file', reference: 'file-abc-pdf', text: 'x' } }).codes.includes('cta.kind:link_kind_not_allowed'))
  const internal = write('showcase', { ...base, cta: { reference: 'drafts.nope', text: 'Read' } })
  assert.equal(internal.doc.cta.kind, 'internal')
  assert.deepEqual(internal.doc.cta.reference, { _type: 'reference', _ref: 'nope' })
  assert.ok(internal.warn.includes('cta.reference:reference_missing'))
})

test('embed, user, arrays of references, image grids and Portable Text: normalization and validation', () => {
  const { write, project } = setup(SCHEMA, { members: { u1: 'editor', u2: 'viewer' } })
  void project
  const base = { title: 'E' }
  const e = write('showcase', { ...base, video: 'https://youtu.be/abc', owner: 'u1', related: ['a', 'b'], photos: ['image-1', 'image-2'], body: 'Hello **world**' })
  assert.deepEqual(e.doc.video, { _type: 'embed', url: 'https://youtu.be/abc', provider: 'youtube' })
  assert.deepEqual(e.doc.owner, { _type: 'userRef', id: 'u1' })
  assert.deepEqual(e.doc.related.map((r: any) => [r._type, r._ref]), [['reference', 'a'], ['reference', 'b']])
  assert.deepEqual(e.doc.photos.map((p: any) => [p._type, p.asset._ref]), [['image', 'image-1'], ['image', 'image-2']])
  assert.equal(e.doc.body[0]._type, 'block')
  assert.ok(e.codes.includes('photos[0].asset:asset_missing'))
  // 2026-12-02: the hint names the HTTP route and the SDK as well as the MCP tool (validation runs for every caller).
  const missing = e.errors.find((x) => x.code === 'asset_missing')!
  for (const want of ['POST /p/<project>/v1/assets/images/<dataset>', "client.assets.upload('image'", 'upload_asset']) assert.ok(missing.hint?.includes(want), String(missing.hint))
  const bad = write('showcase', { ...base, video: 'https://example.com/v', owner: 'u2' })
  assert.ok(bad.codes.includes('video.url:embed_provider_not_allowed'), bad.codes.join())
  assert.ok(bad.warn.includes('owner:user_role_not_allowed'))
  assert.ok(write('showcase', { ...base, owner: 'ghost' }).warn.includes('owner:user_missing'))
  assert.ok(write('showcase', { ...base, video: { url: 'ftp://x' } }).codes.includes('video.url:invalid_embed'))
  assert.ok(write('showcase', { ...base, related: ['a', 'b', 'c'] }).codes.includes('related:max'))
})

test('arrays of objects and page builders: item types, counts, hidden items', () => {
  const { write } = setup(SCHEMA)
  const r = write('showcase', { title: 'R', faq: [{ q: 'One' }, { a: 'no q' }], sections: [{ _type: 'hero', heading: 'a' }, { _type: 'quote', text: 'b' }] })
  assert.equal(r.doc.faq[0]._type, 'faqItem')
  assert.equal(typeof r.doc.faq[0]._key, 'string')
  assert.ok(r.codes.includes('faq[1].q:required'))
  const many = write('showcase', { title: 'R2', faq: [{ q: '1' }, { q: '2' }, { q: '3' }] })
  assert.ok(many.codes.includes('faq:max'))
  // A page builder: items may be hidden (errors inside become warnings).
  const hidden = write('showcase', { title: 'R3', sections: [{ _type: 'quote', text: 'q' }, { _type: 'note', _hidden: true }] })
  assert.equal(hidden.doc.sections[1]._hidden, true)
})

test('conditions: fields hidden by a condition are skipped, a required condition makes required conditional, values are kept', () => {
  const { write } = setup(SCHEMA)
  const base = { title: 'C' }
  const off = write('showcase', { ...base, hasCta: false, ctaLabel: 42 })
  assert.equal(off.codes.some((c) => c.startsWith('ctaLabel')), false) // not validated while hidden
  assert.equal(off.doc.ctaLabel, 42) // kept
  const on = write('showcase', { ...base, hasCta: true })
  assert.ok(on.codes.includes('ctaLabel:required'))
  assert.equal(on.codes.includes('ctaNote:required'), false) // size is not lg
  assert.ok(write('showcase', { ...base, hasCta: true, size: 'lg', ctaLabel: 'Go' }).codes.includes('ctaNote:required'))
  // `hidden: true` only hides the field in the Studio: it is still validated. A readOnly condition changes nothing here.
  assert.ok(write('showcase', { ...base, internal: 'too long' }).codes.some((c) => c.startsWith('internal')))
  assert.equal(write('showcase', { ...base, hasCta: true, ctaLabel: 'Go', locked: 'x' }).codes.some((c) => c.startsWith('locked')), false)
})

test('initialValue is applied on create; message fields store nothing and are not validated', () => {
  const { write } = setup(SCHEMA)
  const d = write('showcase', { title: 'D', help: 'ignored' })
  assert.equal(d.doc.starts, '2026-01-01')
  assert.equal(d.codes.some((c) => c.startsWith('help')), false)
})

test('typegen covers every field type', () => {
  const ts = generateTypes(SCHEMA, ['en'])
  for (const want of [
    'volume?: number', 'size?: "sm" | "lg"', 'free?: Array<string>', 'cta?: SepareLink', 'owner?: SepareUserRef', 'video?: SepareEmbed',
    'opens?: string', 'export interface SepareLink', 'export interface SepareUserRef', 'export interface SepareEmbed', 'seo?: SeoFields', '_type: "faqItem"',
    'related?: Array<(Reference<"showcase"> & { _type: "reference"; _key: string })>', 'ctaLabel?: string',
  ]) assert.ok(ts.includes(want), `missing ${want}\n${ts}`)
  assert.equal(ts.includes('help'), false) // message: no property
  assert.match(ts, /place\?: \{ _type\?: "geopoint"; lat: number; lng: number; alt\?: number; address\?: string; zoom\?: number \}/)
})

test('agent digest: Sanity notation, conditions, value shapes', () => {
  const d = schemaDigest(new SchemaIndex(SCHEMA), { dataset: 'production', locales: ['en'], defaultLocale: 'en' })
  assert.match(d, /faq:array\(faqItem:\{q,a\}\)/)
  assert.match(d, /related:ref→showcase\[\]/)
  assert.match(d, /size:"sm"\|"lg"/)
  assert.match(d, /cta:link\(internal\|external\|email\|phone\|anchor\)/)
  assert.match(d, /seo:seoFields/)
  assert.match(d, /ctaLabel:string\* \[hidden if hasCta != true\]/)
  assert.match(d, /ctaNote:string \[\*if hasCta == true && size in \["lg"\]\]/)
  assert.match(d, /\[hidden if …\] fields are hidden and not validated/)
  assert.match(d, /Field values/)
  assert.match(d, /- link: a link object/)
  assert.equal(/- string:/.test(d), false) // plain types need no hint
})

test('translation policy comes from the field types', () => {
  const idx = new SchemaIndex(SCHEMA)
  const f = (n: string) => idx.get('showcase')!.fields.find((x) => x.name === n)!
  assert.equal(isTranslatableField(f('body'), idx), true)
  assert.equal(isTranslatableField(f('size'), idx), false)
  assert.equal(isTranslatableField(f('volume'), idx), false)
  assert.equal(isTranslatableField(f('faq'), idx), true) // has a string sub-field
  assert.equal(isTranslatableField(f('cta'), idx), true) // link text
})

test('TES-232: displayFormat patterns (Unicode tokens, quoted literals, PHP formats from ACF)', () => {
  assert.equal(formatDateValue('2026-11-06', 'd. M. yyyy'), '6. 11. 2026')
  assert.equal(formatDateValue('2026-11-06', 'EEEE d MMMM yyyy'), 'Friday 6 November 2026')
  assert.equal(formatDateValue('2026-11-06', "EEE, d MMM ''yy"), "Fri, 6 Nov '26")
  assert.equal(formatDateValue('2026-11-06', "d 'de' MMMM", { locale: 'es' }), '6 de noviembre')
  assert.equal(formatDateValue('2026-11-06T13:05:09.000Z', 'dd/MM/yyyy HH:mm:ss', { timeZone: 'Europe/Bratislava' }), '06/11/2026 14:05:09')
  assert.equal(formatDateValue('2026-11-06T00:30:00.000Z', 'h:mm a', { timeZone: 'UTC' }), '12:30 AM')
  assert.equal(formatDateValue('not a date', 'd'), null)
  // PHP formats (ACF exports before 0.3.2 kept them as written) are recognised and converted.
  assert.equal(phpDateFormatToPattern('d/m/Y g:i a'), 'dd/MM/yyyy h:mm a')
  assert.equal(phpDateFormatToPattern('l jS \\o\\f F'), "EEEE d 'of' MMMM")
  assert.deepEqual(['d/m/Y', 'd/m/y', 'F j, Y', 'd. M. yyyy', 'h:mm a', 'dd/MM/yyyy HH:mm'].map(isPhpDateFormat), [true, true, true, false, false, false])
  assert.equal(formatDateValue('2026-11-06T13:05:09.000Z', 'd/m/Y g:i a', { timeZone: 'UTC' }), '06/11/2026 1:05 PM')
})

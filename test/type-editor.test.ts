// TES-480: the type builder's model (src/schema/type-editor.ts). Every palette kind makes a field the server's
// meta-validation accepts; drafts round-trip without losing keys; the operations (add, move, nest, remove, sections),
// the rules in plain words, the readable problems, undo and redo, and the AI proposal built through the same palette.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkSchema } from '../src/schema/meta.ts'
import {
  COMPUTED_KINDS, PALETTE, PROPOSAL_KINDS, PROPOSAL_SCHEMA, acceptProposed, addField, addOnTab, addSection, allFields, applyRename, conditionValue, contextOf, discardProposed, draftIssues, duplicateField,
  fieldsOf, findField, historyOf, historyPush, historyRedo, historyUndo, isDirty, isRequired, kindInfo, kindOf, linesToOptions, markProposed, moveField, moveTargets, newField,
  openDraft, optionLines, paletteFor, proposalToType, proposedCount, removeField, removeSection, removedSaved, reorderField, replaceField, ruleOf, searchPalette,
  toTypeDef, uniqueName, updateField, updateSection, updateType, withRule, type Json,
} from '../src/schema/type-editor.ts'

const AUTHOR: Json = { name: 'author', type: 'document', title: 'Author', fields: [{ name: 'name', type: 'string' }] }
const LEAD: Json = { name: 'lead', type: 'document', title: 'Lead', visibility: 'private', fields: [{ name: 'email', type: 'email' }] }
const TOPIC: Json = { name: 'topic', type: 'document', title: 'Topic', taxonomy: { hierarchical: true }, fields: [] }
const SEO: Json = { name: 'seoBlock', type: 'object', title: 'SEO block', fields: [{ name: 'metaTitle', type: 'string' }] }
const POST: Json = {
  name: 'post', type: 'document', title: 'Post', icon: 'newspaper', preview: { select: { title: 'title' } },
  fields: [
    { name: 'title', type: 'string', title: 'Title', validation: { required: true } },
    { name: 'slug', type: 'slug', options: { source: 'title' } },
    { name: 'kind', type: 'string', options: { list: ['news', { value: 'guide', title: 'Guide' }] } },
    { name: 'hero', type: 'object', fields: [{ name: 'heading', type: 'string' }, { name: 'image', type: 'image' }] },
    { name: 'steps', type: 'array', of: [{ type: 'object', name: 'step', fields: [{ name: 'text', type: 'text' }] }] },
    { name: 'topics', type: 'array', of: [{ type: 'reference', to: [{ type: 'topic' }] }] },
    { name: 'custom', type: 'string', customKey: { kept: true }, validation: [{ expr: 'true', message: 'x' }] },
  ],
}
const SCHEMA = [AUTHOR, LEAD, TOPIC, SEO, POST]
const ctx = contextOf(SCHEMA, 'post')
const valid = (type: Json) => checkSchema({ types: [...SCHEMA.filter((t) => t.name !== type.name), type] })

test('context: document types, taxonomies, reusable groups and private types', () => {
  assert.deepEqual(ctx.documentTypes.map((t) => t.name), ['author', 'lead', 'post'])
  assert.deepEqual(ctx.taxonomies, [{ name: 'topic', title: 'Topic', hierarchical: true }])
  assert.deepEqual(ctx.objectTypes, [{ name: 'seoBlock', title: 'SEO block' }])
  assert.deepEqual(ctx.privateTypes, ['lead'])
  assert.deepEqual(contextOf(SCHEMA, 'seoBlock').objectTypes, [], 'a group does not offer itself')
})

test('palette: every kind makes a field the server accepts, and is recognised again', () => {
  const items = paletteFor(ctx)
  assert.equal(new Set(items.map((i) => i.id)).size, items.length, 'ids are unique')
  assert.ok(items.some((i) => i.id === 'taxonomy:topic') && items.some((i) => i.id === 'group:seoBlock'))
  for (const kind of items) {
    if (COMPUTED_KINDS.includes(kind.id)) continue // TES-482 (N2): they need a relation or an expression first (next test)
    const d = addField(openDraft({ name: 'sample', type: 'document', title: 'Sample', fields: [{ name: 'title', type: 'string' }] }, { isNew: true }), null, newField(kind, [{ name: 'title', type: 'string' }], ctx))
    const type = toTypeDef(d)
    assert.deepEqual(valid(type), [], `${kind.id}: ${JSON.stringify(type)}`)
    const f = (type.fields as Json[])[1]
    assert.equal(kindOf(f, ctx), kind.id, `${kind.id} is recognised`)
    assert.equal(kindInfo(f, ctx).title, kind.title)
    assert.ok(kind.title && kind.description && kind.icon && kind.shape, `${kind.id} has a title, a description, an icon and a preview`)
  }
  assert.equal(kindInfo({ name: 'x', type: 'pluginThing' }, ctx).title, 'Plugin thing', 'unknown types get a stand-in')
  assert.deepEqual(PROPOSAL_KINDS.slice(0, PALETTE.length - COMPUTED_KINDS.length), PALETTE.filter((p) => !COMPUTED_KINDS.includes(p.id)).map((p) => p.id))
})

test('TES-482 (N2): rollups and formulas: palette kinds, recognised again, and the draft says what they still need', () => {
  const base = { name: 'project', type: 'document', title: 'Project', fields: [{ name: 'title', type: 'string' }, { name: 'due', type: 'date' }, { name: 'lead', type: 'reference', to: [{ type: 'post' }] }] }
  const rollup = PALETTE.find((p) => p.id === 'rollup')!
  const formula = PALETTE.find((p) => p.id === 'formula')!
  assert.deepEqual([rollup.category, formula.category], ['relation', 'advanced'])
  assert.ok(!(PROPOSAL_KINDS as readonly string[]).includes('rollup') && !(PROPOSAL_KINDS as readonly string[]).includes('formula'), 'a model never proposes a computed field')
  let d = addField(openDraft(base, { isNew: true }), null, newField(rollup, base.fields, ctx, 'Lead count'))
  d = addField(d, null, newField(formula, d.def.fields, ctx, 'Late'))
  const [r, f] = d.def.fields.slice(3)
  assert.deepEqual([kindOf(r, ctx), kindOf(f, ctx)], ['rollup', 'formula'])
  assert.deepEqual(draftIssues(d, ctx).map((i) => i.message), ['Lead count needs a relation: the reference field or relation whose documents it reads', 'Late needs an expression'])
  d = updateField(d, r._k, { options: { relation: 'lead', calc: 'count' } })
  d = updateField(d, f._k, { options: { expression: 'due < now()', returns: 'boolean' } })
  assert.deepEqual(draftIssues(d, ctx), [])
  assert.deepEqual(valid(toTypeDef(d)), [], 'the server accepts them')
  d = updateField(d, f._k, { options: { expression: 'due < now()', returns: 'percent' } })
  assert.deepEqual(draftIssues(d, ctx).map((i) => i.message), ['Late needs what it returns: text, a number, yes or no, or a date'])
  // Inside a group, or on an object type: not a place for a computed field.
  const nested = openDraft({ name: 'box', type: 'object', fields: [{ name: 'n', type: 'formula', options: { expression: '1', returns: 'number' } }] })
  assert.match(draftIssues(nested, ctx)[0].message, /belongs to the fields of a document type/)
})

test('palette search matches titles, descriptions and keywords', () => {
  const items = paletteFor(ctx)
  assert.deepEqual(searchPalette(items, 'repeater').map((i) => i.id), ['list'])
  assert.ok(searchPalette(items, 'dropdown').some((i) => i.id === 'select'))
  assert.deepEqual(searchPalette(items, 'topic').map((i) => i.id), ['taxonomy:topic'])
  assert.equal(searchPalette(items, '  ').length, items.length)
  assert.deepEqual(searchPalette(items, 'nothing matches this'), [])
})

test('drafts round-trip the stored JSON without losing keys', () => {
  const d = openDraft(POST)
  assert.deepEqual(toTypeDef(d), POST)
  assert.equal(isDirty(d, POST), false)
  assert.ok(allFields(d).every((f) => f.node._k && f.node._saved === f.node.name))
  assert.deepEqual(allFields(d).map((f) => f.path.join('.')), ['title', 'slug', 'kind', 'hero', 'hero.heading', 'hero.image', 'steps', 'steps.step.text', 'topics', 'custom'])
  assert.equal(JSON.stringify(toTypeDef(d)).includes('_k'), false)
  const fresh = openDraft(POST, { isNew: true })
  assert.ok(allFields(fresh).every((f) => !f.node._saved))
  assert.equal(isDirty(fresh, undefined), true)
})

test('add, update, reorder, duplicate and remove', () => {
  let d = openDraft(POST)
  const price = newField(PALETTE.find((p) => p.id === 'number')!, d.def.fields, ctx, 'Price')
  d = addField(d, null, price, 1)
  assert.deepEqual(d.def.fields.map((f) => f.name).slice(0, 3), ['title', 'price', 'slug'])
  assert.equal(isDirty(d, POST), true)
  d = updateField(d, price._k, { title: 'Price (EUR)', description: 'Without VAT', hidden: undefined })
  assert.equal(findField(d, price._k)!.node.description, 'Without VAT')
  d = reorderField(d, price._k, 99)
  assert.equal(d.def.fields.at(-1)!.name, 'price')
  d = duplicateField(d, price._k)
  assert.equal(d.def.fields.at(-1)!.name, 'priceCopy')
  assert.equal(d.def.fields.at(-1)!._saved, undefined)
  d = removeField(d, price._k)
  assert.equal(findField(d, price._k), null)
  assert.deepEqual(valid(toTypeDef(d)), [])
  assert.equal(uniqueName([{ name: 'a' }, { name: 'a2' }], 'a'), 'a3')
  // A second field of the same kind gets a free name and a title that tells them apart.
  const second = newField(PALETTE.find((p) => p.id === 'text')!, [{ name: 'text' }], ctx)
  assert.deepEqual([second.name, second.title], ['text2', 'Text 2'])
  // A slug follows the title field of its list.
  assert.deepEqual(newField(PALETTE.find((p) => p.id === 'slug')!, [{ name: 'title', type: 'string' }], ctx).options, { source: 'title' })
  // TES-685: a new image field and a new gallery start with focal points on.
  for (const id of ['image', 'gallery']) assert.deepEqual(newField(PALETTE.find((p) => p.id === id)!, [], ctx).options, { hotspot: true }, id)
})

test('nest: add into a group and a list item, move between lists', () => {
  let d = openDraft(POST)
  const hero = d.def.fields.find((f) => f.name === 'hero')!
  const step = d.def.fields.find((f) => f.name === 'steps')!.of![0]
  d = addField(d, hero._k, newField(PALETTE.find((p) => p.id === 'url')!, hero.fields!, ctx, 'Link'))
  d = addField(d, step._k, newField(PALETTE.find((p) => p.id === 'image')!, step.fields!, ctx, 'Photo'))
  assert.deepEqual(fieldsOf(d, hero._k)!.map((f) => f.name), ['heading', 'image', 'link'])
  assert.deepEqual(fieldsOf(d, step._k)!.map((f) => f.name), ['text', 'photo'])
  assert.equal(fieldsOf(d, 'missing'), null)
  const kind = d.def.fields.find((f) => f.name === 'kind')!
  assert.deepEqual(moveTargets(d, kind._k).map((t) => t.title), ['Hero', 'Steps › step'])
  assert.deepEqual(moveTargets(d, hero._k), [{ owner: step._k, title: 'Steps › step' }], 'a group cannot move into itself')
  d = moveField(d, kind._k, hero._k)
  assert.deepEqual(fieldsOf(d, hero._k)!.map((f) => f.name), ['heading', 'image', 'link', 'kind'])
  assert.equal(findField(d, kind._k)!.node._saved, undefined, 'a moved field is new where it lands: its values do not move')
  assert.equal(findField(d, kind._k)!.depth, 1)
  const heading = fieldsOf(d, hero._k)![0]
  assert.equal(moveTargets(d, heading._k)[0].title, 'Top level')
  d = moveField(d, heading._k, null)
  assert.equal(d.def.fields.at(-1)!.name, 'heading')
  assert.deepEqual(valid(toTypeDef(d)), [])
  assert.deepEqual(removedSaved(d, POST), ['kind'], 'the moved saved field counts as removed at the top level')
})

test('tabs and fieldsets', () => {
  let d = openDraft(POST)
  d = addSection(d, 'groups', 'Content')
  d = addSection(d, 'groups', 'Content')
  d = addSection(d, 'fieldsets', 'Search engines')
  assert.deepEqual(d.def.groups, [{ name: 'content', title: 'Content' }, { name: 'content2', title: 'Content' }])
  assert.deepEqual(d.def.fieldsets, [{ name: 'searchEngines', title: 'Search engines', collapsible: true }])
  d = updateSection(d, 'groups', 'content2', { title: 'Settings' })
  d = updateField(d, d.def.fields[0]._k, { group: 'content', fieldset: 'searchEngines' })
  assert.deepEqual(valid(toTypeDef(d)), [])
  d = removeSection(d, 'groups', 'content')
  d = removeSection(d, 'fieldsets', 'searchEngines')
  assert.equal(d.def.fields[0].group, undefined)
  assert.equal(d.def.fields[0].fieldset, undefined)
  assert.equal('fieldsets' in toTypeDef(d), false, 'empty lists are not saved')
  d = updateType(d, { title: 'Article', description: 'A post', icon: undefined })
  assert.deepEqual([d.def.title, d.def.description, d.def.icon], ['Article', 'A post', undefined])
})

test('rules in plain words keep the other rules', () => {
  const f: Json = { name: 'a', type: 'string' }
  assert.equal(isRequired(f), false)
  f.validation = withRule(f, 'required', true)
  assert.deepEqual(f.validation, { required: true })
  f.validation = withRule(f, 'max', 80)
  assert.deepEqual(f.validation, { required: true, max: 80 })
  f.validation = withRule(f, 'required', false)
  f.validation = withRule(f, 'max', '')
  assert.equal(f.validation, undefined)
  const custom: Json = { name: 'c', type: 'string', validation: [{ expr: 'true', message: 'x' }] }
  custom.validation = withRule(custom, 'required', true)
  assert.deepEqual(custom.validation, [{ expr: 'true', message: 'x' }, { required: true }])
  assert.equal(isRequired(custom), true)
  custom.validation = withRule(custom, 'required', false)
  assert.deepEqual(custom.validation, [{ expr: 'true', message: 'x' }])
  const warn: Json = { name: 'w', type: 'string', validation: { max: 60, level: 'warning' } }
  assert.deepEqual(ruleOf(warn), {}, 'a warning rule is not the plain rule')
  warn.validation = withRule(warn, 'required', true)
  assert.deepEqual(warn.validation, [{ max: 60, level: 'warning' }, { required: true }])
  // TES-750: Required by the server's own rule (src/schema/rules.ts): a warning-level required only warns
  assert.equal(isRequired({ name: 'r', type: 'string', validation: { required: true, level: 'warning' } }), false)
  assert.equal(isRequired({ name: 'r', type: 'string', validation: [{ max: 3 }, { required: true }] }), true)
  assert.deepEqual(optionLines(POST.fields ? (POST.fields as Json[])[2] : {}), ['news', 'guide | Guide'])
  assert.deepEqual(linesToOptions(['news', ' guide | Guide ', '', 'x |']), ['news', { value: 'guide', title: 'Guide' }, 'x'])
  assert.deepEqual([conditionValue('true'), conditionValue('12'), conditionValue('news'), conditionValue('')], [true, 12, 'news', ''])
})

test('problems are readable and point at the field', () => {
  const none = draftIssues(openDraft(POST), ctx)
  assert.deepEqual(none, [])
  let d = openDraft(POST)
  const [title, slug, kind, hero] = d.def.fields
  d = updateField(d, title._k, { name: 'slug' })
  d = updateField(d, kind._k, { options: { list: [] } })
  d = updateField(d, hero._k, { fields: [] })
  d = updateField(d, slug._k, { hidden: { field: 'gone', op: '==', value: 1 }, group: 'missing', validation: { min: 5, max: 2, regex: '(' } })
  d = addField(d, null, { _k: 'x1', name: 'bad name', type: 'reference', to: [] })
  d = addField(d, null, { _k: 'x2', name: 'ref', type: 'reference', to: [{ type: 'ghost' }] })
  d = addField(d, null, { _k: 'x3', name: '_id', type: 'string' })
  const issues = draftIssues(d, ctx)
  const of = (key: string) => issues.filter((i) => i.key === key).map((i) => i.message).join(' | ')
  assert.match(of(slug._k), /Two fields are named "slug"/)
  assert.match(of(slug._k), /made from "title", which is not a field here/)
  assert.match(of(slug._k), /depending on "gone"/)
  assert.match(of(slug._k), /tab "missing"/)
  assert.match(of(slug._k), /minimum is larger/)
  assert.match(of(slug._k), /not a valid regular expression/)
  assert.match(of(kind._k), /at least one option/)
  assert.match(of(hero._k), /group without fields/)
  assert.match(of('x1'), /letters, digits/)
  assert.match(of('x1'), /at least one type to point at/)
  assert.match(of('x2'), /"ghost", which is not a document type/)
  assert.match(of('x3'), /letters, digits|system field/)
  const fresh = openDraft({ name: 'Bad', type: 'document', fields: [] }, { isNew: true })
  assert.deepEqual(draftIssues(fresh, ctx).map((i) => i.path), ['name', 'title', 'fields'])
  assert.match(draftIssues(openDraft({ name: 'author', type: 'document', title: 'A', fields: [{ name: 'a', type: 'string' }] }, { isNew: true }), ctx, { existingTypes: ['author'] })[0].message, /already exists/)
  assert.deepEqual(draftIssues(openDraft(TOPIC), ctx), [], 'a taxonomy needs no fields of its own')
})

test('undo and redo', () => {
  let h = historyOf(1)
  h = historyPush(h, 2)
  h = historyPush(h, 3)
  h = historyPush(h, 4, true)
  assert.deepEqual([h.past, h.present], [[1, 2], 4], 'a merged step replaces the present')
  assert.equal(historyPush(h, 4), h)
  h = historyUndo(h)
  assert.deepEqual([h.present, h.future], [2, [4]])
  h = historyRedo(h)
  assert.equal(h.present, 4)
  h = historyUndo(historyUndo(historyUndo(h)))
  assert.deepEqual([h.past, h.present], [[], 1])
  h = historyPush(h, 9)
  assert.deepEqual(h.future, [], 'a new step drops the redo steps')
  let long = historyOf(0)
  for (let i = 1; i <= 150; i++) long = historyPush(long, i)
  assert.equal(long.past.length, 100)
})

test('a rename done by rename_field is followed by the draft', () => {
  let d = openDraft(POST)
  d = updateField(d, d.def.fields[2]._k, { hidden: { field: 'title', op: 'notEmpty' } })
  d = applyRename(d, 'title', 'headline')
  assert.equal(d.def.fields[0].name, 'headline')
  assert.equal(d.def.fields[0]._saved, 'headline')
  assert.deepEqual(d.def.fields[1].options, { source: 'headline' })
  assert.deepEqual(d.def.fields[2].hidden, { field: 'headline', op: 'notEmpty' })
  assert.deepEqual((d.def.preview as Json).select, { title: 'headline' })
  const cut = openDraft(POST)
  assert.deepEqual(removedSaved(removeField(cut, cut.def.fields[0]._k), POST), ['title'])
  assert.deepEqual(removedSaved(cut, POST), [])
})

test('the advanced editor replaces a field and keeps its identity', () => {
  let d = openDraft(POST)
  const k = d.def.fields[6]._k
  d = replaceField(d, k, { name: 'custom', type: 'text', options: { rows: 2 } })
  assert.deepEqual([d.def.fields[6]._k, d.def.fields[6]._saved, d.def.fields[6].type, d.def.fields[6].customKey], [k, 'custom', 'text', undefined])
})

test('AI proposal: built through the palette, unknown things left out with a reason', () => {
  const proposal = {
    title: 'Event', name: 'Event', description: 'A public event with a date and a place.', notes: 'I assumed one venue.',
    fields: [
      { title: 'Title', name: 'title', kind: 'text', description: '', required: true, options: [], to: [], fields: [] },
      { title: 'Slug', name: 'slug', kind: 'slug', description: '', required: true, options: [], to: [], fields: [] },
      { title: 'Starts', name: 'startsAt', kind: 'datetime', description: 'When doors open', required: true, options: [], to: [], fields: [] },
      { title: 'Format', name: 'format', kind: 'select', description: '', required: false, options: ['Talk', 'Workshop', 'Talk'], to: [], fields: [] },
      { title: 'Speaker', name: 'speaker', kind: 'reference', description: '', required: false, options: [], to: ['author', 'ghost'], fields: [] },
      { title: 'Topics', name: 'topics', kind: 'taxonomy', description: '', required: false, options: [], to: ['topic'], fields: [] },
      { title: 'SEO', name: 'seo', kind: 'group', description: '', required: false, options: [], to: ['seoBlock'], fields: [] },
      { title: 'Agenda', name: 'agenda', kind: 'list', description: '', required: false, options: [], to: [], fields: [
        { title: 'Time', name: 'time', kind: 'time', description: '', required: true, options: [], to: [] },
        { title: 'Nested', name: 'nested', kind: 'object', description: '', required: false, options: [], to: [] },
      ] },
      { title: 'Venue', name: 'venue', kind: 'reference', description: '', required: false, options: [], to: ['venue'], fields: [] },
      { title: 'Region', name: 'region', kind: 'taxonomy', description: '', required: false, options: [], to: ['region'], fields: [] },
      { title: 'Magic', name: 'magic', kind: 'hologram', description: '', required: false, options: [], to: [], fields: [] },
      { title: 'Title again', name: 'title', kind: 'text', description: '', required: false, options: [], to: [], fields: [] },
      { title: '!!!', name: '', kind: 'text', description: '', required: false, options: [], to: [], fields: [] },
    ],
  }
  const r = proposalToType(proposal, ctx)
  assert.equal(r.type.name, 'event')
  assert.equal(r.type.description, 'A public event with a date and a place.')
  assert.deepEqual(r.added, ['title', 'slug', 'startsAt', 'format', 'speaker', 'topics', 'seo', 'agenda'])
  assert.equal(r.skipped.length, 5)
  assert.match(r.skipped.join('\n'), /venue.*does not have/s)
  assert.match(r.skipped.join('\n'), /no taxonomy named region/)
  assert.match(r.skipped.join('\n'), /"hologram" is not offered/)
  assert.match(r.skipped.join('\n'), /already has a field/)
  assert.deepEqual(valid(r.type), [], JSON.stringify(r.type))
  const byName = new Map((r.type.fields as Json[]).map((f) => [f.name, f]))
  assert.deepEqual(byName.get('slug')!.options, { source: 'title' })
  assert.deepEqual(byName.get('format')!.options, { list: ['Talk', 'Workshop'] })
  assert.deepEqual(byName.get('speaker')!.to, [{ type: 'author' }])
  assert.equal(byName.get('seo')!.type, 'seoBlock')
  assert.deepEqual(byName.get('startsAt')!.validation, { required: true })
  assert.deepEqual(((byName.get('agenda')!.of as Json[])[0].fields as Json[]).map((f) => f.name), ['time'], 'groups nest one level')
  // Suggest fields: added to an existing type, existing names untouched.
  const more = proposalToType({ fields: [{ title: 'Reading time', name: 'readingTime', kind: 'number' }, { title: 'Title', name: 'title', kind: 'text' }] }, ctx, POST)
  assert.deepEqual(more.added, ['readingTime'])
  assert.equal((more.type.fields as Json[]).length, (POST.fields as Json[]).length + 1)
  assert.deepEqual(valid(more.type), [])
  assert.equal(more.type.icon, 'newspaper', 'the type keeps its own keys')
  // Review in the builder: proposed fields are marked, then accepted or discarded.
  const d = markProposed(openDraft(more.type), more.added)
  assert.equal(proposedCount(d), 0, 'fields of a saved draft are all saved: mark only new ones')
  const base = openDraft(POST)
  const withNew = markProposed(addField(base, null, { _k: 'ai1', name: 'readingTime', type: 'number' }), more.added)
  assert.equal(proposedCount(withNew), 1)
  assert.equal(JSON.stringify(toTypeDef(withNew)).includes('_ai'), false)
  assert.equal(proposedCount(acceptProposed(withNew)), 0)
  assert.equal(acceptProposed(withNew).def.fields.length, base.def.fields.length + 1)
  assert.equal(discardProposed(withNew).def.fields.length, base.def.fields.length)
  // Garbage in: an empty type, never a throw.
  assert.deepEqual(proposalToType({ fields: 'no' } as never, ctx).type, { name: 'newType', type: 'document', title: 'New type', fields: [] })
  // The schema the model gets is strict: every object lists all its keys as required.
  const strict = (s: Json): void => { if (s.type === 'object') { assert.equal(s.additionalProperties, false); assert.deepEqual([...(s.required as string[])].sort(), Object.keys(s.properties as Json).sort()); for (const v of Object.values(s.properties as Json)) strict(v as Json) } else if (s.type === 'array') strict(s.items as Json) }
  strict(PROPOSAL_SCHEMA)
})

test('TES-866: a group\'s palette: parts of other types are hidden, a group with a tab brings it, site settings groups only on singletons', async () => {
  const { seoType, seoJsonLdType, seoSiteType, seoSiteTypeType, seoSitePageType } = await import('../plugins/seo/server/schema.js' as string)
  const plugin = [seoType, seoJsonLdType, seoSiteType, seoSiteTypeType, seoSitePageType] as unknown as Json[]
  const c = contextOf([AUTHOR, ...plugin, { name: 'address', type: 'object', fields: [{ name: 'city', type: 'string' }] }])
  const groups = (singleton?: boolean) => paletteFor(c, { singleton }).filter((i) => i.category === 'group').map((i) => i.id)
  assert.deepEqual(groups(), ['group:seo', 'group:address'])
  assert.deepEqual(groups(true), ['group:seo', 'group:seoSite', 'group:address'])
  assert.equal(kindOf({ name: 'x', type: 'seoJsonLd' }, c), 'group:seoJsonLd', 'a hidden group is still recognised in a type')
  const seo = paletteFor(c).find((i) => i.id === 'group:seo')!
  assert.equal(searchPalette(paletteFor(c), 'meta description')[0]?.id, 'group:seo')

  // Without tabs: Content (the fields it had) and SEO.
  const plain = openDraft({ name: 'topic2', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }] })
  const a = toTypeDef(addOnTab(plain, newField(seo, plain.def.fields, c), seo.tab!)) as { groups: Json[]; fields: Json[] }
  assert.deepEqual(a.groups, [{ name: 'content', title: 'Content' }, { name: 'seo', title: 'SEO' }])
  assert.deepEqual(a.fields.map((f) => [f.name, f.type, f.group]), [['title', 'string', 'content'], ['body', 'text', 'content'], ['seo', 'seo', 'seo']])
  assert.equal(plain.def.groups, undefined, 'the draft passed in is not changed')

  // With an SEO tab: it is used, and the other fields stay where they are.
  const tabs = openDraft({ name: 'topic3', type: 'document', groups: [{ name: 'main', title: 'Main' }, { name: 'search', title: 'SEO' }], fields: [{ name: 'title', type: 'string' }] })
  const b = toTypeDef(addOnTab(tabs, newField(seo, tabs.def.fields, c), seo.tab!)) as { groups: Json[]; fields: Json[] }
  assert.equal(b.groups.length, 2)
  assert.deepEqual(b.fields.map((f) => f.group), [undefined, 'search'])

  const issues = (palette: unknown, type = 'object') => checkSchema({ types: [{ name: 'g', type, palette, fields: [{ name: 'a', type: 'string' }] }] } as never).map((i) => i.path)
  assert.deepEqual(issues(false), []); assert.deepEqual(issues({ tab: 'SEO', singleton: true }), [])
  assert.deepEqual(issues(true), ['types[0].palette']); assert.deepEqual(issues({ tab: '' }), ['types[0].palette.tab']); assert.deepEqual(issues({ icon: 'x' }), ['types[0].palette.icon'])
  assert.deepEqual(issues(false, 'document'), ['types[0].palette'])
})

// TES-480 follow-ups, the builder's model (src/schema/type-editor.ts): moves between lists with their keyboard
// equivalents, rename paths for nested fields, the type's options in plain words (each patch gives a type the server's
// meta-validation accepts), option forms from a field type's optionsSchema, the three-way merge of a type that changed
// under a draft, and the wizard's types built with builder-edited fields.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkSchema } from '../src/schema/meta.ts'
import { listFieldTypes, describeFieldTypeDef } from '../src/schema/fields/index.ts'
import { buildType, draftProblems, fieldDraft, fieldProblems, newDraft, withFields } from '../src/schema/builder.ts'
import { fieldFromSpec } from '../sdk/forms.js'
import {
  FORM_KINDS, PALETTE, allFields, applyRename, canMoveTo, contextOf, formReferenceOf, formReferencePatch, datesOf, datesPatch, draftIssues, featuredOf, featuredPatch, fieldChoices, findField, inTarget, includePatch, includesOf,
  kindInfo, kindOf, markSaved, mergeTypes, moveFieldTo, moveInto, moveOut, newField, openDraft, openDraftOver, offeredKinds, searchPalette, inverseFor, takesInverse, optionControls, optionPatch, optionValue, orderingPatch, orderingsOf, outTarget, pagesPatch,
  linkedViewsOf, linkedViewsPatch, mentionsOf, mentionsPatch, syncedBlocksOf, syncedBlocksPatch, paletteFor, placeOf, previewOf, previewPatch, renamePath, schedulePatch, toTypeDef, treePatch, typeTraits, updateType, type Draft, type Json,
} from '../src/schema/type-editor.ts'

const SEO: Json = { name: 'seoBlock', type: 'object', title: 'SEO block', fields: [{ name: 'metaTitle', type: 'string' }, { name: 'metaImage', type: 'image' }] }
const POST: Json = {
  name: 'post', type: 'document', title: 'Post', groups: [{ name: 'seo', title: 'SEO' }],
  preview: { select: { title: 'title', subtitle: 'hero.heading' } }, orderings: [{ name: 'byHeading', title: 'Heading', by: [{ field: 'hero.heading', direction: 'asc' }, { field: 'title', direction: 'desc' }] }],
  featuredImage: 'cover', options: { dates: { published: 'publishedAt' }, og: { template: 'x' } },
  fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'slug', type: 'slug', options: { source: 'title' } },
    { name: 'cover', type: 'image' },
    { name: 'publishedAt', type: 'datetime' },
    { name: 'hero', type: 'object', fields: [{ name: 'heading', type: 'string' }, { name: 'handle', type: 'slug', options: { source: 'heading' } }, { name: 'note', type: 'string', hidden: { any: [{ field: 'heading', op: 'empty' }] }, readOnly: { field: 'heading', op: '==', value: 'x' }, validation: { required: { not: { field: 'heading', op: 'empty' } } } }] },
    { name: 'steps', type: 'array', of: [{ type: 'object', name: 'step', fields: [{ name: 'text', type: 'text' }] }] },
    { name: 'faq', type: 'array', of: [{ type: 'object', name: 'q', fields: [{ name: 'question', type: 'string' }] }, { type: 'object', name: 'a', fields: [{ name: 'answer', type: 'text' }] }] },
  ],
}
const SCHEMA = [SEO, POST]
const ctx = contextOf(SCHEMA, 'post')
const key = (d: Draft, path: string) => allFields(d).find((f) => f.path.join('.') === path)!.node._k
const names = (d: Draft) => d.def.fields.map((f) => f.name)
const inner = (d: Draft, path: string) => (findField(d, key(d, path))!.node.fields ?? []).map((f) => f.name)
const accepts = (type: Json, others: Json[] = [SEO]) => checkSchema({ types: [...others, type] }).map((i) => `${i.path}: ${i.message}`)

test('move to a place in another list: nest, un-nest, between groups; a moved field is new there', () => {
  let d = openDraft(POST)
  const hero = key(d, 'hero'), step = findField(d, key(d, 'steps'))!.node.of![0]._k
  // Top level → second place inside the group.
  d = moveFieldTo(d, key(d, 'cover'), hero, 1)
  assert.deepEqual(inner(d, 'hero'), ['heading', 'cover', 'handle', 'note'])
  assert.equal(findField(d, key(d, 'hero.cover'))!.node._saved, undefined, 'its values stay where they were: the field is new here')
  assert.deepEqual(placeOf(d, key(d, 'hero.cover')), { owner: hero, index: 1 })
  // Group → list item, at the start; then back to the top level at a place.
  d = moveFieldTo(d, key(d, 'hero.heading'), step, 0)
  assert.deepEqual(findField(d, key(d, 'steps'))!.node.of![0].fields!.map((f) => f.name), ['heading', 'text'])
  d = moveFieldTo(d, key(d, 'hero.cover'), null, 0)
  assert.deepEqual(names(d).slice(0, 2), ['cover', 'title'])
  // A name that is taken in the target list gets a free one; the tab is left behind.
  const o = openDraft({ ...POST, fields: [...(POST.fields as Json[]), { name: 'heading', type: 'string', group: 'seo' }] })
  const moved = moveFieldTo(o, key(o, 'heading'), key(o, 'hero'))
  assert.deepEqual(inner(moved, 'hero'), ['heading', 'handle', 'note', 'heading2'])
  assert.equal(findField(moved, key(moved, 'hero.heading2'))!.node.group, undefined)
})

test('move inside the same list is a reorder and keeps the field saved', () => {
  const d = openDraft(POST)
  const next = moveFieldTo(d, key(d, 'cover'), null, 0)
  assert.deepEqual(names(next).slice(0, 3), ['cover', 'title', 'slug'])
  assert.equal(findField(next, key(next, 'cover'))!.node._saved, 'cover')
  assert.deepEqual(names(moveFieldTo(d, key(d, 'title'), null, 99)).at(-1), 'title')
})

test('a field moved into a group and back is saved again; one that stays elsewhere is new there', () => {
  const d = openDraft(POST)
  const there = moveFieldTo(d, key(d, 'cover'), key(d, 'hero'))
  assert.equal(findField(markSaved(there, POST), key(there, 'hero.cover'))!.node._saved, undefined)
  const back = markSaved(moveFieldTo(there, key(there, 'hero.cover'), null, 2), POST)
  assert.equal(findField(back, key(back, 'cover'))!.node._saved, 'cover')
  assert.deepEqual(toTypeDef(back), POST)
  // Inside list items too, and a new draft has nothing saved.
  const s = moveFieldTo(d, key(d, 'steps.step.text'), null)
  assert.equal(findField(markSaved(moveFieldTo(s, key(s, 'text'), findField(s, key(s, 'steps'))!.node.of![0]._k), POST), key(s, 'text'))!.node._saved, 'text')
  const fresh = openDraft(POST, { isNew: true })
  assert.equal(markSaved(fresh, POST), fresh)
})

test('a group cannot move into itself or anything inside it', () => {
  const d = openDraft({ ...POST, fields: [{ name: 'outer', type: 'object', fields: [{ name: 'innerGroup', type: 'object', fields: [{ name: 'leaf', type: 'string' }] }] }] })
  const outer = key(d, 'outer'), innerGroup = key(d, 'outer.innerGroup')
  assert.equal(canMoveTo(d, outer, outer), false)
  assert.equal(canMoveTo(d, outer, innerGroup), false)
  assert.equal(canMoveTo(d, innerGroup, null), true)
  assert.equal(canMoveTo(d, outer, 'nope'), false)
  assert.equal(moveFieldTo(d, outer, innerGroup), d, 'refused: the draft is the same object')
})

test('keyboard equivalents: move out to right after the group, move into the nearest group', () => {
  let d = openDraft(POST)
  assert.equal(outTarget(d, key(d, 'title')), null, 'nothing to move out of at the top level')
  assert.equal(inTarget(d, key(d, 'publishedAt'))!.title, 'Hero', 'the nearest group or list below when none is above')
  d = moveInto(d, key(d, 'faq')) // the nearest above with one list of fields: steps (faq itself has two item types)
  assert.deepEqual(findField(d, key(d, 'steps'))!.node.of![0].fields!.map((f) => f.name), ['text', 'faq'])
  d = moveOut(d, key(d, 'steps.step.faq'))
  assert.deepEqual(names(d).slice(-2), ['steps', 'faq'], 'out lands right after the list it was in')
  d = moveOut(d, key(d, 'hero.handle'))
  assert.deepEqual(names(d).slice(4, 6), ['hero', 'handle'])
  assert.equal(moveOut(d, key(d, 'title')), d)
  // A field between two groups goes into the one above it.
  const two = openDraft({ ...POST, fields: [{ name: 'a', type: 'object', fields: [{ name: 'x', type: 'string' }] }, { name: 'mid', type: 'string' }, { name: 'b', type: 'object', fields: [{ name: 'y', type: 'string' }] }] })
  assert.deepEqual(inner(moveInto(two, key(two, 'mid')), 'a'), ['x', 'mid'])
})

test('rename paths: top level, inside a group, inside a list item; none for fields that are not saved', () => {
  let d = openDraft(POST)
  assert.equal(renamePath(d, key(d, 'title')), 'title')
  assert.equal(renamePath(d, key(d, 'hero.heading')), 'hero.heading')
  assert.equal(renamePath(d, key(d, 'steps.step.text')), 'steps[step].text')
  assert.equal(renamePath(d, key(d, 'faq.a.answer')), 'faq[a].answer')
  d = moveFieldTo(d, key(d, 'cover'), key(d, 'hero'))
  assert.equal(renamePath(d, key(d, 'hero.cover')), null, 'moved: not saved at this place')
  assert.equal(renamePath(openDraft(POST, { isNew: true }), key(d, 'title')), null)
})

test('the draft follows a rename: the name, sibling slugs and conditions, and what the type points at', () => {
  let d = openDraft(POST)
  d = applyRename(d, 'hero.heading', 'headline')
  assert.deepEqual(inner(d, 'hero'), ['headline', 'handle', 'note'])
  const hero = findField(d, key(d, 'hero'))!.node.fields!
  assert.equal(hero[0]._saved, 'headline')
  assert.equal((hero[1].options as Json).source, 'headline')
  assert.equal(((hero[2].hidden as Json).any as Json[])[0].field, 'headline')
  assert.equal((hero[2].readOnly as Json).field, 'headline')
  assert.equal((((hero[2].validation as Json).required as Json).not as Json).field, 'headline')
  assert.equal(previewOf(d.def).subtitle, 'hero.headline')
  assert.equal(orderingsOf(d.def)[0].field, 'hero.headline')
  d = applyRename(d, 'steps[step].text', 'body')
  assert.equal(renamePath(d, key(d, 'steps.step.body')), 'steps[step].body')
  d = applyRename(applyRename(applyRename(d, 'cover', 'mainImage'), 'publishedAt', 'firstPublished'), 'title', 'name')
  assert.equal(d.def.featuredImage, 'mainImage')
  assert.equal(datesOf(d.def).published, 'firstPublished')
  assert.equal(previewOf(d.def).title, 'name')
  assert.equal((findField(d, key(d, 'slug'))!.node.options as Json).source, 'name')
  assert.equal(((d.def.orderings as Json[])[0].by as Json[])[1].field, 'name')
  assert.equal(applyRename(d, 'nope.x', 'y').def.fields.length, d.def.fields.length)
  assert.deepEqual(accepts(toTypeDef(d)), [])
})

test('type options: each patch in plain words gives a type the server accepts', () => {
  let d = openDraft({ name: 'event', type: 'document', title: 'Event', fields: [{ name: 'title', type: 'string' }, { name: 'summary', type: 'text' }, { name: 'photo', type: 'image' }, { name: 'startsAt', type: 'datetime' }, { name: 'day', type: 'date' }, { name: 'changedAt', type: 'datetime' }] }, { isNew: true })
  const set = (patch: Json) => { d = updateType(d, patch); assert.deepEqual(accepts(toTypeDef(d)), [], JSON.stringify(patch)); assert.deepEqual(draftIssues(d, ctx).map((i) => i.message), [], JSON.stringify(patch)) }
  assert.deepEqual(fieldChoices(d, ['date', 'datetime']).map((f) => f.name), ['startsAt', 'day', 'changedAt'])
  // Preview: nothing without a title; clearing the title clears the preview.
  assert.deepEqual(previewPatch(d.def, 'subtitle', 'summary'), { preview: undefined })
  set(previewPatch(d.def, 'title', 'title')); set(previewPatch(d.def, 'subtitle', 'summary')); set(previewPatch(d.def, 'media', 'photo'))
  assert.deepEqual(d.def.preview, { select: { title: 'title', subtitle: 'summary', media: 'photo' } })
  set(previewPatch(d.def, 'media', undefined))
  assert.deepEqual(previewOf(d.def), { title: 'title', subtitle: 'summary', media: undefined })
  // Orderings.
  set(orderingPatch(d.def, null, { field: 'startsAt', direction: 'desc', title: 'Soonest last' }))
  set(orderingPatch(d.def, null, { field: 'title' }))
  assert.deepEqual(orderingsOf(d.def).map((o) => [o.name, o.title, o.field, o.direction]), [['soonestLast', 'Soonest last', 'startsAt', 'desc'], ['title', 'Title', 'title', 'asc']])
  set(orderingPatch(d.def, 'title', { direction: 'desc', title: 'Z to A' }))
  set(orderingPatch(d.def, 'soonestLast', null))
  assert.deepEqual(d.def.orderings, [{ name: 'title', title: 'Z to A', by: [{ field: 'title', direction: 'desc' }] }])
  set(orderingPatch(d.def, 'title', null))
  assert.equal('orderings' in toTypeDef(d), false)
  // Publishing dates and scheduling; a plugin's options stay.
  d = updateType(d, { options: { og: { template: 'event' } } })
  set(datesPatch(d.def, 'published', 'day')); set(datesPatch(d.def, 'updated', 'changedAt')); set(schedulePatch(d.def, false))
  assert.deepEqual(d.def.options, { og: { template: 'event' }, dates: { published: 'day', updated: 'changedAt' }, schedule: false })
  assert.deepEqual(datesOf(d.def), { published: 'day', updated: 'changedAt', schedule: false })
  set(datesPatch(d.def, 'published', undefined)); set(datesPatch(d.def, 'updated', undefined)); set(schedulePatch(d.def, true))
  assert.deepEqual(d.def.options, { og: { template: 'event' } })
  // Featured image: built in, an own field, required.
  set(featuredPatch(d.def, { choice: 'builtin' })); assert.equal(d.def.featuredImage, true)
  set(featuredPatch(d.def, { choice: 'photo' })); assert.equal(d.def.featuredImage, 'photo')
  set(featuredPatch(d.def, { required: true })); assert.deepEqual(d.def.featuredImage, { field: 'photo', required: true })
  set(featuredPatch(d.def, { choice: 'builtin' })); assert.deepEqual(d.def.featuredImage, { required: true })
  assert.deepEqual(featuredOf(d.def), { choice: 'builtin', required: true })
  set(featuredPatch(d.def, { required: false })); assert.equal(d.def.featuredImage, true)
  set(featuredPatch(d.def, { choice: 'none' })); assert.equal('featuredImage' in toTypeDef(d), false)
  // Visibility, pages, tree, translation.
  set({ visibility: 'private' }); set({ perDocumentVisibility: true }); set({ visibility: undefined, perDocumentVisibility: undefined })
  set(pagesPatch(d.def, { on: true })); set(pagesPatch(d.def, { icon: true, cover: true }))
  assert.deepEqual(d.def.editor, { mode: 'document', icon: true, cover: true })
  assert.equal(typeTraits(d.def).pages, true)
  set(pagesPatch(d.def, { cover: false })); set(pagesPatch(d.def, { on: false }))
  assert.equal('editor' in toTypeDef(d), false)
  assert.deepEqual(pagesPatch({ editor: { mode: 'document', title: 'name', icon: true } }, { on: false }), { editor: { title: 'name', mode: 'form' } }, 'what was configured is kept for the next time')
  // TES-522 (0.77): linked views in the body: the databaseView member of editor.body, else the first rich text field.
  const intro: Json = { name: 'intro', type: 'array', of: [{ type: 'block' }] }
  const pageType: Json = { name: 'p', type: 'document', editor: { mode: 'document', body: 'notes' }, fields: [intro, { name: 'notes', type: 'array', of: [{ type: 'block' }, { type: 'image' }] }] }
  assert.deepEqual(linkedViewsOf(pageType), { body: 'notes', on: false })
  const on = linkedViewsPatch(pageType, true)
  assert.deepEqual((on.fields as Json[])[1].of, [{ type: 'block' }, { type: 'image' }, { type: 'databaseView' }])
  assert.deepEqual((on.fields as Json[])[0], intro, 'other fields untouched')
  const withOn = { ...pageType, fields: on.fields }
  assert.deepEqual(linkedViewsOf(withOn), { body: 'notes', on: true })
  assert.deepEqual(linkedViewsPatch(withOn, true), {}, 'already on')
  assert.deepEqual((linkedViewsPatch(withOn, false).fields as Json[])[1].of, [{ type: 'block' }, { type: 'image' }])
  assert.deepEqual(linkedViewsOf({ name: 'q', type: 'document', fields: [{ name: 'title', type: 'string' }] }), { body: null, on: false })
  assert.deepEqual(linkedViewsOf({ name: 'q', type: 'document', fields: [intro] }).body, 'intro', 'the first rich text field without editor.body')
  assert.deepEqual(checkSchema({ types: [{ ...withOn, fields: on.fields }] } as never).filter((i: any) => /databaseView/.test(JSON.stringify(i))), [], 'the result is a valid schema')
  set(treePatch(d.def, { on: true })); set(treePatch(d.def, { maxDepth: 3 })); set(treePatch(d.def, { orderable: false }))
  assert.deepEqual(d.def.tree, { maxDepth: 3, orderable: false })
  set(treePatch(d.def, { maxDepth: undefined, orderable: true })); assert.deepEqual(d.def.tree, {})
  set(treePatch(d.def, { on: false }))
  set({ i18n: 'document' }); set({ translationSync: true }); set({ i18n: undefined, translationSync: undefined })
  // Include: a reusable group's fields, in a tab.
  d = updateType(d, { groups: [{ name: 'seo', title: 'SEO' }] })
  set(includePatch(d.def, 'seoBlock', {})); assert.deepEqual(d.def.include, ['seoBlock'])
  set(includePatch(d.def, 'seoBlock', { group: 'seo' })); assert.deepEqual(includesOf(d.def), [{ type: 'seoBlock', group: 'seo' }])
  set(includePatch(d.def, 'seoBlock', { group: undefined })); assert.deepEqual(d.def.include, ['seoBlock'])
  set(includePatch(d.def, 'seoBlock', null)); assert.equal('include' in toTypeDef(d), false)
})

test('type options: problems are said in plain words before the server sees them', () => {
  const base: Json = { name: 'event', type: 'document', title: 'Event', fields: [{ name: 'title', type: 'string' }, { name: 'photo', type: 'image' }, { name: 'when', type: 'datetime' }, { name: 'metaTitle', type: 'string' }] }
  const issues = (patch: Json) => draftIssues(openDraft({ ...base, ...patch }), ctx).filter((i) => !i.key).map((i) => i.message).join('\n')
  assert.equal(issues({}), '')
  assert.match(issues({ preview: { select: { title: 'gone' } } }), /the title comes from "gone", which is not a field/)
  assert.equal(issues({ preview: { select: { title: 'separe::locale(title, $lang)', subtitle: '_updatedAt' } } }), '', 'expressions and system fields are the server\'s to check')
  assert.match(issues({ orderings: [{ name: 'x', title: 'X', by: [{ field: 'gone', direction: 'asc' }] }] }), /sorts by "gone"/)
  assert.match(issues({ orderings: [{ name: 'x', title: '', by: [] }] }), /needs a title[\s\S]*needs a field to sort by/)
  assert.match(issues({ options: { dates: { published: 'title' } } }), /needs a date or a date and time field; "title" is not one/)
  assert.match(issues({ options: { dates: { published: 'gone' } } }), /kept in "gone"/)
  assert.match(issues({ options: { dates: { published: 'when', updated: 'when' } } }), /two different fields/)
  assert.match(issues({ featuredImage: 'title' }), /must be an image field/)
  assert.match(issues({ featuredImage: 'gone' }), /"gone", which is not a field/)
  assert.match(issues({ featuredImage: true, fields: [...(base.fields as Json[]), { name: 'featuredImage', type: 'image' }] }), /Pick that field as the featured image instead/)
  assert.match(issues({ tree: {}, fields: [...(base.fields as Json[]), { name: 'parent', type: 'string' }] }), /built-in field named "parent"/)
  assert.match(issues({ editor: { mode: 'document', icon: true }, fields: [...(base.fields as Json[]), { name: 'icon', type: 'string' }] }), /built-in field named "icon"/)
  assert.match(issues({ translationSync: true }), /one document per language/)
  assert.match(issues({ include: ['seoBlock'] }), /brings a field named "metaTitle", which this type already has/)
  assert.match(issues({ include: ['nope'] }), /"nope" is not a reusable group/)
  assert.match(issues({ include: [{ type: 'seoBlock', group: 'gone' }] }), /tab "gone", which does not exist/)
  // A type with only included fields is not "empty".
  assert.equal(draftIssues(openDraft({ name: 'bare', type: 'document', title: 'Bare', include: ['seoBlock'], fields: [] }), ctx).length, 0)
})

test('options forms: controls from a field type\'s optionsSchema, values read and written where the field keeps them', () => {
  const schema = { type: 'object', properties: {
    alpha: { type: 'boolean', title: 'Alpha channel', description: 'Allow #rrggbbaa' },
    step: { type: 'number' }, rows: { type: 'integer', minimum: 1, maximum: 40 },
    tone: { type: 'string', enum: ['info', 'warning'], enumTitles: ['Info', 'Warning'], default: 'info' },
    providers: { type: 'array', items: { type: 'string' }, description: 'Empty = any' },
    external: { type: 'array', items: { type: 'string', enum: ['youtube', 'vimeo'] } },
    sizes: { type: 'array', items: { type: 'integer' } },
    palette: { type: 'array', items: { type: 'string' }, 'x-editor': 'colors' },
    bounds: { type: 'object' }, rowsOf: { type: 'array', items: { type: 'object' } }, placeholder: { type: 'string' },
  } }
  const controls = optionControls(schema, ['placeholder'])
  assert.deepEqual(controls.map((c) => [c.key, c.kind]), [['alpha', 'boolean'], ['step', 'number'], ['rows', 'number'], ['tone', 'choice'], ['providers', 'lines'], ['external', 'choices'], ['sizes', 'lines']])
  assert.deepEqual(controls[0], { key: 'alpha', title: 'Alpha channel', hint: 'Allow #rrggbbaa', kind: 'boolean' })
  assert.deepEqual(controls[2], { key: 'rows', title: 'Rows', kind: 'number', integer: true, min: 1, max: 40 })
  assert.deepEqual((controls[3] as { choices: unknown[] }).choices, [{ value: 'info', title: 'Info' }, { value: 'warning', title: 'Warning' }])
  assert.deepEqual((controls[5] as { choices: unknown[] }).choices, [{ value: 'youtube', title: 'Youtube' }, { value: 'vimeo', title: 'Vimeo' }])
  assert.deepEqual(optionControls(null), [])
  assert.deepEqual(optionControls({ properties: 5 }), [])
  // Values: `options.<key>` by default, the field-level key when the field already uses it.
  assert.deepEqual(optionPatch({ type: 'color' }, 'alpha', true), { options: { alpha: true } })
  assert.deepEqual(optionPatch({ type: 'color', options: { alpha: true, palette: ['#fff'] } }, 'alpha', false), { options: { alpha: false, palette: ['#fff'] } })
  assert.deepEqual(optionPatch({ type: 'color', options: { alpha: true } }, 'alpha', undefined), { options: undefined })
  assert.deepEqual(optionPatch({ type: 'range', min: 0 }, 'min', 5), { min: 5 })
  assert.deepEqual(optionPatch({ type: 'range', min: 0 }, 'min', ''), { min: undefined })
  assert.deepEqual(optionPatch({ type: 'embed' }, 'providers', []), { options: undefined })
  assert.equal(optionValue({ type: 'range', min: 3, options: { min: 9 } }, 'min'), 3)
  assert.equal(optionValue({ type: 'color', options: { alpha: true } }, 'alpha'), true)
  assert.equal(optionValue({ type: 'color' }, 'alpha'), undefined)
  // Every field type the server registers can be read without throwing, and each control has a title.
  for (const t of listFieldTypes().map(describeFieldTypeDef)) for (const c of optionControls(t.optionsSchema)) assert.ok(c.title && c.key, `${t.name}.${c.key}`)
})

test('merge: my changes on top of a type someone else changed; both sides\' fields and settings survive', () => {
  const base: Json = { name: 'post', type: 'document', title: 'Post', description: 'Old', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }, { name: 'tags', type: 'array', of: [{ type: 'string' }] }, { name: 'legacy', type: 'string' }] }
  const mine: Json = { ...base, description: 'Mine', icon: 'pen', fields: [{ name: 'body', type: 'text', options: { rows: 8 } }, { name: 'title', type: 'string' }, { name: 'subtitle', type: 'string' }, { name: 'tags', type: 'array', of: [{ type: 'string' }] }] }
  const theirs: Json = { ...base, title: 'Article', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'body', type: 'text' }, { name: 'tags', type: 'array', of: [{ type: 'string' }] }, { name: 'legacy', type: 'string' }, { name: 'author', type: 'string' }] }
  const r = mergeTypes(base, mine, theirs)
  assert.deepEqual(r.conflicts, [])
  assert.equal(r.type.title, 'Article', 'their setting')
  assert.equal(r.type.description, 'Mine', 'my setting')
  assert.equal(r.type.icon, 'pen')
  // My order (I reordered, they did not), my new field after the one it followed, their new field, my removal.
  assert.deepEqual((r.type.fields as Json[]).map((f) => f.name), ['body', 'title', 'subtitle', 'tags', 'author'])
  assert.deepEqual((r.type.fields as Json[])[0].options, { rows: 8 }, 'my change to a field they left alone')
  assert.deepEqual((r.type.fields as Json[])[1].validation, { required: true }, 'their change to a field I left alone')
  assert.ok(r.taken.some((x) => /author/.test(x)) && r.taken.some((x) => /title/.test(x)))
  assert.deepEqual(accepts(r.type), [])
  // Nothing of mine: the result is theirs.
  assert.deepEqual(mergeTypes(base, base, theirs).type, theirs)
  // Nothing of theirs: the result is mine.
  assert.deepEqual(mergeTypes(base, mine, base).type, mine)
})

test('merge: the same thing changed on both sides is a conflict; mine wins and the place is named', () => {
  const base: Json = { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }, { name: 'old', type: 'string' }, { name: 'gone', type: 'string' }] }
  const mine: Json = { ...base, title: 'My post', fields: [{ name: 'title', type: 'string', title: 'Headline' }, { name: 'body', type: 'text' }, { name: 'gone', type: 'string', title: 'Kept by me' }, { name: 'extra', type: 'string' }] }
  const theirs: Json = { ...base, title: 'Their post', fields: [{ name: 'title', type: 'string', title: 'Name' }, { name: 'body', type: 'text' }, { name: 'old', type: 'string', title: 'Changed by them' }, { name: 'extra', type: 'number' }] }
  const r = mergeTypes(base, mine, theirs)
  assert.deepEqual(r.conflicts, ["the type's title", 'the field title', 'the field old (you removed it, it was changed)', 'the field extra (added on both sides)', 'the field gone (it was removed, you changed it)'])
  assert.equal(r.type.title, 'My post')
  assert.deepEqual((r.type.fields as Json[]).map((f) => [f.name, f.title ?? f.type]), [['title', 'Headline'], ['body', 'text'], ['extra', 'string'], ['gone', 'Kept by me']])
  // The same change on both sides is not a conflict.
  assert.deepEqual(mergeTypes(base, { ...base, title: 'Same' }, { ...base, title: 'Same' }).conflicts, [])
})

test('a merged type opens as a draft over the saved type: only what is saved there is "saved"', () => {
  const saved: Json = { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'hero', type: 'object', fields: [{ name: 'heading', type: 'string' }] }, { name: 'steps', type: 'array', of: [{ type: 'object', name: 'step', fields: [{ name: 'text', type: 'text' }] }] }] }
  const merged: Json = { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'fresh', type: 'string' }, { name: 'hero', type: 'object', fields: [{ name: 'heading', type: 'string' }, { name: 'sub', type: 'string' }] }, { name: 'steps', type: 'array', of: [{ type: 'object', name: 'step', fields: [{ name: 'text', type: 'text' }, { name: 'more', type: 'string' }] }] }] }
  const d = openDraftOver(merged, saved)
  assert.equal(d.isNew, false)
  assert.deepEqual(allFields(d).map((f) => [f.path.join('.'), !!f.node._saved]), [['title', true], ['fresh', false], ['hero', true], ['hero.heading', true], ['hero.sub', false], ['steps', true], ['steps.step.text', true], ['steps.step.more', false]])
  assert.deepEqual(toTypeDef(d), merged)
  assert.equal(openDraftOver(merged, undefined).isNew, true)
})

test('website forms: the palette offers what a visitor can fill in, a phone number is recognised', () => {
  const items = paletteFor(ctx, { form: true })
  assert.deepEqual(items.map((i) => i.id), FORM_KINDS)
  assert.ok(!paletteFor(ctx).some((i) => i.id === 'phone'), 'not offered for content types')
  const phone = newField(PALETTE.find((i) => i.id === 'phone')!, [], ctx)
  assert.equal(kindOf(phone, ctx), 'phone')
  assert.deepEqual(accepts({ name: 'contact', type: 'document', visibility: 'private', form: { enabled: true }, fields: [toTypeDef({ isNew: true, def: { name: 'x', type: 'document', fields: [phone] } }).fields as never].flat() }), [])
})

test('TES-686: a website form\'s linked document: offered in the palette, the form builder\'s shape, public types only', () => {
  const LISTING: Json = { name: 'listing', type: 'document', title: 'Listing', fields: [{ name: 'title', type: 'string' }] }
  const MEMO: Json = { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] }
  const SHARED: Json = { name: 'shared', type: 'document', visibility: 'private', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }] }
  const LEADS = buildType(newDraft('form', { name: 'leads', title: 'Leads' }))
  const types = [LISTING, MEMO, SHARED, LEADS as unknown as Json]
  const c = contextOf(types, 'viewing')
  assert.deepEqual(c.formTargets?.map((t) => t.name), ['listing', 'shared'], 'public types and private ones with public documents; never a form')
  const item = paletteFor(c, { form: true }).find((i) => i.id === 'reference')!
  assert.equal(item.title, 'Linked document')
  const ref = newField(item, [], c)
  assert.deepEqual({ type: ref.type, to: ref.to, weak: ref.weak }, { type: 'reference', to: [{ type: 'listing' }], weak: true })

  // The form builder's settings and back, in the shape sdk/forms.js fieldFromSpec gives.
  assert.deepEqual(formReferenceOf(ref), { to: ['listing'], multiple: false })
  const several = { ...ref, ...formReferencePatch(ref, { to: ['listing', 'shared'], multiple: true }) } as Json
  for (const [k, v] of Object.entries(several)) if (v === undefined) delete several[k]
  const spec = { name: ref.name, type: 'reference', title: ref.title, to: ['listing', 'shared'], multiple: true }
  assert.deepEqual(several.of, (fieldFromSpec(spec as never) as unknown as Json).of)
  assert.deepEqual(several.validation, { max: 10 })
  assert.deepEqual(formReferenceOf(several), { to: ['listing', 'shared'], multiple: true, max: 10 })
  const single = { ...several, ...formReferencePatch({ ...several, validation: { required: true, max: 5 } }, { to: ['listing'], multiple: false }) } as Json
  assert.deepEqual({ type: single.type, to: single.to, weak: single.weak, validation: single.validation }, { type: 'reference', to: [{ type: 'listing' }], weak: true, validation: { required: true } })

  // The wizard's form with the field: the server accepts it; a private target is refused, in words, before it.
  const f = newDraft('form', { name: 'viewing', title: 'Viewing request' })
  const built = buildType(f)
  const clean = (x: Json) => JSON.parse(JSON.stringify(x, (k, v) => (k.startsWith('_') ? undefined : v))) as Json
  assert.deepEqual(accepts(withFields(f, built, [...built.fields, clean(several)]) as unknown as Json, types), [])
  const bad = withFields(f, built, [...built.fields, clean({ ...ref, to: [{ type: 'memo' }] })]) as unknown as Json
  assert.match(accepts(bad, types).join('\n'), /private type/)
  // The draft logic: a reference draft in a form becomes the defineForm shorthand, and private targets are named.
  f.fields.push(fieldDraft('reference', 'Listing', { to: ['listing'] }), fieldDraft('reference', 'Compare', { to: ['listing', 'shared'], multiple: true, max: 3 }))
  const form = buildType(f) as unknown as Json
  assert.deepEqual((form.fields as Json[]).slice(-2).map((x) => [x.type, x.validation ?? null]), [['reference', null], ['array', { max: 3 }]])
  assert.deepEqual(accepts(form, types), [])
  const draftCtx = { documentTypes: ['listing', 'memo', 'shared'] }
  assert.deepEqual(draftProblems({ ...f, fields: [fieldDraft('reference', 'Self', { to: ['viewing'] })] }, draftCtx).map((x) => x.message), ['A form cannot point to its own submissions'])
  assert.deepEqual(draftProblems({ ...f, fields: [fieldDraft('reference', 'Listing', { to: ['listing'] })] }, draftCtx), [])
})

test('TES-687: a form\'s reference field is named as the form palette names it, one document or several; content types say "Relation"', () => {
  const types: Json[] = [{ name: 'listing', type: 'document', title: 'Listing', fields: [{ name: 'title', type: 'string' }] }]
  const content = contextOf(types, 'viewing')
  const form = { ...content, form: true }
  const linked = paletteFor(form, { form: true }).find((i) => i.id === 'reference')!
  const one = newField(linked, [], form)
  const several = { ...one, ...formReferencePatch(one, { to: ['listing'], multiple: true }) } as Json
  for (const f of [one, several]) {
    const info = kindInfo(f, form)
    assert.deepEqual([info.title, info.description, info.icon], [linked.title, linked.description, linked.icon], String(f.type))
    assert.equal(info.id, kindOf(f, form), 'the row keeps its kind id')
  }
  assert.equal(kindInfo(one, content).title, PALETTE.find((i) => i.id === 'reference')!.title)
  assert.equal(kindInfo(one, content).title, 'Relation')
  assert.equal(kindInfo(several, content).title, PALETTE.find((i) => i.id === 'references')!.title)
})

test('the wizard\'s type with fields arranged in the builder: options follow the fields that are there', () => {
  const d = newDraft('standard', { name: 'article', title: 'Article' })
  const built = buildType(d)
  assert.deepEqual(withFields(d, built, built.fields), built, 'untouched fields: the same type')
  // The image field is gone: the built-in featured image; publishedAt is gone: only the update date is kept.
  const fields = built.fields.filter((f) => f.name !== 'mainImage' && f.name !== 'publishedAt')
  const t = withFields(d, built, fields)
  assert.equal(t.featuredImage, true)
  assert.deepEqual(t.options, { dates: { updated: 'updatedAt' } })
  assert.deepEqual(accepts(t), [])
  assert.deepEqual(withFields(d, built, built.fields.filter((f) => !String(f.name).endsWith('At'))).options, undefined)
  // Another image field first: it becomes the featured image.
  assert.equal(withFields(d, built, [{ name: 'hero', type: 'image' }, ...built.fields]).featuredImage, 'hero')
  // A form: the list preview is worked out from the fields that are there.
  const f = newDraft('form', { name: 'contact', title: 'Contact' })
  const form = buildType(f)
  const edited = withFields(f, form, form.fields.filter((x) => x.name !== 'name'))
  assert.deepEqual(edited.preview, { select: { title: 'email', subtitle: 'message' } })
  assert.deepEqual(accepts(edited), [])
  // What does not fit the kind is said.
  const n = newDraft('notion', { name: 'note', title: 'Note' })
  const note = buildType(n)
  assert.deepEqual(fieldProblems(n, note.fields), [])
  assert.match(fieldProblems(n, note.fields.filter((x) => x.name !== 'title'))[0].message, /needs a Text field named "title"/)
  assert.match(fieldProblems(n, [...note.fields, { name: 'cover', type: 'image' }])[0].message, /"cover" is a built-in field/)
  assert.match(fieldProblems(d, [{ name: 'featuredImage', type: 'string' }])[0].message, /built-in field/)
})

test('0.93 (TES-482): mentions of pages and people and synced blocks in the page body; each patch gives a valid schema', () => {
  const snippet: Json = { name: 'snippet', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] }
  const single: Json = { name: 'home', type: 'document', singleton: true, fields: [{ name: 'title', type: 'string' }] }
  let page: Json = { name: 'page', type: 'document', editor: { mode: 'document' }, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] }
  const ctx = contextOf([page, snippet, single], 'page')
  assert.deepEqual(ctx.mentionTargets, ['page', 'snippet'], 'singletons are never mentioned')
  assert.deepEqual(ctx.richTextTypes!.map((x) => x.name), ['page', 'snippet'])
  const valid = (t: Json) => assert.deepEqual(checkSchema({ types: [t, snippet, single] } as never).map((i) => i.message), [], JSON.stringify(t.editor))
  const apply = (patch: Json) => { page = { ...page, ...patch }; valid(page); return mentionsOf(page) }
  const editor = () => page.editor as Json
  // A page takes people by default, documents not.
  assert.deepEqual(mentionsOf(page), { body: 'body', documents: false, people: true, to: null, own: false })
  assert.deepEqual(apply(mentionsPatch(page, { documents: true }, ctx.mentionTargets)), { body: 'body', documents: true, people: true, to: null, own: false })
  assert.equal(editor().mentions, true)
  // Documents without people name the types (mentions: true means every type, people included).
  assert.deepEqual(apply(mentionsPatch(page, { people: false }, ctx.mentionTargets)), { body: 'body', documents: true, people: false, to: ['page', 'snippet'], own: false })
  assert.deepEqual(editor().mentions, { to: [{ type: 'page' }, { type: 'snippet' }], people: false })
  assert.deepEqual(apply(mentionsPatch(page, { people: true }, ctx.mentionTargets)).to, ['page', 'snippet'], 'named types are kept')
  assert.deepEqual(editor().mentions, { to: [{ type: 'page' }, { type: 'snippet' }] })
  assert.deepEqual(apply(mentionsPatch(page, { documents: false }, ctx.mentionTargets)), { body: 'body', documents: false, people: true, to: null, own: false })
  assert.equal('mentions' in editor(), false, 'the default: the key is gone')
  apply(mentionsPatch(page, { people: false }, ctx.mentionTargets))
  assert.equal(editor().mentions, false)
  // Turning the page layout off drops mentions (they need a page).
  assert.equal((pagesPatch(page, { on: false }).editor as Json | undefined)?.mentions, undefined)
  // A body with its own mention member: the option is not offered.
  assert.equal(mentionsOf({ ...page, editor: { mode: 'document' }, fields: [{ name: 'body', type: 'array', of: [{ type: 'block', of: [{ type: 'mention', people: true }] }] }] }).own, true)
  // Synced blocks: the body's syncedBlock member and the types of the originals.
  assert.deepEqual(syncedBlocksOf(page), { body: 'body', on: false, to: [] })
  page = { ...page, ...syncedBlocksPatch(page, ['snippet']) }; valid(page)
  assert.deepEqual((page.fields as Json[])[1].of, [{ type: 'block' }, { type: 'syncedBlock', to: [{ type: 'snippet' }] }])
  page = { ...page, ...syncedBlocksPatch(page, ['snippet', 'page']) }; valid(page)
  assert.deepEqual(syncedBlocksOf(page), { body: 'body', on: true, to: ['snippet', 'page'] })
  page = { ...page, ...syncedBlocksPatch(page, []) }; valid(page)
  assert.deepEqual((page.fields as Json[])[1].of, [{ type: 'block' }])
  assert.deepEqual(syncedBlocksPatch({ name: 'x', type: 'document', fields: [{ name: 'title', type: 'string' }] }, ['snippet']), {}, 'no rich text field')
})

// TES-758: the bar under the builder counts what the save review lists (the server's diff on the same type), and a new
// field's title gives a name that no other field of its list has.
test('changeCount: the builder counts the changes the save review lists', async () => {
  const { diffSchemas } = await import('../src/schema/diff.ts')
  const { changeCount, nameFromTitle, removeField, reorderField, addField, updateField } = await import('../src/schema/type-editor.ts')
  const saved: Json = { name: 'article', type: 'document', title: 'Article', fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'body', type: 'text', title: 'Body' },
    { name: 'cover', type: 'image', title: 'Cover' },
    { name: 'tags', type: 'array', of: [{ type: 'string' }], options: { layout: 'tags' } },
    { name: 'steps', type: 'array', title: 'Steps', of: [{ type: 'object', name: 'item', title: 'Item', fields: [{ name: 'title', type: 'string', title: 'Title' }] }] },
  ] }
  const review = (now: Json) => diffSchemas({ types: [saved] } as never, { types: [now] } as never).length
  const same = (d: Draft, what: string) => { const now = toTypeDef(d); const n = changeCount(saved, now); assert.equal(n, review(now), what); return n }
  const base = openDraft(saved)
  const key = (name: string) => base.def.fields.find((f) => f.name === name)!._k
  assert.equal(same(base, 'nothing changed'), 0)
  // One field with a new title and a required rule: two changes in the review, and two in the bar (it counted one field).
  assert.equal(same(updateField(base, key('body'), { title: 'Text', validation: { required: true } }), 'title and rule of one field'), 2)
  same(updateField(base, base.def.fields[4].of![0].fields![0]._k, { title: 'Step' }), 'a field inside a list item')
  same(removeField(base, key('tags')), 'a removed field')
  same(addField(base, null, newField(PALETTE.find((k) => k.id === 'tags')!, base.def.fields, contextOf([], 'article'))), 'a new field')
  same(reorderField(base, key('body'), 0), 'another order')
  same(updateType(base, { title: 'Story', description: 'Long reads' }), 'two settings of the type')
  assert.equal(same(updateType(base, featuredPatch(saved, { choice: 'cover' })), 'a featured image field'), 1)
  // TES-750: the corrections log by the server's own reading (src/schema/type-options.ts)
  const { correctionsLogOf } = await import('../src/schema/type-editor.ts')
  assert.deepEqual([correctionsLogOf({ options: { corrections: true } }), correctionsLogOf({ options: { corrections: { field: 'log' } } }), correctionsLogOf({ options: { corrections: { field: 'not a name' } } }), correctionsLogOf({ form: {}, options: { corrections: true } }), correctionsLogOf({})], ['corrections', 'log', 'corrections', null, null])

  // A new field's title gives a name that is free in its own list (never another field's).
  const list = base.def.fields
  assert.equal(nameFromTitle(list, 'new', 'Tags'), 'tags2', 'tags is taken')
  assert.equal(nameFromTitle(list, key('tags'), 'Tags'), 'tags', 'the field keeps its own name')
  assert.equal(nameFromTitle(list, 'new', 'Body text'), 'bodyText')
  assert.equal(nameFromTitle(list, 'new', '  '), undefined)
  assert.equal(nameFromTitle(base.def.fields[4].of![0].fields!, 'new', 'Title'), 'title2', 'within its parent list')
})

test('TES-911: one Relation entry; several documents and the other side are its settings; existing schemas are saved as they were', () => {
  const stored = { types: [
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
    { name: 'story', title: 'Story', type: 'document', fields: [
      { name: 'title', type: 'string' },
      { name: 'author', title: 'Author', type: 'reference', to: [{ type: 'author' }], weak: true, options: { filter: 'defined(name)' }, inverse: { title: 'Stories', name: 'stories' } },
      { name: 'more', type: 'array', of: [{ options: {}, to: [{ type: 'story' }, { type: 'author' }], type: 'reference', weak: true }], validation: { max: 3 } },
      { name: 'people', type: 'byline', to: [{ type: 'author' }] },
    ] },
  ] }
  const c = contextOf(stored.types as never, 'story')
  const offered = offeredKinds(paletteFor(c))
  assert.deepEqual(offered.filter((i) => i.category === 'relation' && /relation/i.test(i.title)).map((i) => i.id), ['reference'])
  assert.ok(searchPalette(offered, 'list of several documents').some((i) => i.id === 'reference'))
  // What the assistant and the AI proposals name stays: both kinds, by id.
  assert.ok(paletteFor(c).some((i) => i.id === 'references'))
  // Opened and saved without a change: the same bytes.
  const draft = openDraft(stored.types[1] as never)
  assert.equal(JSON.stringify(toTypeDef(draft)), JSON.stringify(stored.types[1]))
  const field = (name: string) => (stored.types[1].fields as Json[]).find((f) => f.name === name)!
  assert.deepEqual(['author', 'more', 'people', 'title'].map((n) => takesInverse(stored.types[1] as never, field(n), true)), [true, true, true, false])
  assert.equal(takesInverse(stored.types[1] as never, field('author'), false), false, 'not inside a group')
  assert.equal(takesInverse(stored.types[1] as never, { ...field('author'), localized: true }, true), false)
  assert.deepEqual([inverseFor({ name: 'story', title: 'Story' }), inverseFor({ name: 'news', title: 'News' }), inverseFor({ name: 'caseStudy' })],
    [{ name: 'stories', title: 'Stories' }, { name: 'news', title: 'News' }, { name: 'caseStudies', title: 'Case studies' }])
})

test('TES-947: a removed field takes along what only shows it, in the Studio and in the assistant; the schema stays valid', async () => {
  const { openDraft, toTypeDef, removeField } = await import('../src/schema/type-editor.ts')
  const { applyOps } = await import('../src/ai/schema-change.ts')
  const { checkSchema } = await import('../src/schema/meta.ts')
  const type = () => ({ name: 'story', type: 'document', title: 'Story', fields: [
    { name: 'title', type: 'string', title: 'Title' }, { name: 'excerpt', type: 'text', title: 'Excerpt' }, { name: 'rank', type: 'number', title: 'Rank' },
    { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }] }],
    editor: { mode: 'article', title: 'title', lead: 'excerpt', body: 'body', panels: [{ name: 'more', title: 'More', fields: ['rank'] }] },
    preview: { select: { title: 'title', subtitle: 'excerpt' } }, orderings: [{ name: 'rank', title: 'Rank', by: [{ field: 'rank', direction: 'asc' }] }] })
  const errors = (t: unknown) => checkSchema({ types: [t] })
  assert.deepEqual(errors(type()), [])
  const want = { editor: { mode: 'article', title: 'title', body: 'body' }, preview: { select: { title: 'title' } }, orderings: undefined }
  const parts = (t: any) => ({ editor: t.editor, preview: t.preview, orderings: t.orderings })
  let d = openDraft(type() as never)
  for (const n of ['excerpt', 'rank']) d = removeField(d, d.def.fields.find((f) => f.name === n)!._k)
  const studio = toTypeDef(d)
  const ai = applyOps([type()] as never, ['excerpt', 'rank'].map((path) => ({ op: 'remove_field', type: 'story', path })) as never).types[0]
  for (const t of [studio, ai]) { assert.deepEqual(parts(t), want); assert.deepEqual(errors(t), []) }
})

// TES-569: bylines. The byline field type (meta-validation, loose agent input, roles, duplicates, required), the type's
// authorship field (options.byline, a byline field, a single author reference), authorsOf for both shapes, typegen,
// the agent digest and the field-type catalogue, and the two-way relation of a byline.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './fields-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { schemaDigest } from '../src/schema/digest.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { getFieldType, describeFieldTypeDef } from '../src/schema/fields/index.ts'
import { authorsOf, authorshipField, bylineField, bylineRoles, authorIds } from '../src/schema/byline.ts'
import { expandSchema } from '../src/schema/fields/expand.ts'
import type { SchemaDefinition, TypeDef } from '../src/schema/types.ts'

const SCHEMA: SchemaDefinition = { types: [
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'story', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'credits', type: 'byline', to: [{ type: 'author' }], validation: { required: true }, options: { roles: ['interviews', { title: 'Additional reporting', value: 'reporting' }] }, inverse: { name: 'stories', title: 'Stories' } },
  ] },
  { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'author', type: 'reference', to: [{ type: 'author' }] }] },
  { name: 'memo', type: 'document', options: { byline: 'writers' }, fields: [{ name: 'title', type: 'string' }, { name: 'writers', type: 'array', of: [{ type: 'reference', to: [{ type: 'author' }] }] }] },
] }

const ref = (id: string) => ({ _type: 'reference', _ref: id })

test('the byline type is registered, described for agents and valid in a schema', () => {
  assert.deepEqual(checkSchema(SCHEMA), [])
  const d = describeFieldTypeDef(getFieldType('byline')!)
  assert.equal(d.category, 'relational')
  assert.match(d.agentHint, /"person":"<id of a document>","role":"author"\|"photos"\|"editing"\|"contributor"/)
  assert.match(String(d.groq), /references\(\$id\)/)
  assert.deepEqual(Object.keys((d.optionsSchema as { properties: object }).properties), ['roles'])
})

test('meta-validation: to, roles, localized, member use and options.byline carry codes and hints', () => {
  const issues = (fields: unknown[], options?: unknown) => checkSchema({ types: [SCHEMA.types[0], { name: 'x', type: 'document', ...(options ? { options } : {}), fields } as never] })
  const codes = (list: ReturnType<typeof issues>) => list.map((i) => `${i.path}:${i.code}`)
  assert.deepEqual(codes(issues([{ name: 'b', type: 'byline' }])), ['types[1].fields[0].to:byline_missing_to'])
  assert.ok(issues([{ name: 'b', type: 'byline' }])[0].hint?.includes('author'))
  assert.deepEqual(codes(issues([{ name: 'b', type: 'byline', to: [{ type: 'autor' }] }])), ['types[1].fields[0].to[0].type:unknown_reference_target'])
  assert.deepEqual(codes(issues([{ name: 'b', type: 'byline', to: [{ type: 'author' }], options: { roles: ['photos', 'Bad role', 3] } }])),
    ['types[1].fields[0].options.roles[0]:byline_roles_invalid', 'types[1].fields[0].options.roles[1]:byline_roles_invalid', 'types[1].fields[0].options.roles[2]:byline_roles_invalid'])
  assert.ok(codes(issues([{ name: 'b', type: 'byline', to: [{ type: 'author' }], localized: true }])).includes('types[1].fields[0].localized:byline_field_localized'))
  assert.ok(codes(issues([{ name: 'l', type: 'array', of: [{ type: 'byline', to: [{ type: 'author' }] }] }])).includes('types[1].fields[0].of[0].type:byline_not_field'))
  // options.byline names a top-level byline or reference field.
  const opt = (byline: unknown, fields: unknown[] = [{ name: 'title', type: 'string' }, { name: 'b', type: 'byline', to: [{ type: 'author' }] }]) => codes(issues(fields, { byline }))
  assert.deepEqual(opt('b'), [])
  assert.deepEqual(opt('nope'), ['types[1].options.byline:byline_field_unknown'])
  assert.deepEqual(opt('title'), ['types[1].options.byline:byline_field_type'])
  assert.deepEqual(opt(3), ['types[1].options.byline:byline_field_unknown'])
  assert.match(issues([{ name: 'title', type: 'string' }], { byline: 'title' })[0].hint!, /Add a byline field first/)
  assert.deepEqual(opt('who', [{ name: 'who', type: 'reference', to: [{ type: 'author' }] }]), [], 'a single reference can be the authorship field')
})

test('writes: ids, references and the natural shape become credits; roles by value or title; _key and _type are filled', () => {
  const { write } = setup(SCHEMA)
  const a = write('author', { name: 'Ada' }).id
  const b = write('author', { name: 'Bo' }).id
  const one = write('story', { title: 'One id', credits: a })
  assert.deepEqual(one.doc.credits.map((c: any) => [c._type, c.person._ref, c.role, typeof c._key]), [['bylineCredit', a, 'author', 'string']])
  const list = write('story', { title: 'Ids', credits: [a, ref(b)] })
  assert.deepEqual(list.doc.credits.map((c: any) => [c.person._ref, c.role]), [[a, 'author'], [b, 'author']])
  const natural = write('story', { title: 'Shape', credits: [{ person: a, role: 'Author' }, { person: `drafts.${b}`, role: 'Photos' }, { person: { _ref: b }, role: 'Additional reporting' }] })
  assert.deepEqual(natural.doc.credits.map((c: any) => [c.person._type, c.person._ref, c.role]), [['reference', a, 'author'], ['reference', b, 'photos'], ['reference', b, 'reporting']])
  assert.equal(natural.codes.length, 0, natural.codes.join())
})

test('validation: unknown roles, a person twice in one role, a missing person, no author in a required byline, missing targets', () => {
  const { write } = setup(SCHEMA)
  const a = write('author', { name: 'Ada' }).id
  const b = write('author', { name: 'Bo' }).id
  const bad = write('story', { title: 'Bad', credits: [{ person: a, role: 'ghostwriter' }, { person: b }, { person: b, role: 'author' }, { role: 'photos' }] })
  assert.ok(bad.codes.includes('credits[0].role:not_in_list'), bad.codes.join())
  assert.ok(bad.codes.includes('credits[2]:byline_duplicate'), bad.codes.join())
  assert.ok(bad.codes.includes('credits[3].person:byline_person_missing'), bad.codes.join())
  assert.ok(bad.errors.find((e) => e.code === 'not_in_list')?.hint?.includes('photos'), 'the hint lists the roles')
  const photosOnly = write('story', { title: 'Photos only', credits: [{ person: a, role: 'photos' }] })
  assert.deepEqual(photosOnly.codes, ['credits:byline_no_author'])
  assert.deepEqual(write('story', { title: 'Empty', credits: [] }).codes, ['credits:required'])
  assert.deepEqual(write('story', { title: 'None' }).codes, ['credits:required'])
  assert.ok(write('story', { title: 'Missing', credits: ['nobody'] }).warn.includes('credits[0].person:reference_missing'), 'a missing person is a missing reference (a warning on a draft)')
  assert.deepEqual(write('story', { title: 'Two roles', credits: [{ person: a }, { person: a, role: 'photos' }] }).codes, [], 'one person, two roles')
  assert.ok(write('story', { title: 'Shape', credits: 7 }).codes.includes('credits:type_mismatch'))
})

test('authorsOf: a byline, a single author reference, options.byline on a list of references, a fallback field', () => {
  const types = new Map(SCHEMA.types.map((t) => [t.name, t]))
  const story = types.get('story')!
  const credits = [{ _key: 'k1', person: ref('ada'), role: 'author' }, { _key: 'k2', person: ref('drafts.bo'), role: 'photos' }, { _key: 'k3', person: ref('cy'), role: 'reporting' }, { _key: 'k4', person: ref('ada'), role: 'author' }, { _key: 'k5', role: 'author' }]
  assert.deepEqual(authorsOf({ credits }, story), [
    { ref: 'ada', role: 'author', roleTitle: 'Author' }, { ref: 'bo', role: 'photos', roleTitle: 'Photos' }, { ref: 'cy', role: 'reporting', roleTitle: 'Additional reporting' },
  ])
  assert.deepEqual(authorIds(authorsOf({ credits }, story)), ['ada'])
  assert.deepEqual(authorsOf({ author: ref('ada') }, types.get('note')), [{ ref: 'ada', role: 'author', roleTitle: 'Author' }])
  assert.deepEqual(authorsOf({ writers: [ref('ada'), ref('bo')] }, types.get('memo')).map((c) => c.ref), ['ada', 'bo'])
  const custom: TypeDef = { name: 'c', type: 'document', fields: [{ name: 'writer', type: 'reference', to: [{ type: 'author' }] }] }
  assert.deepEqual(authorsOf({ writer: ref('ada') }, custom), [], 'no convention names "writer"')
  assert.deepEqual(authorsOf({ writer: ref('ada') }, custom, { fallback: 'writer' }).map((c) => c.ref), ['ada'], 'a plugin or feed setting names it')
  assert.deepEqual(authorsOf(null, story), [])
  assert.deepEqual(authorsOf({ credits: 'nonsense' }, story), [])
  assert.equal(bylineField(story)?.name, 'credits')
  assert.equal(bylineField(types.get('note')), undefined)
  assert.equal(authorshipField(types.get('note'))?.kind, 'reference')
  assert.deepEqual(bylineRoles(story.fields[1]).map((r) => r.value), ['author', 'photos', 'editing', 'contributor', 'interviews', 'reporting'])
})

test('typegen, the agent digest and the two-way relation of a byline', () => {
  const ts = generateTypes(SCHEMA, ['en'])
  assert.match(ts, /export interface SepareBylineCredit<T extends string = string, R extends string = string>/)
  assert.match(ts, /credits: SepareByline<"author", "author" \| "photos" \| "editing" \| "contributor" \| "interviews" \| "reporting">/)
  const digest = schemaDigest(new SchemaIndex(expandSchema(SCHEMA)), { dataset: 'production', locales: ['en'], defaultLocale: 'en' })
  assert.match(digest, /credits:byline→author/)
  const author = expandSchema(SCHEMA).types.find((t) => t.name === 'author')!
  const inv = author.fields.find((f) => f.name === 'stories')!
  assert.deepEqual(inv.from, { type: 'story', path: 'credits', multiple: true, via: 'person' })
  assert.equal(inv.groq, '*[_type == "story" && ^._id in credits[].person._ref]')
})

test('the two-way relation lists every story that credits the author (GROQ through the write pipeline)', () => {
  const { write, content, ctx } = setup(SCHEMA)
  const a = write('author', { name: 'Ada' }).id
  const b = write('author', { name: 'Bo' }).id
  const s1 = write('story', { title: 'Both', credits: [a, { person: b, role: 'photos' }] }).id
  write('story', { title: 'Bo alone', credits: [b] })
  const rows = content.query(ctx, `*[_id == $id][0]{ "stories": *[_type == "story" && ^._id in credits[].person._ref].title }`, { id: a }, 'drafts').result as { stories: string[] }
  assert.deepEqual(rows.stories, ['Both'])
  const archive = content.query(ctx, '*[_type == "story" && references($id) && $id in credits[role == "author"].person._ref]._id', { id: b }, 'drafts').result as string[]
  assert.equal(archive.length, 1, 'the archive query: Bo is an author of one story, photos of the other')
  assert.notEqual(archive[0], s1)
})

test('GEO JSON-LD: several authors are an array of Person; editing maps to editor, photos and the rest to contributor', async () => {
  const { pageJsonLd } = (await import('../plugins/seo/studio/ai/lib/jsonld.js' as string)) as any
  const person = (name: string) => ({ name, kind: 'person' })
  const [article] = pageJsonLd({ title: 'T', url: 'https://x.test/t', authors: [person('Ada'), person('Bo')],
    credits: [{ role: 'editing', entity: person('Cy') }, { role: 'photos', entity: person('Di') }, { role: 'interviews', entity: person('Ed') }] })
  assert.deepEqual(article.author.map((a: any) => [a['@type'], a.name]), [['Person', 'Ada'], ['Person', 'Bo']])
  assert.equal(article.editor.name, 'Cy')
  assert.deepEqual(article.contributor.map((a: any) => a.name), ['Di', 'Ed'])
  const [one] = pageJsonLd({ title: 'T', authors: [person('Ada')] })
  assert.equal(one.author.name, 'Ada', 'one author is one Person')
  assert.equal(pageJsonLd({ title: 'T', author: person('Ada') })[0].author.name, 'Ada', 'the single author shape still works')
})

test('Studio: the list line and its GROQ-lite expression match the server; roles and the lead author', async () => {
  const studio = await import('../admin/src/lib/byline.ts')
  const { bylineSubtitleExpr } = await import('../src/schema/byline.ts')
  assert.equal(studio.bylineSubtitleExpr('author'), bylineSubtitleExpr('author'), 'one expression on both sides')
  assert.deepEqual(['', 'Ada', 'Ada and 1 other', 'Ada and 2 others'], [[], ['Ada'], ['Ada', 'Bo'], ['Ada', 'Bo', 'Cy']].map(studio.bylineLine))
  assert.deepEqual(studio.bylineRoles({ options: { roles: ['interviews', { title: 'Additional reporting', value: 'reporting' }] } }).map((r) => r.value), bylineRoles(SCHEMA.types[1].fields[1]).map((r) => r.value))
  assert.deepEqual(studio.authorRefs([{ _key: 'a', person: ref('bo'), role: 'photos' }, { _key: 'b', person: ref('ada') }, { _key: 'c', person: ref('cy'), role: 'author' }]), ['ada', 'cy'])
})

test('filters: a byline "includes" a person in any role (the Query page and saved views)', async () => {
  const { filterCondition, filterOpsFor } = await import('../src/query/filter-ops.ts')
  assert.deepEqual(filterOpsFor({ kind: 'byline' }), ['in', '!in', 'defined', '!defined'])
  assert.equal(filterCondition('byline', 'credits', 'credits', 'in', '$who'), '$who in credits[].person._ref')
  const { write, content, ctx } = setup(SCHEMA)
  const a = write('author', { name: 'Ada' }).id
  const b = write('author', { name: 'Bo' }).id
  write('story', { title: 'Ada writes', credits: [a] })
  write('story', { title: 'Bo shoots', credits: [a, { person: b, role: 'photos' }] })
  const titles = content.query(ctx, `*[_type == "story" && ${filterCondition('byline', 'credits', 'credits', 'in', '$who')}] | order(title asc).title`, { who: b }, 'drafts').result
  assert.deepEqual(titles, ['Bo shoots'])
})

test('TES-688: the type builder\'s Authors control: candidates, Automatic by the server\'s order, the patch and its checks', async () => {
  const { authorshipCandidates, automaticAuthorship } = await import('../src/schema/byline.ts')
  const { bylineOf, bylinePatch, contextOf, draftIssues, openDraft, toTypeDef } = await import('../src/schema/type-editor.ts')
  const studio = await import('../admin/src/lib/byline.ts')
  const story = SCHEMA.types[1] as TypeDef
  const note = SCHEMA.types[2] as TypeDef
  const memo = SCHEMA.types[3] as TypeDef
  // Candidates: byline fields, single references and lists of references; never a field with a value per language.
  const mixed = { name: 'mix', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'editor', type: 'reference', to: [{ type: 'author' }] },
    { name: 'credits', type: 'byline', to: [{ type: 'author' }] }, { name: 'local', type: 'byline', to: [{ type: 'author' }], localized: true }, { name: 'many', type: 'array', of: [{ type: 'reference', to: [{ type: 'author' }] }] }] } as TypeDef
  assert.deepEqual(authorshipCandidates(mixed), [{ name: 'editor', kind: 'reference' }, { name: 'credits', kind: 'byline' }, { name: 'many', kind: 'references' }])
  // Automatic: the first byline field, else a reference named author; options.byline does not change it.
  assert.deepEqual(automaticAuthorship(mixed), { name: 'credits', kind: 'byline' })
  assert.deepEqual(automaticAuthorship({ ...mixed, options: { byline: 'editor' } }), { name: 'credits', kind: 'byline' })
  assert.deepEqual(automaticAuthorship(note), { name: 'author', kind: 'reference' })
  assert.equal(automaticAuthorship(memo), null, 'a list named "writers" is not found automatically: options.byline names it')
  assert.equal(automaticAuthorship({ fields: [{ name: 'title', type: 'string' }] } as TypeDef), null)
  // The Studio re-exports the server's functions: one resolution on both sides.
  assert.equal(studio.automaticAuthorship, automaticAuthorship)
  assert.equal(studio.authorsOf, authorsOf)
  // The builder's model: Automatic by default, a field when options.byline names one; the patch keeps other options.
  assert.deepEqual(bylineOf(openDraft(story as never).def), { candidates: [{ name: 'credits', kind: 'byline' }], automatic: { name: 'credits', kind: 'byline' } })
  assert.deepEqual(bylinePatch({ ...memo, options: { schedule: false } } as never, 'writers'), { options: { schedule: false, byline: 'writers' } })
  assert.deepEqual(bylinePatch({ ...memo, options: { byline: 'writers' } } as never, undefined), { options: undefined }, 'Automatic removes the option')
  assert.equal(bylineOf(memo as never).field, 'writers')
  // Every patch gives a type the server accepts; a field that does not fit is a draft issue in the server's words.
  assert.deepEqual(checkSchema({ types: [SCHEMA.types[0], { ...memo, ...bylinePatch(memo as never, 'writers') } as never] }), [])
  const ctx = contextOf(SCHEMA.types as never, 'note')
  const issues = draftIssues(openDraft({ ...note, options: { byline: 'title' } } as never), ctx).filter((i) => i.path === 'options')
  assert.equal(issues.length, 1)
  assert.match(issues[0].message, /^Authors: options\.byline must name a byline field or a reference/)
  assert.equal(draftIssues(openDraft(note as never), ctx).filter((i) => i.path === 'options').length, 0)
  assert.equal((toTypeDef(openDraft(memo as never)).options as { byline?: string } | undefined)?.byline, 'writers')
})

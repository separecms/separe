// Schema screen: the "Add document type" wizard's generator (src/schema/builder.ts). Every kind round-trips through the
// server's meta-validation and the HTTP API, the code is the server's own generator, website forms equal defineForm, and
// the dry run the wizard uses (PUT …/schema/types/:name?dryRun=true) never writes, needs schema:write and is refused
// while the code owns the schema (the wizard then checks with the deploy dry run, which never writes either).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { stableStringify } from '../src/lib/json.ts'
import { defineForm } from '../sdk/forms.js'
import {
  TYPE_KINDS, buildType, camelName, draftModule, kindChangeProblem, kindOfType, draftProblems, fieldDraft, fitDraft, newDraft, reservedFieldNames, structureItemFor,
  titleFromName, typeNameProblem, typeToCode, type TypeDraft, type TypeKind,
} from '../src/schema/builder.ts'
import { kindPatch } from '../src/schema/type-editor.ts'

process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-0123456789abcdef-0123456789'
const h = await securityHarness()
after(() => h.cleanup())
const { call, pid } = h

const AUTHOR = { name: 'author', type: 'document', title: 'Author', fields: [{ name: 'name', type: 'string' }] }
const LEAD = { name: 'lead', type: 'document', title: 'Lead', visibility: 'private', fields: [{ name: 'email', type: 'email' }] }
const BASE = [AUTHOR, LEAD]
const ctx = { existingTypes: BASE.map((t) => t.name), documentTypes: BASE.map((t) => t.name), privateTypes: ['lead'] }

/** A draft of every kind, with a reference where the kind allows one. */
function draftOf(kind: TypeKind): TypeDraft {
  const name = `${kind}Sample`
  const d = newDraft(kind, { name, title: titleFromName(name) })
  if (kind !== 'form') d.fields.push(fieldDraft('reference', 'Author', { to: ['author'] }), fieldDraft('reference', 'Leads', { to: ['lead'], multiple: true }))
  return d
}

test('names: camelCase from the title, checked like the server', () => {
  assert.equal(camelName('Meeting notes'), 'meetingNotes')
  assert.equal(camelName('Články a novinky'), 'clankyANovinky')
  assert.equal(camelName('2024 Reports!'), 'reports')
  assert.equal(camelName('   '), '')
  assert.equal(titleFromName('metrologyOrder'), 'Metrology order')
  assert.equal(typeNameProblem('meetingNote'), null)
  assert.match(typeNameProblem('')!, /name/)
  assert.match(typeNameProblem('Meeting')!, /camelCase/)
  assert.match(typeNameProblem('meeting-note')!, /camelCase/)
  assert.match(typeNameProblem('separeThing')!, /reserved/)
  assert.match(typeNameProblem('author', ['author'])!, /already exists/)
  // The server agrees: what typeNameProblem accepts passes meta-validation, what it refuses does not.
  for (const name of ['meetingNote', 'a', 'x9']) assert.deepEqual(checkSchema({ types: [{ name, type: 'document', fields: [] }] }), [], name)
  for (const name of ['Meeting', 'meeting-note', 'separeThing', '9lives']) assert.ok(checkSchema({ types: [{ name, type: 'document', fields: [] }] }).some((i) => i.path.endsWith('.name')), name)
})

test('every kind builds a type the server meta-validation accepts', () => {
  for (const kind of TYPE_KINDS) {
    const d = draftOf(kind)
    assert.deepEqual(draftProblems(d, ctx), [], kind)
    const t = buildType(d, ctx)
    assert.deepEqual(checkSchema({ types: [...BASE, t] }), [], `${kind}: ${JSON.stringify(t)}`)
  }
})

test('TES-686: the kind of a stored type is the inverse of buildType, for every kind and its options', () => {
  for (const kind of TYPE_KINDS) {
    assert.equal(kindOfType(buildType(draftOf(kind), ctx)), kind, kind)
    // Options do not change the kind: private, translations, dates, featured image, per site, depth.
    const d = { ...draftOf(kind), private: true, translation: 'field' as const, dates: true, featuredImage: true, perSite: true, maxDepth: 3 }
    assert.equal(kindOfType(buildType(fitDraft(d), ctx)), kind, `${kind} with options`)
  }
  assert.equal(kindOfType({ type: 'object' }), null)
  assert.equal(kindOfType({ type: 'document', taxonomy: { hierarchical: true } }), null)
  assert.equal(kindOfType({ type: 'document', editor: { mode: 'document' } }), 'notion') // pages that do not nest
  assert.equal(kindOfType({ type: 'document', editor: { mode: 'form' }, tree: {} }), 'tree')
  assert.equal(kindOfType({ type: 'document', singleton: 'perSite' }), 'singleton')
})

test('TES-686: a kind changes between content kinds; forms and taxonomies keep theirs; each change is a valid type', () => {
  for (const from of TYPE_KINDS) for (const to of TYPE_KINDS) {
    const problem = kindChangeProblem(from, to)
    assert.equal(!!problem, from !== to && (from === 'form' || to === 'form'), `${from} → ${to}`)
    const t = buildType(draftOf(from), ctx) as unknown as Record<string, unknown>
    const patch = kindPatch(t, to)
    if (problem || from === to) { assert.deepEqual(patch, {}, `${from} → ${to}`); continue }
    const next: Record<string, unknown> = { ...t }
    for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete next[k]; else next[k] = v }
    assert.equal(kindOfType(next), to, `${from} → ${to}`)
    assert.deepEqual(checkSchema({ types: [...BASE, next] }), [], `${from} → ${to}: ${JSON.stringify(next)}`)
  }
  assert.ok(kindChangeProblem('taxonomy', 'standard'))
  // One per site keeps "perSite" and moves translations into the fields (a singleton has no document per language).
  assert.deepEqual(kindPatch({ name: 'x', type: 'document', i18n: 'document', translationSync: true, fields: [] }, 'singleton'), { singleton: true, tree: undefined, i18n: undefined, translationSync: undefined })
  assert.equal(kindPatch({ name: 'x', type: 'document', singleton: 'perSite', fields: [] }, 'singleton').singleton, undefined) // no change
  // A page tree keeps its nesting settings when it becomes a Notion-style page, and back.
  const tree = { name: 'x', type: 'document', tree: { maxDepth: 3 }, fields: [{ name: 'title', type: 'string' }] }
  assert.deepEqual(kindPatch(tree, 'notion'), { singleton: undefined, tree: { maxDepth: 3 }, editor: { mode: 'document', icon: true, cover: true } })
  assert.deepEqual(kindPatch({ ...tree, editor: { mode: 'document', icon: true } }, 'tree'), { singleton: undefined, tree: { maxDepth: 3 }, editor: undefined })
})

test('Notion-style pages: editor in document mode, nesting, the preset fields', () => {
  const t = buildType(draftOf('notion'), ctx)
  assert.deepEqual(t.editor, { mode: 'document', icon: true, cover: true })
  assert.deepEqual(t.tree, { maxDepth: 6 })
  assert.deepEqual(t.fields.slice(0, 5).map((f) => [f.name, f.type]), [['title', 'string'], ['status', 'string'], ['owner', 'user'], ['tags', 'array'], ['body', 'array']])
  assert.deepEqual((t.fields[1] as { options: unknown }).options, { list: ['Not started', 'In progress', 'Done'] })
  // The built-in names of the kind are refused as field names.
  const bad = draftOf('notion')
  bad.fields.push(fieldDraft('image', 'Cover'), fieldDraft('number', 'Order'))
  const problems = draftProblems(bad, ctx).map((p) => p.message)
  assert.ok(problems.some((m) => /"cover" is a built-in/.test(m)) && problems.some((m) => /"order" is a built-in/.test(m)), problems.join('\n'))
  assert.deepEqual(reservedFieldNames({ kind: 'notion', featuredImage: false, dates: false, fields: [] }), ['parent', 'order', 'icon', 'cover'])
  // Without a title field there is no page title.
  const untitled = draftOf('notion')
  untitled.fields = untitled.fields.filter((f) => f.name !== 'title')
  assert.ok(draftProblems(untitled, ctx).some((p) => /named "title"/.test(p.message)))
})

test('page trees, singletons and options', () => {
  const tree = buildType({ ...draftOf('tree'), maxDepth: undefined }, ctx)
  assert.deepEqual(tree.tree, {})
  assert.equal(buildType({ ...draftOf('singleton'), perSite: true }, ctx).singleton, 'perSite')
  assert.equal(buildType(draftOf('singleton'), ctx).singleton, true)
  // A collection: featured image (the first image field), publishing dates, a private reference made weak.
  const post = buildType(draftOf('standard'), ctx)
  assert.equal(post.featuredImage, 'mainImage')
  assert.deepEqual(post.options, { dates: { published: 'publishedAt', updated: 'updatedAt' } })
  assert.ok(post.fields.some((f) => f.name === 'updatedAt' && f.type === 'datetime'))
  const leads = post.fields.find((f) => f.name === 'leads') as { of: { weak?: boolean }[] }
  assert.equal(leads.of[0].weak, true)
  // A private type may point at a private type strongly.
  assert.equal((buildType({ ...draftOf('standard'), private: true }, ctx).fields.find((f) => f.name === 'leads') as { of: { weak?: boolean }[] }).of[0].weak, undefined)
  // Translations: localized text fields, or one document per language.
  const localized = buildType({ ...draftOf('standard'), translation: 'field' }, ctx)
  assert.equal(localized.fields.find((f) => f.name === 'title')!.localized, true)
  assert.equal(localized.fields.find((f) => f.name === 'publishedAt')!.localized, undefined)
  assert.deepEqual(checkSchema({ types: [...BASE, localized] }), [])
  assert.equal(buildType({ ...draftOf('standard'), translation: 'document' }, ctx).i18n, 'document')
  // Without an image field the featured image is the built-in one.
  const noImage = { ...draftOf('standard'), fields: draftOf('standard').fields.filter((f) => f.kind !== 'image') }
  assert.equal(buildType(noImage, ctx).featuredImage, true)
  // Options a kind does not take are switched off.
  const fitted = fitDraft({ ...draftOf('standard'), kind: 'form' })
  assert.equal(fitted.private, true)
  assert.equal(fitted.dates, false)
  assert.ok(fitted.fields.every((f) => f.kind !== 'portableText' && f.kind !== 'image'))
  assert.ok(fitted.fields.some((f) => f.kind === 'reference'), 'TES-686: a website form keeps reference fields (a linked document)')
  assert.equal(fitDraft({ ...draftOf('singleton'), translation: 'document' }).translation, 'field')
})

test('website forms are what defineForm makes, and print as defineForm', () => {
  const d = draftOf('form')
  const t = buildType(d, ctx)
  const expected = defineForm({
    name: 'formSample', title: 'Form sample', icon: 'inbox', fields: [
      { name: 'name', type: 'string', title: 'Name', required: true },
      { name: 'email', type: 'email', title: 'Email', required: true },
      { name: 'message', type: 'text', title: 'Message', required: true },
      { name: 'consent', type: 'boolean', title: 'I agree that my details are stored to answer my request.', consent: true },
    ],
  })
  assert.equal(stableStringify(t), stableStringify(expected))
  const { code, helper } = typeToCode(t)
  assert.equal(helper, 'defineForm')
  assert.match(code, /^defineForm\(\{\n {2}name: 'formSample',/)
  assert.match(draftModule(d, ctx), /^import { defineForm } from 'separe\/forms'\n\nexport const formSample = defineForm\(\{/)
})

test('the code is the server generator: defineType at the top level, ready to paste', () => {
  const d = draftOf('notion')
  const mod = draftModule(d, ctx)
  assert.match(mod, /^import \{ defineField, defineType \} from 'separe\/schema'\n\nexport const notionSample = defineType\(\{\n {2}name: 'notionSample',/)
  assert.match(mod, /\n {4}defineField\(\{ name: 'title', type: 'string', title: 'Title', validation: \{ required: true \} \}\),/)
  assert.match(mod, /\n\}\)\n$/)
  assert.deepEqual(structureItemFor(buildType(d, ctx)), { kind: 'type', type: 'notionSample', title: 'Notion sample', icon: 'notebook-pen' })
  assert.equal(structureItemFor(buildType(draftOf('singleton'), ctx)).kind, 'document')
})

test('draft problems name the field and the fix', () => {
  const d = newDraft('standard', { name: 'post', title: '' })
  d.fields.push(fieldDraft('select', 'Mood', { options: [' '] }), fieldDraft('reference', 'Nothing'), fieldDraft('string', 'Title'), fieldDraft('string', 'Bad name', { name: '1bad' }))
  d.fields.push(fieldDraft('reference', 'Ghost', { to: ['ghost'] }), fieldDraft('string', 'Updated at', { name: 'updatedAt' }))
  const byPath = Object.fromEntries(draftProblems(d, { ...ctx, existingTypes: ['post'] }).map((p) => [p.path, p.message]))
  assert.match(byPath.name, /already exists/)
  assert.match(byPath.title, /title/)
  assert.match(byPath['fields[6].options'], /option/)
  assert.match(byPath['fields[7].to'], /at least one type/)
  assert.match(byPath['fields[8].name'], /Another field/)
  assert.match(byPath['fields[9].name'], /Letters/)
  assert.match(byPath['fields[10].to'], /"ghost" is not a document type/)
  assert.match(byPath['fields[11].kind'], /updatedAt/)
})

// ------------------------------------------------------------------------------------------------ over HTTP and MCP

const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? ''
  try { return { isError: !!r.json.result?.isError, data: JSON.parse(text) } } catch { return { isError: !!r.json.result?.isError, data: text } }
}

test('live schema: the wizard dry run never writes; the save stores the built type; code and MCP agree', async () => {
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema`, { body: { schema: { types: BASE } } })).status, 200)
  const writer = await h.token(['schema:write', 'content:read'])
  for (const kind of TYPE_KINDS) {
    const t = buildType(draftOf(kind), ctx)
    const dry = await call('PUT', `/v1/projects/${pid}/schema/types/${t.name}?dryRun=true`, { token: writer, body: t })
    assert.equal(dry.status, 200, `${kind}: ${dry.text}`)
    assert.equal(dry.json.saved, false)
    assert.deepEqual(dry.json.changes.map((c: { kind: string }) => c.kind), ['type_added'])
    assert.equal((await call('GET', `/v1/projects/${pid}/schema/types/${t.name}`)).status, 404, `${kind}: the dry run wrote nothing`)
    // MCP upsert_type takes the same JSON and reports the same change.
    const viaMcp = await mcp(writer, 'upsert_type', { definition: t, dryRun: true })
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.data))
    assert.deepEqual(viaMcp.data.changes, dry.json.changes)
    const saved = await call('PUT', `/v1/projects/${pid}/schema/types/${t.name}`, { token: writer, body: { definition: t } })
    assert.equal(saved.status, 200, saved.text)
    assert.equal(saved.json.saved, true)
    // Stored as built, and the server prints the same code the wizard showed.
    const stored = (await call('GET', `/v1/projects/${pid}/schema`)).json.schema.types.find((x: { name: string }) => x.name === t.name)
    assert.equal(stableStringify(stored), stableStringify(t), kind)
    const code = (await call('GET', `/v1/projects/${pid}/schema/code?type=${t.name}`)).text
    assert.ok(code.includes(typeToCode(t).code.replace(/^/gm, '  ')), `${kind}:\n${code}`)
  }
  // The Notion-style type opens as pages: the resolved schema has the editor's built-in fields and the tree's.
  const resolved = (await call('GET', `/v1/projects/${pid}/schema`)).json.resolved.types.find((x: { name: string }) => x.name === 'notionSample')
  for (const f of ['parent', 'order', 'icon', 'cover']) assert.ok(resolved.fields.some((x: { name: string }) => x.name === f), f)
  assert.ok(!resolved.fields.some((x: { name: string }) => x.name === 'extraProperties'), 'TES-650: no properties of a page\'s own')
})

test('the dry run needs schema:write, reports invalid types and leaves the schema alone', async () => {
  const t = buildType(newDraft('standard', { name: 'event', title: 'Event' }), ctx)
  const url = `/v1/projects/${pid}/schema/types/event?dryRun=true`
  assert.equal((await call('PUT', url, { token: await h.token(['content:read']), body: t })).status, 403)
  assert.equal((await call('PUT', url, { anonymous: true, body: t })).status, 401)
  const reader = await h.token(['content:read'])
  assert.equal((await mcp(reader, 'upsert_type', { definition: t, dryRun: true })).isError, true)
  const bad = await call('PUT', url, { body: { ...t, fields: [{ name: 'when', type: 'nope' }] } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_schema')
  assert.ok(bad.json.error.details.some((d: { path: string }) => /fields\[0\]\.type$/.test(d.path)), JSON.stringify(bad.json.error.details))
  const version = (await call('GET', `/v1/projects/${pid}/schema`)).json.version
  assert.equal((await call('PUT', url, { body: t })).json.saved, false)
  assert.equal((await call('GET', `/v1/projects/${pid}/schema`)).json.version, version)
})

test('a schema managed in code: the dry run previews with a warning, the write is refused; the deploy dry run checks the type without writing', async () => {
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'code' } })).status, 200)
  const t = buildType(newDraft('notion', { name: 'wikiPage', title: 'Wiki page' }), ctx)
  // TES-747: a dry run writes nothing, so it shows the change and says the write would be refused.
  const preview = await call('PUT', `/v1/projects/${pid}/schema/types/wikiPage?dryRun=true`, { body: t })
  assert.equal(preview.status, 200, preview.text)
  assert.equal(preview.json.saved, false)
  assert.ok(preview.json.changes.some((c: { kind: string; path: string }) => c.kind === 'type_added' && c.path === 'wikiPage'))
  const warning = preview.json.warnings.find((w: { code: string }) => w.code === 'schema_managed_in_code')
  assert.ok(warning, JSON.stringify(preview.json.warnings))
  assert.match(warning.hint, /separe schema pull --out schema\.ts/)
  const refused = await call('PUT', `/v1/projects/${pid}/schema/types/wikiPage`, { body: t })
  assert.equal(refused.status, 409)
  assert.equal(refused.json.error.code, 'schema_managed_in_code')
  assert.match(refused.json.error.hint, /separe schema deploy/)
  assert.match(refused.json.error.hint, /separe schema pull/)
  const before = (await call('GET', `/v1/projects/${pid}/schema`)).json
  const dry = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [...before.schema.types, t] }, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.saved, false)
  assert.deepEqual(dry.json.changes.map((c: { kind: string; path: string }) => `${c.kind} ${c.path}`), ['type_added wikiPage'])
  const after = (await call('GET', `/v1/projects/${pid}/schema`)).json
  assert.equal(after.version, before.version)
  assert.equal(after.owner, 'code')
  assert.equal(after.schema.types.some((x: { name: string }) => x.name === 'wikiPage'), false)
})

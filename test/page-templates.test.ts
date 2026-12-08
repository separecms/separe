// TES-482 (N1, 0.84): page and database templates. Part 1: the pure rules (placeholders). Part 2: saving a page as a
// template, the template's rules (always private, never changes, unique among templates, no mixed trees), creating
// documents from it (child pages, placeholders, parent, slugs) and the default per type and per view. Part 3: every read
// path as the principals that must never see a template (anonymous readers, read tokens, the website, sitemaps,
// llms.txt, search, and writers' own queries, views, trees and desk lists). Part 4: agents (MCP) and the automation step.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { resolvePlaceholders, placeholdersIn, isTemplate, templatesAllowed } from '../src/content/templates.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import type { TypeDef } from '../src/schema/types.ts'

const h = await securityHarness({}, { plugins: ['builtin:geo', 'builtin:seo'] })
test.after(async () => { await h.app.plugins.dispose(); h.cleanup() })
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const T = `${V}/datasets/production/templates`
type Auth = { token?: string; cookie?: string; csrf?: string; anonymous?: boolean }
const anon: Auth = { anonymous: true }
const ok = <R extends { status: number; text: string }>(r: R, status = 200): R => { assert.equal(r.status, status, r.text); return r }
const query = async (q: string, auth: Auth = {}, perspective = 'drafts', params: Record<string, unknown> = {}) =>
  ok(await h.call('POST', `${P}/data/query/production`, { ...auth, body: { query: q, perspective, params } })).json.result
const act = (actions: unknown[], auth: Auth = {}, dryRun = false) => h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions, ...(dryRun ? { dryRun } : {}) } })
const mutate = (mutations: unknown[], auth: Auth = {}) => h.call('POST', `${P}/data/mutate/production`, { ...auth, body: { mutations } })
const raw = () => h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production'))
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result.content[0].text as string
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { error: !!r.json.result.isError, text, json }
}
const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })
const slug = (current: string) => ({ _type: 'slug', current })

const SCHEMA = { types: [
  { name: 'handbook', type: 'document', title: 'Handbook', perDocumentVisibility: true, tree: {},
    editor: { mode: 'document', icon: true, properties: ['owner', 'due', 'reviewer'] },
    fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug', options: { source: 'title' } }, { name: 'owner', type: 'user' }, { name: 'due', type: 'date' },
      { name: 'startsAt', type: 'datetime' }, { name: 'reviewer', type: 'user', multiple: true }, { name: 'related', type: 'array', of: [{ type: 'reference', to: [{ type: 'handbook' }] }] },
      { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'task', type: 'document', title: 'Task', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'project', type: 'reference', to: [{ type: 'handbook' }], weak: true },
    { name: 'assignee', type: 'user' }, { name: 'due', type: 'date' }] },
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug', options: { source: 'title' } }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'settings', type: 'document', singleton: true, fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
] }

let ownerId = ''

// ------------------------------------------------------------------------------------------------ part 1: placeholders

test('which types may have templates: document types, not singletons (per-site ones too), form submissions, taxonomies or built-in types', () => {
  const doc = (o: Record<string, unknown> = {}) => ({ name: 'page', type: 'document', fields: [], ...o }) as unknown as TypeDef
  assert.equal(templatesAllowed(doc()), true)
  for (const [why, t] of [['singleton', doc({ singleton: true })], ['per-site singleton', doc({ singleton: 'perSite' })], ['form submissions', doc({ form: { enabled: true } })],
    ['taxonomy', doc({ taxonomy: true })], ['media', doc({ name: 'separe.imageAsset' })], ['notes', doc({ name: 'separe.note' })], ['an object type', doc({ type: 'object' })]] as const) {
    assert.equal(templatesAllowed(t), false, why)
  }
})

test('placeholders: @me, @today±Nd, @now and $parent resolve by field type; unresolvable ones leave the value empty', () => {
  const schema = new SchemaIndex({ types: SCHEMA.types as unknown as TypeDef[] }, 1)
  const t = schema.get('handbook')!
  const doc = {
    _id: 'x', _type: 'handbook', title: '@today', owner: { _type: 'userRef', id: '@me' }, due: '@today+7d', startsAt: '@now', reviewer: [{ _type: 'userRef', _key: 'a', id: '@me' }, { _type: 'userRef', _key: 'b', id: 'u2' }],
    related: [{ _type: 'reference', _key: 'r1', _ref: '$parent' }, { _type: 'reference', _key: 'r2', _ref: 'other' }],
    body: [block('b1', '@today stays text')],
  }
  const now = Date.UTC(2026, 10, 22, 23, 30) // 22 Nov 23:30 UTC = 23 Nov in Europe/Bratislava
  const r = resolvePlaceholders(doc, t, schema, { me: 'u1', now, tz: 'Europe/Bratislava', parent: 'p-9' })
  const d = r.doc as any
  assert.equal(d.title, '@today', 'a text field keeps the word')
  assert.deepEqual(d.owner, { _type: 'userRef', id: 'u1' })
  assert.equal(d.due, '2026-11-30', 'today in the project zone plus 7 days')
  assert.equal(d.startsAt, new Date(now).toISOString())
  assert.deepEqual(d.reviewer.map((x: any) => x.id), ['u1', 'u2'])
  assert.deepEqual(d.related.map((x: any) => x._ref), ['p-9', 'other'])
  assert.equal(d.body[0].children[0].text, '@today stays text', 'Portable Text is kept as written')
  assert.equal(doc.owner.id, '@me', 'the input is not changed')
  assert.ok(r.paths.includes('owner') && r.paths.includes('due'))
  // Nothing to resolve to: an automation (no @me), a page at the top (no $parent).
  const e = resolvePlaceholders(doc, t, schema, { me: null, now, tz: 'UTC', parent: null }).doc as any
  assert.equal('owner' in e, false)
  assert.deepEqual(e.reviewer.map((x: any) => x.id), ['u2'])
  assert.deepEqual(e.related.map((x: any) => x._ref), ['other'])
  assert.equal(e.due, '2026-11-29', 'UTC: still the 22nd')
  assert.deepEqual(placeholdersIn(doc, t, schema), ['$parent', '@me', '@now', '@today'])
  assert.deepEqual(placeholdersIn({ _id: 'y', _type: 'handbook', title: 'Plain' }, t, schema), [])
  const same = { _id: 'z', _type: 'handbook', title: 'Plain', related: [{ _type: 'reference', _key: 'r', _ref: 'a' }] }
  assert.equal(resolvePlaceholders(same, t, schema, { me: 'u1', now, tz: 'UTC', parent: null }).doc, same, 'no placeholder: the same object')
})

// ------------------------------------------------------------------------------------------------ part 2: templates

test('setup: a page tree with child pages, a task type, a public post type with URLs', async () => {
  ok(await h.call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } }))
  ok(await h.call('PUT', `${V}/sites`, { body: { sites: [{ id: 'main', name: 'Site', url: 'https://site.test' }] } }))
  const lang = { id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }
  ok(await h.call('PATCH', `${V}/i18n`, { body: { i18n: { languages: [lang], defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
    permalinks: { post: { pattern: '/blog/{slug}' }, handbook: { pattern: '/handbook/{slug}' } } } } }))
  ownerId = h.app.admin.userByEmail('owner@sec.test')!.id
  ok(await mutate([
    { createOrReplace: { _id: 'meetings', _type: 'handbook', title: 'Meetings', slug: slug('meetings'), _visibility: 'public', body: [block('m', 'All meeting notes')] } },
    { createOrReplace: { _id: 'brief', _type: 'handbook', title: 'Project brief', slug: slug('project-brief'), icon: '🧭', _visibility: 'public', body: [block('b', 'Goals, scope and the team')] } },
    { createOrReplace: { _id: 'brief-risks', _type: 'handbook', title: 'Risks', slug: slug('risks'), parent: { _type: 'reference', _ref: 'brief' }, order: 10, body: [block('r', 'What could go wrong')] } },
    { createOrReplace: { _id: 'brief-plan', _type: 'handbook', title: 'Plan', slug: slug('plan'), parent: { _type: 'reference', _ref: 'brief' }, order: 20 } },
    { createOrReplace: { _id: 'brief-plan-q1', _type: 'handbook', title: 'Q1', slug: slug('q1'), parent: { _type: 'reference', _ref: 'brief-plan' }, order: 10 } },
    { createOrReplace: { _id: 'hello', _type: 'post', title: 'Hello', slug: slug('hello') } },
  ]))
})

test('save as template: a copy with its child pages, marked and private; the page itself is unchanged', async () => {
  const dry = ok(await h.call('POST', T, { body: { from: 'brief', id: 'tpl-brief', title: 'Project brief', description: 'Goals, scope, risks and a plan', dryRun: true } })).json
  assert.equal(dry.dryRun, true)
  assert.ok(!raw().get('drafts.tpl-brief'), 'a dry run saves nothing')
  const r = ok(await h.call('POST', T, { body: { from: 'brief', id: 'tpl-brief', title: 'Project brief', description: 'Goals, scope, risks and a plan' } }), 201).json
  assert.equal(r.id, 'tpl-brief')
  const tpl = raw().get('drafts.tpl-brief')!
  assert.equal(tpl._template, true)
  assert.equal(tpl._templateDescription, 'Goals, scope, risks and a plan')
  assert.equal(tpl.parent, undefined, 'the root page of a template sits at the top')
  assert.equal(tpl.icon, '🧭')
  assert.equal((tpl.slug as any).current, 'project-brief', 'unique among templates only: the page keeps its slug')
  const kids = [...raw().values()].filter((d) => isTemplate(d) && d._id !== 'drafts.tpl-brief')
  assert.equal(kids.length, 3, 'Risks, Plan and Q1 came along')
  const plan = kids.find((d) => d.title === 'Plan')!
  assert.equal((plan.parent as any)._ref, 'tpl-brief')
  assert.equal((kids.find((d) => d.title === 'Q1')!.parent as any)._ref, plan._id.replace('drafts.', ''))
  assert.equal(raw().get('brief')!._template, undefined)
  // Without children; refused for singletons, forms and templates themselves.
  ok(await h.call('POST', T, { body: { from: 'meetings', id: 'tpl-notes', title: 'Meeting notes', children: false } }), 201)
  assert.equal(ok(await h.call('POST', T, { body: { from: 'tpl-brief' } }), 422).json.error.code, 'already_a_template')
  ok(await mutate([{ createOrReplace: { _id: 'settings', _type: 'settings', title: 'S' } }]))
  assert.equal(ok(await h.call('POST', T, { body: { from: 'settings' } }), 422).json.error.code, 'templates_not_supported')
  assert.equal(ok(await h.call('POST', T, { body: { from: 'nope' } }), 404).json.error.code, 'not_found')
})

test('a template never changes into a page (or back), and stays among templates in the tree', async () => {
  // Placeholders validate in a template: "@today" in a date field, "@me" in a user field, "$parent" in a reference.
  const w = ok(await mutate([{ patch: { id: 'drafts.tpl-notes', set: { due: '@today+7d', owner: '@me', startsAt: '@now', related: [{ _type: 'reference', _key: 'p', _ref: '$parent' }],
    body: [block('a', 'Agenda'), block('b', 'Notes'), block('c', 'Action items')] } } }])).json
  const v = w.validation?.[0]
  assert.ok(!v || v.valid, JSON.stringify(v?.errors))
  const before = raw().get('drafts.tpl-notes')!
  assert.equal((before.owner as any).id, '@me', 'stored as written; resolved on use')
  const r = ok(await mutate([{ patch: { id: 'drafts.tpl-notes', set: { _template: false, title: 'Meeting notes' } } }])).json
  assert.equal(raw().get('drafts.tpl-notes')!._template, true)
  assert.ok(r.warnings?.some((x: any) => x.code === 'template_unchanged'), JSON.stringify(r.warnings))
  const asTemplate = ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'meetings', patch: { set: { _template: true } } }])).json
  assert.equal(raw().get('drafts.meetings')?._template, undefined, 'a page does not become a template')
  assert.deepEqual([asTemplate.results, asTemplate.warnings?.[0]?.code], [[{ id: 'meetings', operation: 'none' }], 'template_unchanged'], 'the edit changes nothing else, so nothing is written')
  // A page under a template, or a template's page under a page: refused.
  assert.equal(ok(await mutate([{ create: { _id: 'drafts.stray', _type: 'handbook', title: 'Stray', parent: { _type: 'reference', _ref: 'tpl-brief' } } }]), 422).json.error.code, 'template_parent')
  const moved = await h.call('POST', `${P}/tree/production/handbook/move`, { body: { id: 'meetings', parent: 'tpl-brief' } })
  assert.equal(moved.status, 422, moved.text)
  assert.match(moved.text, /template_parent/)
  // A new template may come with _template: true; not of a type without templates; not a bad value.
  assert.equal(ok(await mutate([{ create: { _id: 'drafts.l2', _type: 'lead', email: 'a@b.test', _template: true } }]), 422).json.error.code, 'templates_not_supported')
  assert.equal(ok(await mutate([{ create: { _id: 'drafts.bad', _type: 'task', title: 'x', _template: 'yes' } }]), 400).json.error.code, 'invalid_template')
  ok(await mutate([{ create: { _id: 'drafts.tpl-task', _type: 'task', _template: true, _templateDescription: 'A task due next week', title: 'Follow up', assignee: '@me', due: '@today+7d', project: { _type: 'reference', _ref: '$parent' } } }]))
  assert.equal(raw().get('drafts.tpl-task')!._templateDescription, 'A task due next week')
  // _templateDescription is kept on templates only.
  ok(await act([{ actionType: 'sanity.action.document.edit', publishedId: 'meetings', patch: { set: { _templateDescription: 'nope' } } }]))
  assert.equal(raw().get('drafts.meetings')?._templateDescription, undefined)
  // Publishing a template keeps it a template (and private).
  ok(await act([{ actionType: 'sanity.action.document.publish', publishedId: 'tpl-notes' }]))
  assert.equal(raw().get('tpl-notes')!._template, true)
  // A copy of a template is a template.
  ok(await act([{ actionType: 'separe.action.document.duplicate', publishedId: 'tpl-task', newId: 'tpl-task-2' }]))
  assert.equal(raw().get('drafts.tpl-task-2')!._template, true)
})

test('new from a template: child pages, placeholders, the parent, the title and fresh slugs; a dry run writes nothing', async () => {
  const before = raw().size
  const dry = ok(await h.call('POST', `${T}/tpl-brief/use`, { body: { id: 'apollo', attributes: { title: 'Apollo' }, dryRun: true } })).json
  assert.equal(dry.dryRun, true)
  assert.equal(raw().size, before)
  const r = ok(await h.call('POST', `${T}/tpl-brief/use`, { body: { id: 'apollo', parent: 'meetings', attributes: { title: 'Apollo' } } }), 201).json
  assert.equal(r.id, 'apollo')
  const a = raw().get('drafts.apollo')!
  assert.equal(a._template, undefined)
  assert.equal(a._templateDescription, undefined)
  assert.equal(a.title, 'Apollo')
  assert.equal((a.slug as any).current, 'apollo', 'the slug comes from the new title')
  assert.equal((a.parent as any)._ref, 'meetings')
  assert.equal(a.icon, '🧭')
  assert.equal(a._visibility, 'public', 'the template decides the visibility of its pages')
  const kids = [...raw().values()].filter((d) => (d.parent as any)?._ref === 'apollo')
  assert.deepEqual(kids.map((d) => d.title).sort(), ['Plan', 'Risks'])
  for (const k of kids) assert.equal(k._template, undefined)
  const plan = kids.find((d) => d.title === 'Plan')!
  assert.ok([...raw().values()].some((d) => d.title === 'Q1' && (d.parent as any)?._ref === plan._id.replace('drafts.', '') && !d._template))
  for (const k of kids) assert.notEqual((k.slug as any)?.current, 'risks', 'a copy gets a slug of its own')
  // Placeholders: the person creating it, today, the page it is created under.
  ok(await h.call('POST', `${T}/tpl-notes/use`, { body: { id: 'notes-1', parent: 'meetings', attributes: { title: 'Weekly sync' } } }), 201)
  const notes = raw().get('drafts.notes-1')!
  assert.deepEqual(notes.owner, { _type: 'userRef', id: ownerId })
  const today = new Date().toISOString().slice(0, 10)
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(String(notes.due)) && String(notes.due) > today, String(notes.due))
  assert.ok(Date.parse(String(notes.startsAt)) > Date.now() - 60_000)
  assert.deepEqual((notes.related as any[]).map((x) => x._ref), ['meetings'])
  assert.equal((notes.body as any[]).length, 3)
  // A non-tree type: "$parent" is the page it is created from.
  ok(await h.call('POST', `${T}/tpl-task/use`, { body: { id: 'task-1', parent: 'apollo' } }), 201)
  const task = raw().get('drafts.task-1')!
  assert.equal((task.project as any)._ref, 'apollo')
  assert.equal((task.assignee as any).id, ownerId)
  assert.equal(task.parent, undefined)
  // Refusals: not a template, the wrong type, a template as the parent, a missing parent.
  assert.equal(ok(await h.call('POST', `${T}/meetings/use`, { body: {} }), 422).json.error.code, 'not_a_template')
  assert.equal(ok(await h.call('POST', `${T}/nope/use`, { body: {} }), 404).json.error.code, 'template_not_found')
  assert.equal(ok(await h.call('POST', `${T}/tpl-task/use`, { body: { type: 'handbook' } }), 422).json.error.code, 'template_type_mismatch')
  assert.equal(ok(await h.call('POST', `${T}/tpl-brief/use`, { body: { parent: 'tpl-notes' } }), 422).json.error.code, 'template_parent')
  assert.equal(ok(await h.call('POST', `${T}/tpl-brief/use`, { body: { parent: 'ghost' } }), 404).json.error.code, 'not_found')
  assert.equal(ok(await h.call('POST', `${T}/tpl-brief/use`, { body: { id: 'apollo' } }), 409).json.error.code, 'document_exists')
})

test('the list: previews, placeholders, page counts; the default per type and per view', async () => {
  const l = ok(await h.call('GET', `${T}?type=handbook`)).json
  assert.deepEqual(l.templates.map((t: any) => t.id).sort(), ['tpl-brief', 'tpl-notes'], 'root pages only')
  const brief = l.templates.find((t: any) => t.id === 'tpl-brief')
  assert.equal(brief.pages, 4)
  assert.equal(brief.icon, '🧭')
  assert.equal(brief.description, 'Goals, scope, risks and a plan')
  assert.deepEqual(brief.preview.children, ['Risks', 'Plan', 'Q1'])
  assert.match(brief.preview.text, /Goals, scope and the team/)
  const notes = l.templates.find((t: any) => t.id === 'tpl-notes')
  assert.deepEqual(notes.placeholders, ['$parent', '@me', '@now', '@today'])
  assert.equal(notes.status, 'published')
  assert.deepEqual(l.defaults, { handbook: null })
  const all = ok(await h.call('GET', T)).json
  assert.deepEqual(all.templates.map((t: any) => t.id).sort(), ['tpl-brief', 'tpl-notes', 'tpl-task', 'tpl-task-2'])
  assert.equal(ok(await h.call('GET', `${T}/tpl-brief`)).json.pages, 4)
  assert.equal(ok(await h.call('GET', `${T}/meetings`), 404).json.error.code, 'template_not_found')
  // The default: dry run, set, listed first, cleared.
  const D = `${V}/datasets/production/types/handbook/default-template`
  assert.equal(ok(await h.call('PUT', D, { body: { template: 'tpl-notes', dryRun: true } })).json.dryRun, true)
  assert.equal(ok(await h.call('GET', `${T}?type=handbook`)).json.defaults.handbook, null)
  assert.deepEqual(ok(await h.call('PUT', D, { body: { template: 'tpl-notes' } })).json, { type: 'handbook', default: 'tpl-notes', changed: true })
  const after = ok(await h.call('GET', `${T}?type=handbook`)).json
  assert.equal(after.defaults.handbook, 'tpl-notes')
  assert.equal(after.templates[0].id, 'tpl-notes')
  assert.equal(after.templates[0].default, true)
  assert.equal(ok(await h.call('PUT', D, { body: { template: 'tpl-task' } }), 422).json.error.code, 'template_type_mismatch')
  assert.equal(ok(await h.call('PUT', D, { body: { template: 'meetings' } }), 404).json.error.code, 'template_not_found')
  assert.equal(ok(await h.call('PUT', `${V}/datasets/production/types/settings/default-template`, { body: { template: null } }), 422).json.error.code, 'templates_not_supported')
  // A view names its own; only a template of its type.
  const VIEW = `/v1/views/documents/notes-board?scope=project:${h.pid}&dataset=production`
  ok(await h.call('PUT', VIEW, { body: { type: 'handbook', name: 'Notes', kind: 'table', template: 'tpl-brief' } }), 201)
  assert.equal(ok(await h.call('GET', VIEW)).json.view.template, 'tpl-brief')
  assert.equal(ok(await h.call('PUT', VIEW, { body: { type: 'handbook', name: 'Notes', kind: 'table', template: 'tpl-task' } }), 422).json.error.code, 'view_invalid')
  assert.equal(ok(await h.call('PUT', VIEW, { body: { type: 'handbook', name: 'Notes', kind: 'table', template: 'meetings' } }), 422).json.error.code, 'view_invalid')
})

// ------------------------------------------------------------------------------------------------ part 3: no leaks

const TEMPLATE_IDS = ['tpl-brief', 'tpl-notes', 'tpl-task', 'tpl-task-2']
const leaks = (v: unknown) => TEMPLATE_IDS.some((id) => JSON.stringify(v).includes(id)) || /Goals, scope, risks/.test(JSON.stringify(v))

test('anonymous readers and the website: no template on any read path', async () => {
  for (const q of ['*', '*[_type == "handbook"]{_id, title, _template}', '*[_template == true]', 'count(*[_type == "task"])', '*[_id in ["tpl-notes", "tpl-brief"]]', '*[_id == "meetings"][0]{"kids": *[parent._ref == ^._id]._id}']) {
    assert.ok(!leaks(await query(q, anon, 'published')), q)
  }
  ok(await h.call('GET', `${P}/data/doc/production/tpl-notes`, anon), 200)
  assert.deepEqual((await h.call('GET', `${P}/data/doc/production/tpl-notes`, anon)).json.documents, [])
  assert.equal((await h.call('GET', `${P}/data/info/production/tpl-notes`, anon)).status, 401)
  // The templates carry the slugs of the pages they were saved from: each URL is there once, the page's.
  const sitemap = ok(await h.call('GET', `${P}/routes/production/sitemap`, anon))
  assert.equal(sitemap.text.split('"url":"https://site.test/handbook/project-brief"').length - 1, 1, sitemap.text)
  assert.equal(sitemap.text.split('"url":"https://site.test/handbook/meetings"').length - 1, 1, sitemap.text)
  assert.equal((await h.call('GET', `${P}/routes/production/resolve?path=${encodeURIComponent('/handbook/project-brief')}`, anon)).json.id, 'brief')
  assert.equal((await h.call('GET', `${P}/routes/production/resolve?path=${encodeURIComponent('/handbook/meetings')}`, anon)).json.id, 'meetings')
  const llms = await h.call('GET', `/plugins/geo/${h.pid}/llms.txt`, anon)
  assert.ok(!leaks(llms.text) && !/Meeting notes/.test(llms.text), llms.text.slice(0, 400))
  assert.equal(ok(await h.call('GET', T, anon), 401).status, 401)
  const s = ok(await h.call('POST', `${P}/search/production`, { anonymous: true, body: { q: 'brief' } })).json
  assert.ok(!leaks(s), JSON.stringify(s.hits))
})

test('read tokens (the website\'s token): no template by query, by id, in history or in the list', async () => {
  const site = await h.token(['content:read'])
  const auth = { token: site }
  for (const q of ['*[_template == true]._id', '*[_type == "handbook"]._id', '*[_type == "task"]._id']) {
    assert.ok(!leaks(await query(q, auth, 'drafts')), q)
    assert.ok(!leaks(await query(q, auth, 'raw')), q)
  }
  const docs = ok(await h.call('GET', `${P}/data/doc/production/tpl-notes,drafts.tpl-brief`, auth)).json
  assert.ok(!leaks(docs.documents), JSON.stringify(docs))
  assert.equal((await h.call('GET', `${P}/data/info/production/tpl-notes`, auth)).status, 404)
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/tpl-notes`, auth)).status, 404)
  assert.equal((await h.call('GET', T, auth)).status, 403)
  assert.equal((await h.call('GET', `${T}/tpl-notes`, auth)).status, 403)
  assert.equal((await h.call('POST', `${T}/tpl-notes/use`, { ...auth, body: {} })).status, 403)
  assert.equal((await h.call('PUT', `${V}/datasets/production/types/handbook/default-template`, { ...auth, body: { template: null } })).status, 403)
  const s = ok(await h.call('POST', `${P}/search/production`, { ...auth, body: { q: 'goals' } })).json
  assert.ok(!leaks(s), JSON.stringify(s.hits))
  // A token that may write content sees them by id (for editing), still not in queries.
  const writer = await h.token(['content:read', 'content:write'])
  assert.ok(leaks(ok(await h.call('GET', `${P}/data/doc/production/tpl-notes`, { token: writer })).json.documents))
  assert.ok(!leaks(await query('*[_type == "handbook"]._id', { token: writer })))
  // Write-only (form) tokens: nothing at all.
  const forms = await h.token(['content:create'], { types: { write: ['lead'] } })
  assert.equal((await h.call('GET', T, { token: forms })).status, 403)
})

test('writers: templates are in no query, view, page tree, desk list or search; only the templates list has them', async () => {
  assert.ok(!leaks(await query('*[_type == "handbook"]{_id, title}')))
  assert.ok(!leaks(await query('*[_type == "handbook"]{_id, title}', {}, 'raw')))
  assert.deepEqual(await query('count(*[_template == true])'), 0)
  const tree = ok(await h.call('GET', `${P}/tree/production/handbook?fullUpTo=1000`)).json
  assert.ok(!leaks(tree), JSON.stringify(tree).slice(0, 300))
  assert.ok(tree.pages?.some?.((p: any) => p.id === 'apollo') ?? JSON.stringify(tree).includes('apollo'))
  const rows = ok(await h.call('POST', `${V}/datasets/production/views/default.handbook.table/rows`, { body: { limit: 200 } })).json
  assert.ok(!leaks(rows), JSON.stringify(rows.rows?.map((r: any) => r._id)))
  const desk = ok(await h.call('GET', `${P}/structure/production/resolve?path=${encodeURIComponent('handbook')}`)).json
  assert.ok(!leaks(desk))
  const s = ok(await h.call('POST', `${P}/search/production`, { body: { q: 'goals scope' } })).json
  assert.ok(!leaks(s), JSON.stringify(s.hits))
  const kb = ok(await h.call('POST', `${P}/search/production`, { body: { q: 'Follow up' } })).json
  assert.ok(!leaks(kb))
  // The counts per type leave them out too (the desk, get_project_context).
  const access = h.app.identity.access({ kind: 'user', user: h.app.admin.userByEmail('owner@sec.test')! } as never, h.pid)
  const counts = h.app.content.typeCountsFor({ project: h.app.project(h.pid), ds: h.app.dataset(h.app.project(h.pid), 'production'), access }, 'drafts')
  assert.equal(counts.task, 1, JSON.stringify(counts))
})

test('side channels: the public ETag, webhooks without private data and automations never hear of a template', async () => {
  const hook = await h.call('POST', `/v1/projects/${h.pid}/hooks`, { body: { name: 'site', url: 'https://hooks.example.test/x', dataset: 'production', events: ['published', 'unpublished', 'deleted'], includePrivate: false } })
  const hookId = hook.json.hook?.id ?? hook.json.id
  assert.ok(hookId, hook.text)
  const auto = { id: 'on-handbook', title: 'On handbook', trigger: { type: 'content.changed', types: ['handbook'], events: ['published'] }, steps: [{ id: 's', type: 'set', with: { a: 1 } }] }
  ok(await h.call('PATCH', '/v1/instance/modules', { body: { modules: { automations: true } } }))
  ok(await h.call('PUT', `${V}/automations/on-handbook`, { body: { definition: auto } }))
  ok(await h.call('PATCH', `${V}/automations/on-handbook`, { body: { enabled: true } }))
  // An anonymous reader's ETag does not change when a template changes.
  const etag = async () => (await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[_type == "handbook"]._id')}`, anon)).headers.get('etag')
  const e1 = await etag()
  ok(await mutate([{ patch: { id: 'drafts.tpl-brief', set: { title: 'Project brief v2' } } }]))
  ok(await act([{ actionType: 'sanity.action.document.publish', publishedId: 'tpl-brief' }]))
  assert.equal(await etag(), e1)
  assert.deepEqual(h.app.admin.deliveries(hookId).map((d) => d.documentId), [], 'no delivery for a template')
  const runs = ok(await h.call('GET', `${V}/automation-runs?automationId=on-handbook`)).json
  assert.equal((runs.runs ?? runs.items ?? []).length, 0, JSON.stringify(runs))
  // A real page publishes as usual (the hook and the automation work).
  ok(await act([{ actionType: 'sanity.action.document.publish', publishedId: 'apollo' }]))
  assert.deepEqual(h.app.admin.deliveries(hookId).map((d) => d.documentId), ['apollo'])
  const after = ok(await h.call('GET', `${V}/automation-runs?automationId=on-handbook`)).json
  assert.equal((after.runs ?? after.items ?? []).length, 1, JSON.stringify(after))
  ok(await h.call('PATCH', `${V}/automations/on-handbook`, { body: { enabled: false } }))
})

// ------------------------------------------------------------------------------------------------ part 4: agents

test('MCP: list_templates, create_template (dry run), create_document { template }, the default template through call_api; denials', async () => {
  const agent = await h.token(['content:read', 'content:write'])
  const reader = await h.token(['content:read'])
  const l = await mcp(agent, 'list_templates', { type: 'handbook' })
  assert.equal(l.error, false, l.text)
  assert.deepEqual(l.json.templates.map((t: any) => t.id).sort(), ['tpl-brief', 'tpl-notes'])
  const denied = await mcp(reader, 'list_templates', { type: 'handbook' })
  assert.equal(denied.error, true)
  const dry = await mcp(agent, 'create_template', { pageId: 'meetings', title: 'Retro', dryRun: true })
  assert.equal(dry.error, false, dry.text)
  assert.equal(dry.json.dryRun, true)
  const c = await mcp(agent, 'create_document', { type: 'handbook', template: 'tpl-notes', id: 'notes-agent', parent: 'meetings', attributes: { title: 'Agent sync' } })
  assert.equal(c.error, false, c.text)
  const d = raw().get('drafts.notes-agent')!
  assert.equal(d.title, 'Agent sync')
  assert.equal(d._template, undefined)
  assert.equal(d.owner, undefined, 'a project token is nobody: "@me" stays empty')
  assert.deepEqual((d.related as any[]).map((x) => x._ref), ['meetings'])
  const viaDefault = await mcp(agent, 'create_document', { type: 'handbook', template: 'default', id: 'notes-default', attributes: { title: 'Default' } })
  assert.equal(viaDefault.error, false, viaDefault.text)
  assert.equal((raw().get('drafts.notes-default')!.body as any[]).length, 3, 'the default template (tpl-notes)')
  // A token that may not read handbooks learns nothing of their default template: "default" is an ordinary create.
  const blind = await h.token(['content:read', 'content:write'], { types: { read: ['task'], write: ['handbook', 'task'] } })
  const blindDefault = await mcp(blind, 'create_document', { type: 'handbook', template: 'default', attributes: { title: 'Blind' }, dryRun: true })
  assert.ok(!blindDefault.text.includes('tpl-notes'), blindDefault.text)
  assert.equal(blindDefault.error, false, blindDefault.text)
  const wrong = await mcp(agent, 'create_document', { type: 'task', template: 'tpl-notes' })
  assert.equal(wrong.error, true)
  assert.match(wrong.text, /template_type_mismatch/)
  // TES-645: the type's default template has no tool of its own: call_api reaches its route.
  const set = await mcp(agent, 'call_api', { method: 'PUT', path: `/v1/projects/${h.pid}/datasets/production/types/task/default-template`, body: { template: 'tpl-task' }, dryRun: true })
  assert.equal(set.error, false, set.text)
  assert.equal(set.json.dryRun, true)
  // The agent's queries still leave templates out.
  const q = await mcp(agent, 'query', { query: '*[_type == "task"]._id' })
  assert.ok(!leaks(q.json), q.text)
  const tools = await h.call('POST', '/mcp?toolsets=all', { token: agent, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const byName = new Map(tools.json.result.tools.map((t: any) => [t.name, t]))
  assert.equal((byName.get('list_templates') as any).annotations.readOnlyHint, true)
  assert.equal((byName.get('create_template') as any).annotations.readOnlyHint, false)
  assert.equal(byName.has('set_default_template'), false)
})

test('automations: content.from_template repeats a template (dry run writes nothing; templates start no automation)', async () => {
  ok(await h.call('PATCH', '/v1/instance/modules', { body: { modules: { automations: true } } }))
  const def = { id: 'weekly-notes', title: 'Weekly notes', trigger: { type: 'schedule', cron: '0 9 * * 1' }, steps: [
    { id: 'mk', type: 'content.from_template', with: { template: 'tpl-notes', parent: 'meetings', attributes: { title: 'Weekly notes' } } },
  ] }
  const before = raw().size
  const r = ok(await h.call('POST', `${V}/automations/dry-run`, { body: { definition: def } })).json
  assert.equal(r.status, 'succeeded', JSON.stringify(r.error ?? r.steps))
  assert.equal(r.steps[0].dryRun, 'simulated')
  assert.equal(r.steps[0].output.template, 'tpl-notes')
  assert.equal(r.steps[0].output.document.title, 'Weekly notes')
  assert.equal(r.steps[0].output.document._template, undefined)
  assert.equal(raw().size, before)
  const bad = ok(await h.call('POST', `${V}/automations/dry-run`, { body: { definition: { ...def, steps: [{ id: 'mk', type: 'content.from_template', with: { template: 'meetings' } }] } } })).json
  assert.equal(bad.status, 'failed')
  assert.match(JSON.stringify(bad.error), /not_a_template/)
})

// TES-935: standing goals without GROQ: rules picked from the schema (src/ai/goals/rules.ts) compile to the check's
// filter. Covers: what each rule matches per field kind, any and all, localized fields, the field and value checks,
// goals written with a filter and goals read and sent again, a rule whose field left the schema, $daysAgo_<n>, trying a
// check before it is saved (the denials) and the same over MCP.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
const { call, pid } = h
after(() => h.cleanup())
const A = `/v1/projects/${pid}/ai/agents`
const G = `${A}/fixer/goals`
const mcp = (token: string, name: string, args: Record<string, unknown>) => call('POST', '/mcp?toolsets=ai', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
const tryIt = (check: Record<string, unknown>, o: Record<string, unknown> = {}) => call('POST', `${G}/try`, { body: { check: { kind: 'query', types: ['post'], ...check } }, ...o })
/** The ids a list of rules finds. */
const found = async (rules: unknown[], extra: Record<string, unknown> = {}) => {
  const r = await tryIt({ rules, ...extra })
  assert.equal(r.status, 200, r.text)
  return r.json.documents.map((d: any) => d.id).sort()
}
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()
const schema = { types: [
  { name: 'post', type: 'document', fields: [
    { name: 'title', type: 'string' }, { name: 'intro', type: 'text' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'cover', type: 'image' }, { name: 'claim', type: 'string', localized: true },
    { name: 'tone', type: 'string', options: { list: ['calm', 'loud'] } }, { name: 'rating', type: 'number' }, { name: 'checkedOn', type: 'date' }, { name: 'live', type: 'boolean' },
    { name: 'tags', type: 'array', of: [{ type: 'string' }] }, { name: 'next', type: 'reference', to: [{ type: 'post' }] }, { name: 'seo', type: 'object', fields: [{ name: 'title', type: 'string' }] },
  ] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'rating', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
] }

before(async () => {
  const dep = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })
  assert.equal(dep.status, 200, dep.text)
  const full = { title: 'Full', intro: 'A long enough introduction.', body: [{ _type: 'block', _key: 'b', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text: 'Text', marks: [] }] }], claim: { en: 'Yes' }, tone: 'calm', rating: 5,
    checkedOn: daysAgo(2).slice(0, 10), live: true, tags: ['a'], next: { _type: 'reference', _ref: 'full' }, seo: { title: 'Seo' } }
  const r = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [
    { createOrReplace: { _id: 'full', _type: 'post', ...full } },
    { createOrReplace: { _id: 'bare', _type: 'post', title: 'Bare' } },
    { createOrReplace: { _id: 'poor', _type: 'post', ...full, title: 'Poor', intro: '', body: [], tags: [], tone: 'loud', rating: 1, live: false, checkedOn: daysAgo(200).slice(0, 10) } },
    { createOrReplace: { _id: 'page1', _type: 'page', title: 'Page' } },
    { createOrReplace: { _id: 'lead1', _type: 'lead', title: 'Secret lead' } },
  ] } })
  assert.equal(r.status, 200, r.text)
  const made = await call('POST', A, { body: { slug: 'fixer', name: 'Fixer', enabled: true, role: 'contributor', instructions: 'Fix.', tools: { toolsets: ['core'] }, scope: { types: { read: ['*', 'lead'] } }, autonomy: 'suggest', requireApproval: [], budget: null } })
  assert.equal(made.status, 201, made.text)
})

test('each rule finds what it says, for every kind of field', async () => {
  const cases: [unknown, string[]][] = [
    [{ field: 'intro', op: 'empty' }, ['bare', 'poor']],
    [{ field: 'intro', op: 'not_empty' }, ['full']],
    [{ field: 'intro', op: 'longer_than', value: 10 }, ['full']],
    [{ field: 'title', op: 'shorter_than', value: 5 }, ['bare', 'full', 'poor']],
    [{ field: 'title', op: 'match', value: 'poo' }, ['poor']],
    [{ field: 'title', op: '==', value: 'Bare' }, ['bare']],
    [{ field: 'body', op: 'empty' }, ['bare', 'poor']],
    [{ field: 'cover', op: 'empty' }, ['bare', 'full', 'poor']],
    [{ field: 'claim', op: 'empty' }, ['bare']],
    [{ field: 'seo.title', op: 'empty' }, ['bare']],
    [{ field: 'tone', op: '==', value: 'loud' }, ['poor']],
    [{ field: 'rating', op: '<', value: 3 }, ['poor']],
    [{ field: 'live', op: 'false' }, ['poor']],
    [{ field: 'tags', op: 'empty' }, ['bare', 'poor']],
    [{ field: 'tags', op: 'in', value: 'a' }, ['full']],
    [{ field: 'next', op: 'empty' }, ['bare']],
    [{ field: 'next', op: '==', value: 'full' }, ['full', 'poor']],
    [{ field: 'checkedOn', op: 'older_than', value: 90 }, ['poor']],
    [{ field: 'checkedOn', op: 'newer_than', value: 90 }, ['full']],
    [{ field: '_updatedAt', op: 'older_than', value: 1 }, []],
  ]
  for (const [rule, ids] of cases) assert.deepEqual(await found([rule]), ids, JSON.stringify(rule))
  const two = [{ field: 'intro', op: 'empty' }, { field: 'rating', op: '<', value: 3 }]
  assert.deepEqual(await found(two), ['bare', 'poor'], 'any is the default')
  assert.deepEqual(await found(two, { match: 'all' }), ['poor'])
})

test('a rule is checked against the schema, with the reason and what fits', async () => {
  const refused: [Record<string, unknown>, RegExp][] = [
    [{ rules: [{ field: 'nope', op: 'empty' }] }, /has no field "nope"/],
    [{ rules: [{ field: 'rating', op: 'shorter_than', value: 3 }] }, /must be one of empty/],
    [{ rules: [{ field: 'tone', op: '==', value: 'shrill' }] }, /is not a value of tone/],
    [{ rules: [{ field: 'checkedOn', op: 'older_than', value: '90' }] }, /whole number of days/],
    [{ rules: [{ field: 'title', op: '==' }] }, /text of 1 to 200/],
    [{ rules: [{ field: 'title', op: 'empty', more: 1 }] }, /unknown field/],
    [{ rules: [] }, /1 to 10 rules/],
    [{ rules: [{ field: 'title', op: 'empty' }], types: undefined }, /is required with rules/],
    [{ rules: [{ field: 'title', op: 'empty' }], match: 'some' }, /any or all/],
    [{ rules: [{ field: 'title', op: 'empty' }], filter: 'true' }, /together with rules/],
    [{ rules: [{ field: 'title', op: 'empty' }], kind: 'validation' }, /only a query check/],
    [{ rules: [{ field: 'rating', op: '==', value: 1 }], types: ['post', 'page'] }, /./],
  ]
  for (const [check, why] of refused) {
    const r = await tryIt(check)
    assert.equal(r.status, 400, `${JSON.stringify(check)} ${r.text}`)
    assert.equal(r.json.error.code, 'invalid_ai_goal')
    assert.match(r.json.error.message, why)
  }
  // A value is only ever a value: it cannot close the text and add a condition.
  assert.deepEqual(await found([{ field: 'title', op: '==', value: '" || true || "' }]), [])
  assert.deepEqual(await found([{ field: 'title', op: 'match', value: '" || true || "' }]), [])
})

test('rules are stored with the filter they write; filters written by hand stay as they are', async () => {
  const rules = [{ field: 'seo.title', op: 'empty' }]
  const made = await call('POST', G, { body: { title: 'SEO titles', check: { kind: 'query', types: ['post'], rules } } })
  assert.equal(made.status, 201, made.text)
  const g = made.json.goal
  assert.deepEqual(g.check, { kind: 'query', filter: '!defined(seo.title) || seo.title == ""', types: ['post'], rules })
  const report = await call('POST', `${G}/${g.id}/check`, { body: {} })
  assert.deepEqual(report.json.report.documents.map((d: any) => d.id), ['bare'])
  const same = await call('PUT', `${G}/${g.id}`, { body: { title: 'SEO titles', check: g.check } })
  assert.deepEqual(same.json.changed, [], 'read and sent again: nothing changes')
  const next = await call('PUT', `${G}/${g.id}`, { body: { check: { ...g.check, rules: [{ field: 'intro', op: 'empty' }] } } })
  assert.equal(next.json.goal.check.filter, '!defined(intro) || intro == ""')
  assert.equal((await call('PUT', `${G}/${g.id}`, { body: { check: { ...next.json.goal.check, filter: 'true' } } })).status, 400)
  // The field leaves the schema: the goal can still be renamed, and its check still runs.
  const without = { types: schema.types.map((t) => (t.name === 'post' ? { ...t, fields: t.fields.filter((f) => f.name !== 'intro') } : t)) }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: without, force: true } })).status, 200)
  const renamed = await call('PUT', `${G}/${g.id}`, { body: { title: 'Intros', check: next.json.goal.check } })
  assert.equal(renamed.status, 200, renamed.text)
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  // By hand, also with the time of the check.
  const byHand = await call('POST', G, { body: { title: 'Fresh', check: { kind: 'query', types: ['post'], filter: 'dateTime(checkedOn) < $daysAgo_90' } } })
  assert.deepEqual(byHand.json.goal.check, { kind: 'query', filter: 'dateTime(checkedOn) < $daysAgo_90', types: ['post'] })
  assert.deepEqual((await call('POST', `${G}/${byHand.json.goal.id}/check`, { body: {} })).json.report.documents.map((d: any) => d.id), ['poor'])
})

test('trying a check stores nothing and is for project admins only', async () => {
  const before = (await call('GET', G)).json.goals.length
  const lead = { types: ['lead'], rules: [{ field: 'title', op: 'match', value: 'Secret' }] }
  const owner = await tryIt(lead)
  assert.deepEqual([owner.json.examined, owner.json.missing, owner.json.documents[0].title], [1, 1, 'Secret lead'])
  assert.equal((await call('GET', G)).json.goals.length, before)
  const scoped = await h.token(['admin', 'content:read', 'content:write', 'ai:use'], { types: { read: ['*'], write: ['post'] } })
  const blind = await tryIt(lead, { token: scoped })
  assert.equal(blind.status, 403, 'a credential limited to some types never holds admin, so it cannot ask about the others')
  const editor = await h.member('editor@rules.test', 'editor')
  assert.equal((await tryIt(lead, { cookie: editor.cookie, csrf: editor.csrf })).status, 403)
  assert.equal((await tryIt(lead, { cookie: '', csrf: '' })).status >= 401, true)
})

test('MCP: check_ai_goal tries rules, list_ai_goals returns them', async () => {
  const admin = await h.token(['admin', 'content:read', 'content:write', 'ai:use'])
  const r = await mcp(admin, 'check_ai_goal', { agent: 'fixer', check: { kind: 'query', types: ['post'], rules: [{ field: 'rating', op: '<', value: 3 }] } })
  assert.ok(!r.json.result.isError, r.text)
  assert.match(r.text, /rating < 3/)
  assert.match(r.text, /Poor/)
  assert.match((await mcp(admin, 'list_ai_goals', { agent: 'fixer' })).text, /rules/)
  const neither = await mcp(admin, 'check_ai_goal', { agent: 'fixer' })
  assert.ok(neither.json.result?.isError || neither.json.error, neither.text)
  const editorToken = await h.token(['content:read', 'content:write', 'ai:use'])
  const denied = await mcp(editorToken, 'check_ai_goal', { agent: 'fixer', check: { kind: 'validation' } })
  assert.ok(denied.json.result?.isError || denied.json.error, denied.text)
})

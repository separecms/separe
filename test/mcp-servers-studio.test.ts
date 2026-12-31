// TES-1012: the form of an MCP server in the Studio (admin/src/lib/mcp-servers.ts): what it saves passes the server's own
// check and comes back as the same form, the examples are valid and careful, and the words cover every tool.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { studioModule } from './studio-modules.ts'
import { offeredTools, SERVER_TOOL_GROUPS, SERVER_TOOL_NAMES } from '../src/mcp-servers/tool-names.ts'
import { readDefinition, SERVER_LIMITS } from '../src/mcp-servers/model.ts'

type Any = any
const m = await studioModule('lib/mcp-servers')
const { agentClientSetup, connectionSnippets } = await studioModule('lib/agent')
const schema = { types: [
  { name: 'page', title: 'Page', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }] },
  { name: 'home', title: 'Home', type: 'document', singleton: true, fields: [{ name: 'title', type: 'string' }] },
  { name: 'memo', title: 'Memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
  { name: 'contact', title: 'Contact', type: 'document', visibility: 'private', form: {}, fields: [{ name: 'email', type: 'string' }] },
  { name: 'seo', type: 'object', fields: [] },
] }
const project = { schema, dataset: 'production', locales: [{ id: 'en' }, { id: 'de' }], defaultLocale: 'en', canReadType: () => true, canWriteType: () => true }
const save = (d: Any) => m.inputOf(d, SERVER_TOOL_GROUPS)
const problems = (d: Any, unfinished: string[] = []) => Object.keys(m.draftProblems(d, schema, new Set(unfinished), SERVER_LIMITS, ['en', 'de']))

test('every example is a definition the server takes, comes back as the same form, and never shows a form', () => {
  for (const id of ['website', 'support', 'writer', 'translator']) {
    const d = m.presetDraft(id, project)
    assert.deepEqual(problems(d), [], id)
    const s = save(d)
    assert.deepEqual(readDefinition(s.definition), s.definition, id)
    assert.deepEqual(save(m.draftOf(s, SERVER_TOOL_GROUPS)), s, id)
    assert.ok(!s.definition.types.contact && !s.definition.privateFields, id)
    assert.ok(s.title.length <= SERVER_LIMITS.title && s.instructions.length <= SERVER_LIMITS.instructions)
  }
  const { website, support, translator } = Object.fromEntries(['website', 'support', 'translator'].map((id) => [id, save(m.presetDraft(id, project)).definition])) as Any
  assert.equal(website.access, 'read'); assert.equal(website.perspective, 'published'); assert.ok(!website.types.memo)
  assert.equal(support.types.memo.private, true)
  assert.deepEqual(translator.types, { page: { write: true, filter: null, private: false } }); assert.deepEqual(translator.locales, ['de'])
  const reader = { ...project, canReadType: (t: string) => t === 'page', canWriteType: () => false }
  assert.deepEqual(Object.keys(m.presetDraft('support', reader).types), ['page'], 'never more than the person has')
  assert.deepEqual(m.presetsFor(reader).filter((x: Any) => x.off).map((x: Any) => x.id), ['writer', 'translator'])
  assert.ok(m.presetsFor({ ...project, locales: [{ id: 'en' }] }).find((x: Any) => x.id === 'translator').off)
})

test('an empty form and what cannot work are said at their field', () => {
  const d = m.presetDraft(null, project)
  assert.deepEqual(problems(d), ['title', 'types'])
  const page = { ...d, title: 'x', types: { page: { write: false, filter: null, private: false } } }
  assert.deepEqual(problems(page), [])
  assert.deepEqual(problems(page, ['page']), ['types.page.filter'], 'a condition that is not finished never saves as "every document"')
  assert.deepEqual(problems({ ...page, types: { memo: { write: false, filter: null, private: false }, contact: m.addedType(schema.types[3]), gone: m.addedType({}) } }), ['types.memo.private', 'types.gone', 'privateFields'])
  assert.deepEqual(problems({ ...page, access: 'draft', locales: [], perMinute: '0', people: 'some' }), ['access', 'locales', 'perMinute', 'people'])
})

test('tools: a switched off one stays off, one that comes with a wider access is on, and no list means every tool', () => {
  const d = { ...m.presetDraft('website', project), without: ['query'] }
  assert.deepEqual(save(d).definition.tools, offeredTools({ access: 'read', media: 'used', tools: null }).filter((t) => t !== 'query'))
  assert.ok(save({ ...d, access: 'draft' }).definition.tools.includes('create_document'))
  assert.equal(save({ ...d, without: ['publish'] }).definition.tools, null, 'a tool its access does not have')
  for (const t of SERVER_TOOL_NAMES) assert.notEqual(m.toolWords(t), t, `${t} has words`)
  for (const g of SERVER_TOOL_GROUPS) assert.ok(m.TOOL_GROUP_WORDS[g.id], g.id)
  for (const access of ['read', 'draft', 'publish']) for (const media of ['none', 'used']) {
    assert.deepEqual(m.toolGroupsOf({ access, media }, SERVER_TOOL_GROUPS).flatMap((g: Any) => g.tools), offeredTools({ access, media, tools: null } as Any), `${access}, ${media}`)
  }
})

test('the commands of a custom server name its address, never the whole server\'s setup command', () => {
  const server = { url: 'https://cms.example.com/mcp/website-assistant-abc123', name: m.clientName('Website assistant') }
  for (const id of ['claude', 'cursor', 'codex', 'chatgpt', 'other']) {
    const text = JSON.stringify(agentClientSetup(id, 'https://cms.example.com', undefined, server))
    assert.ok(text.includes(server.url), id); assert.ok(!text.includes('separe agents mcp'), id)
  }
  assert.equal(connectionSnippets(server, '', 'tsm_x').claudeCode, `claude mcp add --transport http website-assistant ${server.url} --header "Authorization: Bearer tsm_x"`)
  assert.equal(m.clientName('知識'), 'mcp-server')
})

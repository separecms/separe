// TES-551 (M1): snapshot tests of the compiled prompt of every AI surface: the Studio assistant, AI actions, saved
// actions (field and array-item targets), the automation steps (ai.classify, ai.extract), AI translation, a plugin's
// ctx.llm and MCP (initialize.instructions, get_project_context, the instructions resource). A fake model records every
// request; nothing goes to a network. A change to a snapshot is a change to what a model receives: review the diff in
// test/snapshots/ai-prompts/ and update it with UPDATE_SNAPSHOTS=1 npm test -- test/ai-prompt-snapshots.test.ts.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { stepRunner } from '../src/automations/steps/index.ts'
import { translation } from '../src/i18n/translation/index.ts'
import type { ChatEvent, ChatRequest, LlmProvider, LlmRequest } from '../src/ai/provider.ts'
import { automations } from '../src/automations/service.ts'
import { guidance, systemOf } from './ai-prompt-fixtures.ts'
import { setInstanceModules } from '../src/modules.ts'

const DIR = resolve(import.meta.dirname, 'snapshots', 'ai-prompts')
const UPDATE = process.env.UPDATE_SNAPSHOTS === '1'

/** Compare `text` with the stored snapshot `name` (written when missing or with UPDATE_SNAPSHOTS=1). */
function snapshot(name: string, text: string) {
  const file = join(DIR, `${name}.txt`)
  const norm = normalize(text)
  if (UPDATE || !existsSync(file)) { mkdirSync(DIR, { recursive: true }); writeFileSync(file, norm); return }
  assert.equal(norm, readFileSync(file, 'utf8'), `The compiled prompt of ${name} changed. Review the diff; UPDATE_SNAPSHOTS=1 writes the new one.`)
}

let PID = ''
/** Ids, dates and versions that change on every run. */
function normalize(s: string): string {
  return `${s
    .split(PID).join('<project>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, '<uuid>')
    .replace(/\b(ins|act|agt|run|conv|thr|msg|usr|tok|prop)_[A-Za-z0-9]{6,}\b/g, '<$1>')
    .replace(/"_key": "[^"]+"/g, '"_key": "<key>"')
    .replace(/\\"_key\\": \\"[^"\\]+\\"/g, '\\"_key\\": \\"<key>\\"')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z/g, '<time>')
    .replace(/Today is [A-Z][a-z]+day, /g, "Today is <weekday>, ")
    .replace(/\d{4}-\d{2}-\d{2}/g, '<day>')
    .replace(/"version": "\d+\.\d+\.\d+"/g, '"version": "<version>"')
    .trimEnd()}\n`
}

/** One model for every surface: records requests; complete() fills each requested property, chat() answers once. */
class Recorder implements LlmProvider {
  name = 'fake'
  model = 'fake-1'
  completes: LlmRequest[] = []
  chats: ChatRequest[] = []
  async complete(req: LlmRequest) {
    this.completes.push(req)
    const props = (req.jsonSchema as { properties?: Record<string, { type?: string; enum?: string[]; items?: unknown }> }).properties ?? {}
    const output = Object.fromEntries(Object.entries(props).map(([k, s]) => [k, s.enum ? s.enum[0] : s.type === 'number' || s.type === 'integer' ? 1 : s.type === 'boolean' ? true : s.type === 'array' ? ['x'] : `AI text for ${k}`]))
    if ('translations' in props) output.translations = (JSON.parse(req.input).strings as string[]).map((x) => `[de] ${x}`)
    return { output, usage: { inputTokens: 10, outputTokens: 5 }, model: 'fake-1' }
  }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.chats.push(JSON.parse(JSON.stringify({ ...req, signal: undefined })))
    yield { type: 'text', text: 'Done.' }
    yield { type: 'done', result: { stopReason: 'end', model: 'fake-1', provider: 'fake', message: { role: 'assistant', content: 'Done.' }, usage: { inputTokens: 10, outputTokens: 2 }, raw: { stopReason: 'end_turn', usage: {} } } }
  }
}

// A plugin that calls ctx.llm.complete with its own system prompt (what AI Assets does for alt text and focal points).
const llmProbe = {
  name: 'llm-probe', version: '1.0.0',
  routes(router: any, api: any) {
    router.post('/:pid/ask', async (c: any) => {
      const ctx = api.context(c, { permission: 'content:read' })
      const r = await ctx.llm.complete({ system: 'You describe images for a content team. Answer briefly.', input: 'A red bicycle against a wall.' })
      return c.json({ text: r.text })
    })
  },
}

const h = await securityHarness({}, { plugins: [llmProbe] })
const { app, call, pid } = h
PID = pid
const fake = new Recorder()
agents(app).setProvider(fake)
after(async () => { agents(app).resetProvider(); automations(app).engine.stop(); await app.plugins.dispose(); h.cleanup() })
const A = `/v1/projects/${pid}`
const lastComplete = () => fake.completes.at(-1)!
const completeText = (r: LlmRequest) => `--- system\n${r.system}\n--- input\n${r.input}\n--- output schema\n${JSON.stringify(r.jsonSchema, null, 1)}`
let token = ''

before(async () => {
  const ok = (r: { status: number; text: string }, s = 200) => assert.equal(r.status, s, r.text)
  ok(await call('PATCH', `${A}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'de', title: 'German' }], defaultLanguage: 'en' } } }))
  const schema = { types: [
    { name: 'post', type: 'document', title: 'Post', fields: [
      { name: 'title', type: 'string', localized: true, validation: { required: true } }, { name: 'excerpt', type: 'text', localized: true },
      { name: 'body', type: 'array', localized: true, of: [{ type: 'block' }] }, { name: 'seo', type: 'object', fields: [{ name: 'metaTitle', type: 'string' }, { name: 'metaDescription', type: 'text' }] },
      { name: 'faq', type: 'array', of: [{ type: 'object', name: 'faqItem', title: 'Question', fields: [{ name: 'question', type: 'string' }, { name: 'answer', type: 'text' }] }] },
    ] },
  ] }
  ok(await call('POST', `${A}/schema/deploy`, { body: { schema } }))
  ok(await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'post-1', _type: 'post', title: { en: 'Pricing explained' }, excerpt: { en: 'How our plans work.' }, body: { en: 'Plans start at 10 EUR.' } } }] } }))
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin'], assistant: { enabled: true, name: 'Ada' } } } } as never)
  await guidance(h)
  token = await h.token(['content:read', 'content:write', 'ai:use'])
})

test('assistant: system prompt, tools and messages of a turn with an open document', async () => {
  const r = await call('POST', `/p/${pid}/v1/ai/assistant/production`, { body: { message: 'Shorten the excerpt.', documentId: 'post-1' } })
  assert.equal(r.status, 200, r.text)
  const req = fake.chats.at(-1)!
  snapshot('assistant', [`--- system\n${systemOf(req)}`, `--- tools\n${JSON.stringify(req.tools, null, 1)}`, `--- messages\n${JSON.stringify(req.messages, null, 1)}`].join('\n'))
})

test('assistant: the system prompt of a conversation that says Do it (TES-945)', async () => {
  const r = await call('POST', `/p/${pid}/v1/ai/assistant/production`, { body: { message: 'Add a taxonomy.', mode: 'do' } })
  assert.equal(r.status, 200, r.text)
  snapshot('assistant-do-it', `--- system\n${systemOf(fake.chats.at(-1)!)}`)
})

test('craft: the system prompt in a project and outside projects, and the plan tool (TES-1000)', async () => {
  setInstanceModules(app, { craft: true })
  const r = await call('POST', `/p/${pid}/v1/ai/assistant/production`, { body: { message: 'We need a blog.', surface: 'craft' } })
  assert.equal(r.status, 200, r.text)
  const req = fake.chats.at(-1)!
  snapshot('craft', [`--- system\n${systemOf(req)}`, `--- set_craft_plan\n${JSON.stringify(req.tools?.find((t) => t.name === 'set_craft_plan'), null, 1)}`].join('\n'))
  const out = await call('POST', '/v1/ai/assistant', { body: { message: 'We need a new project.', surface: 'craft' } })
  assert.equal(out.status, 200, out.text)
  // The guide is the same text in both: only what comes before it is stored twice.
  snapshot('craft-instance', `--- system\n${systemOf(fake.chats.at(-1)!).split('# How to build in Separe')[0]}`)
})

test('action: a built-in AI action (generate one field)', async () => {
  const r = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'generate', documentId: 'post-1', paths: ['seo.metaTitle'], dryRun: true } })
  assert.equal(r.status, 200, r.text)
  snapshot('action', completeText(lastComplete()))
})

test('saved action: a field target and an array-item target', async () => {
  const save = async (body: Record<string, unknown>) => {
    for (const path of ['ai/actions', 'ai/instructions']) {
      const r = await call('POST', `${A}/${path}`, { body: { visibility: 'shared', ...body } })
      if (r.status === 201) return { id: r.json.id as string, path }
    }
    throw new Error('no saved-action route')
  }
  const field = await save({ title: 'Punchy excerpt', type: 'post', path: 'excerpt', target: 'field', prompt: 'Rewrite {{field:title}} as a one-line excerpt in {{locale}}. Follow {{instruction:press-release}}.' })
  assert.equal((await call('POST', `${A}/${field.path}/${field.id}/run`, { body: { documentId: 'post-1', dryRun: true } })).status, 200)
  const one = completeText(lastComplete())
  const item = await save({ title: 'Add a question', type: 'post', path: 'faq', target: 'arrayItem', prompt: 'Add a question a buyer would ask about {{field:title}}.' })
  assert.equal((await call('POST', `${A}/${item.path}/${item.id}/run`, { body: { documentId: 'post-1', dryRun: true } })).status, 200)
  snapshot('saved-action', `${one}\n=== array item\n${completeText(lastComplete())}`)
})

test('automation steps: ai.classify and ai.extract', async () => {
  const project = app.project(pid)
  const ctx = { project, ds: app.dataset(project, 'production'), access: app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! } as never, pid) }
  const sctx = (type: string) => ({ app, ctx, run: { id: 'run-1', automationId: 'auto-1', version: 1, depth: 0, dryRun: false, attempt: 1, iteration: '' }, step: { id: 's1', type }, tag: { kind: 'automation' }, dryRun: false } as never)
  await stepRunner('ai.classify')!.run(sctx('ai.classify'), { input: 'We sell shoes online', labels: ['website', 'eshop'], instruction: 'Which kind of site is this?' })
  const classify = completeText(lastComplete())
  await stepRunner('ai.extract')!.run(sctx('ai.extract'), { input: 'ACME has 12 people', schema: { type: 'object', properties: { company: { type: 'string' } }, required: ['company'], additionalProperties: false } })
  snapshot('automation', `${classify}\n=== ai.extract\n${completeText(lastComplete())}`)
})

test('translation: the llm provider of the translation workflow', async () => {
  const project = app.project(pid)
  const access = app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! } as never, pid)
  await translation(app).provider(project, 'llm').translate!({ sourceLocale: 'en', targetLocale: 'de', segments: [{ text: 'Pricing explained', format: 'text' }], glossary: [], project: { id: pid, name: project.name }, access })
  snapshot('translation', completeText(lastComplete()))
})

test('plugin: ctx.llm.complete with the plugin\'s own system prompt', async () => {
  assert.equal((await call('PATCH', `${A}/plugins`, { body: { plugins: { 'llm-probe': true } } })).status, 200)
  const r = await call('POST', `/plugins/llm-probe/${pid}/ask`, { body: {} })
  assert.equal(r.status, 200, r.text)
  snapshot('plugin', completeText(lastComplete()))
})

test('mcp: initialize.instructions, get_project_context and the instructions resource', async () => {
  const rpc = async (method: string, params: Record<string, unknown> = {}) => (await call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const init = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'snap', version: '1' } })
  const ctx = await rpc('tools/call', { name: 'get_project_context', arguments: { setup: false } })
  const context = JSON.parse(ctx.result.content[0].text)
  const resources = (await rpc('resources/list')).result?.resources ?? []
  const own = resources.filter((r: { uri: string }) => r.uri.startsWith(`separe://${pid}/instructions`) || r.uri.startsWith(`separe://${pid}/skill/`))
  const read = own.length ? await rpc('resources/read', { uri: own.find((r: { uri: string }) => r.uri.endsWith('/instructions'))?.uri ?? own[0].uri }) : null
  snapshot('mcp', [`--- initialize.instructions\n${init.result.instructions}`, `--- get_project_context (instructions)\n${JSON.stringify({ agentInstructions: context.agentInstructions, instructions: context.instructions }, null, 1)}`,
    `--- resources\n${JSON.stringify(own.map((r: { uri: string; name: string }) => ({ uri: r.uri, name: r.name })), null, 1)}`, `--- instructions resource\n${read?.result?.contents?.[0]?.text ?? '(none)'}`].join('\n'))
})

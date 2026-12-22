// WS-T (TES-246): translation workflow. Glossary, the two providers (TES-520: AI with a mock LLM, the agent provider
// over MCP), bulk jobs with review, permissions and private types. TES-517: translation memory and XLIFF are gone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { translation } from '../src/i18n/translation/index.ts'
import { unitsOf, translateUnit } from '../src/i18n/translation/segments.ts'
import { checkSegment } from '../src/i18n/translation/glossary.ts'
import { agents } from '../src/agent/index.ts'
import { SepareError } from '../src/lib/errors.ts'
import { setInstanceModules } from '../src/modules.ts'
import type { LlmRequest } from '../src/ai/provider.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
test.after(() => h.cleanup())
const { app, pid } = h
const P = `/p/${pid}/v1`
const T = `/v1/projects/${pid}/translation`
const svc = translation(app)
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? JSON.stringify(r.json)
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { error: !!r.json.result?.isError, json, text }
}
const doc = (id: string) => app.content.getDocuments(app.dataset(app.project(pid), 'production'), [id])[0] as any

// The AI provider's model: a mock LLM that prefixes each string with the target language; records its calls.
const calls: { system: string; strings: string[] }[] = []
/** Requests of agent actions (run_agent_action), which send the content model and an instruction, not a list of strings. */
const actionCalls: LlmRequest[] = []
let llmError: SepareError | null = null
const mockLlm = {
  name: 'mock', model: 'mock-translator',
  async complete(req: LlmRequest) {
    if (llmError) throw llmError
    if (!req.input.startsWith('{')) {
      actionCalls.push(req)
      const props = (req.jsonSchema as { properties?: Record<string, unknown> } | undefined)?.properties ?? {}
      return { output: Object.fromEntries(Object.keys(props).map((k) => [k, 'Vitajte v Separe.'])), model: 'mock-translator', provider: 'mock' }
    }
    const strings = (JSON.parse(req.input) as { strings: string[] }).strings
    const tl = / to ([\w-]+)\. /.exec(req.system)![1]
    calls.push({ system: req.system, strings })
    return { output: { translations: strings.map((t) => `[${tl}] ${t}`) }, model: 'mock-translator', provider: 'mock' }
  },
}
agents(app).setProvider(mockLlm)
test.after(() => agents(app).resetProvider())

await h.call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovenčina' }, { id: 'de', title: 'Deutsch' }], defaultLanguage: 'en' } } })
const schema = await h.call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', i18n: 'document', fields: [
    { name: 'title', type: 'string' }, { name: 'slug', type: 'slug', options: { source: 'title' } },
    { name: 'body', type: 'array', of: [{ type: 'block' }] },
    { name: 'tags', type: 'array', of: [{ type: 'string' }], options: { translate: 'copy' } },
    { name: 'internal', type: 'string', options: { translate: 'ignore' } },
  ] },
  { name: 'page', type: 'document', fields: [
    { name: 'title', type: 'string', localized: true },
    { name: 'intro', type: 'text', localized: true },
    { name: 'code', type: 'string', localized: true, options: { translate: 'copy' } },
    { name: 'sections', type: 'array', of: [{ type: 'object', name: 'hero', fields: [{ name: 'heading', type: 'string', localized: true }, { name: 'size', type: 'number' }] }] },
  ] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'message', type: 'string', localized: true }] },
] } } })
assert.equal(schema.status, 200, schema.text)
const created = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { create: { _id: 'hello', _type: 'post', _lang: 'en', title: 'Hello Separe', slug: { current: 'hello' }, tags: ['a'], internal: 'keep me',
    body: [{ _type: 'block', _key: 'b1', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's1', text: 'Plain words.', marks: [] }] },
      { _type: 'block', _key: 'b2', style: 'h2', markDefs: [{ _key: 'l1', _type: 'link', href: 'https://x.test' }], children: [{ _type: 'span', _key: 's2', text: 'Bold', marks: ['strong'] }, { _type: 'span', _key: 's3', text: ' and link', marks: ['l1'] }] }] } },
  { create: { _id: 'home', _type: 'page', title: { en: 'Home' }, intro: { en: 'Welcome to Separe.' }, code: { en: 'X1' }, sections: [{ _type: 'hero', _key: 'h1', heading: { en: 'Fast sites' }, size: 2 }] } },
  { create: { _id: 'lead1', _type: 'lead', message: { en: 'Secret customer message' } } },
] } })
assert.equal(created.status, 200, created.text)
assert.equal((await h.call('PATCH', `/v1/projects/${pid}/ai`, { body: { enabled: true } })).status, 200) // the AI provider needs AI on in the project
await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'hello' }, { actionType: 'sanity.action.document.publish', publishedId: 'home' }] } })

// ------------------------------------------------------------------------------------------------ units, glossary

test('units: document and field mode skip non-translatable, copy and ignore fields', () => {
  const s = app.schemas.get(pid)
  const post = unitsOf({ doc: doc('hello'), type: s.get('post')!, schema: s, mode: 'document', sourceLocale: 'en', targetLocale: 'sk' })
  assert.deepEqual(post.map((u) => u.id), ['title', 'body'])
  assert.deepEqual(post[1].segments.map((x) => [x.id, x.text, x.format]), [['body/[_key=="b1"]', 'Plain words.', 'text'], ['body/[_key=="b2"]', '**Bold**[ and link](https://x.test)', 'markdown']])
  const page = unitsOf({ doc: doc('home'), type: s.get('page')!, schema: s, mode: 'field', sourceLocale: 'en', targetLocale: 'sk' })
  assert.deepEqual(page.map((u) => u.id), ['title', 'intro', 'sections[_key=="h1"].heading'])
  const v = translateUnit(post[1], (x) => x.text.toUpperCase()) as any[]
  assert.equal(v[0].children[0].text, 'PLAIN WORDS.')
  assert.equal(v[1].style, 'h2')
  assert.equal(v[1]._key, 'b2')
  assert.deepEqual(v[1].children.map((c: any) => c.marks.length ? 'm' : '-'), ['m', 'm'])
  assert.equal(translateUnit(post[1], () => undefined), undefined)
})

test('glossary checks', () => {
  const terms = [{ term: 'Separe', doNotTranslate: true, caseSensitive: true }, { term: 'page', translation: 'stránka', doNotTranslate: false, caseSensitive: false }]
  assert.deepEqual(checkSegment('Separe page', 'Tesera stránka', terms).map((i) => i.code), ['glossary_untranslatable_changed'])
  assert.deepEqual(checkSegment('Pages page', 'Separe strana', terms).map((i) => i.code), ['glossary_term_missing'])
  assert.deepEqual(checkSegment('A homepage', 'Domov', terms), []) // word boundaries
  // TES-742: whole words as written; an inflected form is reported, and the message says what it looked for.
  const level = [{ term: 'support level', translation: 'stupeň podpory', doNotTranslate: false, caseSensitive: false }]
  assert.deepEqual(checkSegment('The support level', 'Ten stupeň podpory', level), [])
  const [declined] = checkSegment('At this support level', 'Na tomto stupni podpory', level)
  assert.equal(declined.code, 'glossary_term_missing')
  assert.match(declined.message, /does not contain "stupeň podpory" as whole words/)
  assert.match(declined.message, /inflected form is reported/)
})

// ------------------------------------------------------------------------------------------------ settings, glossary API

test('settings: two providers (AI, agent); the default is AI when the project can use it; only admins change settings', async () => {
  const editor = await h.token(['content:read', 'content:write'])
  assert.equal((await h.call('PATCH', `${T}/settings`, { token: editor, body: { defaultProvider: 'agent' } })).status, 403)
  const get = await h.call('GET', `${T}/settings`, { token: editor })
  assert.equal(get.status, 200)
  assert.deepEqual(get.json.providers.map((p: any) => [p.name, p.ready]), [['llm', true], ['agent', true]])
  assert.equal(get.json.defaultProvider, 'llm') // nothing chosen: AI, because the project has AI on and the server has a model
  assert.equal(get.json.deepl, undefined)
  // Without AI in the project (or without a model) the default is the agent.
  await h.call('PATCH', `/v1/projects/${pid}/ai`, { body: { enabled: false } })
  const off = await h.call('GET', `${T}/settings`)
  assert.equal(off.json.defaultProvider, 'agent')
  assert.match(off.json.providers[0].reason, /not allowed to use the server's models/)
  await h.call('PATCH', `/v1/projects/${pid}/ai`, { body: { enabled: true } })
  agents(app).setProvider(null)
  assert.equal((await h.call('GET', `${T}/settings`)).json.defaultProvider, 'agent')
  agents(app).setProvider(mockLlm)
  // An explicit choice wins; null goes back to the automatic one; a dry run saves nothing.
  const put = await h.call('PATCH', `${T}/settings`, { body: { defaultProvider: 'agent' } })
  assert.equal(put.status, 200, put.text)
  assert.equal(put.json.defaultProvider, 'agent')
  assert.equal((await h.call('PATCH', `${T}/settings`, { body: { defaultProvider: null, dryRun: true } })).json.defaultProvider, 'agent')
  assert.equal((await h.call('PATCH', `${T}/settings`, { body: { defaultProvider: null } })).json.defaultProvider, 'llm')
  assert.equal((await h.call('PATCH', `${T}/settings`, { body: { defaultProvider: 'nope' } })).json.error.code, 'unknown_provider')
  // DeepL is gone: the provider and its key are refused with a hint.
  assert.equal((await h.call('PATCH', `${T}/settings`, { body: { defaultProvider: 'deepl' } })).json.error.code, 'unknown_provider')
  const key = await h.call('PATCH', `${T}/settings`, { body: { deeplKey: 'abc:fx' } })
  assert.equal(key.status, 400)
  assert.match(key.json.error.hint, /defaultProvider/)
  assert.equal((await h.call('POST', `${T}/jobs`, { body: { type: 'post', provider: 'deepl', dryRun: true } })).json.error.code, 'unknown_provider')
})

test('glossary CRUD with validation', async () => {
  const dnt = await h.call('POST', `${T}/glossary`, { body: { term: 'Separe', doNotTranslate: true, caseSensitive: true } })
  assert.equal(dnt.status, 201, dnt.text)
  const term = await h.call('POST', `${T}/glossary`, { body: { term: 'Welcome', translations: { sk: 'Vitajte', de: 'Willkommen' } } })
  assert.equal(term.status, 201)
  assert.equal((await h.call('POST', `${T}/glossary`, { body: { term: 'Welcome', translations: { sk: 'x' } } })).json.error.code, 'glossary_term_exists')
  assert.equal((await h.call('POST', `${T}/glossary`, { body: { term: 'Empty' } })).json.error.code, 'glossary_empty')
  assert.equal((await h.call('POST', `${T}/glossary`, { body: { term: 'X', translations: { xx: 'y' } } })).json.error.code, 'unknown_locale')
  const up = await h.call('PUT', `${T}/glossary/${term.json.entry.id}`, { body: { note: 'greeting' } })
  assert.equal(up.json.entry.note, 'greeting')
  assert.equal(up.json.entry.translations.sk, 'Vitajte')
  const reader = await h.token(['content:read'])
  assert.equal((await h.call('POST', `${T}/glossary`, { token: reader, body: { term: 'Y', doNotTranslate: true } })).status, 403)
  assert.equal((await h.call('GET', `${T}/glossary`, { token: reader })).json.entries.length, 2)
})

test('TES-517: the core AI translate action follows the glossary of the target language (while the module is on)', async () => {
  const act = async (to: string[]) => {
    actionCalls.length = 0
    const r = await h.call('POST', `${P}/agent/action/production`, { body: { action: 'translate', documentId: 'home', paths: ['intro'], from: 'en', to, dryRun: true } })
    assert.equal(r.status, 200, r.text)
    assert.equal(actionCalls.length, 1)
    return actionCalls[0].input
  }
  const sk = await act(['sk'])
  assert.match(sk, /Glossary: Never translate: Separe\. Use these translations: Welcome → Vitajte\./)
  assert.doesNotMatch(sk, /Willkommen/)
  const both = await act(['sk', 'de'])
  assert.match(both, /Glossary for sk: .*Welcome → Vitajte/)
  assert.match(both, /Glossary for de: .*Welcome → Willkommen/)
  setInstanceModules(app, { translation: false })
  try {
    assert.doesNotMatch(await act(['sk']), /Glossary|Vitajte/)
  } finally { setInstanceModules(app, { translation: null }) }
})

// ------------------------------------------------------------------------------------------------ AI jobs

test('AI job: document-level translations as drafts, glossary in the prompt, review queue', async () => {
  const dry = await h.call('POST', `${T}/jobs`, { body: { type: 'post', targetLocales: ['sk'], dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.items, 1)
  assert.equal(dry.json.estimate.segments, 3)
  assert.equal(calls.length, 0)
  const job = await h.call('POST', `${T}/jobs`, { body: { type: 'post', targetLocales: ['sk', 'de'] } })
  assert.equal(job.status, 201, job.text)
  await svc.idle()
  const done = await h.call('GET', `${T}/jobs/${job.json.id}`)
  assert.equal(done.json.status, 'review', JSON.stringify(done.json))
  assert.equal(done.json.counts.translated, 2)
  assert.equal(done.json.progress.percent, 100)
  const sk = doc('drafts.hello--sk')
  assert.equal(sk._lang, 'sk')
  assert.equal(sk._translationOf, 'hello')
  assert.equal(sk.title, '[sk] Hello Separe')
  assert.equal(sk.body[1].style, 'h2')
  assert.match(JSON.stringify(sk.body[1]), /link/)
  assert.deepEqual(sk.tags, ['a'])
  assert.equal(sk.internal, undefined) // options.translate: 'ignore'
  assert.equal(doc('hello--sk'), null) // not published
  // The glossary is part of every prompt (the do-not-translate term); the AI log records the calls as "translate".
  assert.ok(calls.length >= 2)
  assert.ok(calls.every((c) => /Never translate: Separe/.test(c.system)), calls[0].system)
  const logged = app.admin.db.prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE project_id = ? AND feature = 'translate' AND status = 'ok'").get(pid) as { n: number }
  assert.ok(logged.n >= 2)
  // Review queue + agent review queue mirror
  const review = await h.call('GET', `${T}/review`)
  assert.equal(review.json.items.length, 2)
  const proposals = await h.call('GET', `/v1/projects/${pid}/tasks?kind=draft_review`)
  if (proposals.status === 200) assert.match(proposals.text, /hello--sk/)
  // A second job for the same text asks the AI again (there is no translation memory).
  calls.length = 0
  await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'hello2', _type: 'post', _lang: 'en', title: 'Hello Separe' } }] } })
  const again = await h.call('POST', `${T}/jobs`, { body: { ids: ['hello2'], targetLocales: ['sk'] } })
  assert.equal(again.status, 201, again.text)
  await svc.idle()
  assert.equal(calls.length, 1)
  const it = (await h.call('GET', `${T}/jobs/${again.json.id}`)).json.items[0]
  assert.equal(it.fromMemory, undefined)
  assert.equal(doc('drafts.hello2--sk').title, '[sk] Hello Separe')
  // Nothing left to translate
  assert.equal((await h.call('POST', `${T}/jobs`, { body: { type: 'post', targetLocales: ['sk'] } })).json.error.code, 'nothing_to_translate')
})

test('field-level job: only missing localized values, copy fields skipped; accept keeps the draft, publish is its own decision, reject reverts', async () => {
  const job = await h.call('POST', `${T}/jobs`, { body: { type: 'page', targetLocales: ['sk', 'de'], provider: 'llm' } })
  assert.equal(job.status, 201, job.text)
  await svc.idle()
  const d = doc('drafts.home')
  assert.equal(d.title.sk, '[sk] Home')
  assert.equal(d.intro.de, '[de] Welcome to Separe.')
  assert.equal(d.sections[0].heading.sk, '[sk] Fast sites')
  assert.equal(d.sections[0].size, 2)
  assert.deepEqual(d.code, { en: 'X1' })
  const items = (await h.call('GET', `${T}/jobs/${job.json.id}`)).json.items
  const deItem = items.find((i: any) => i.targetLocale === 'de')
  // Glossary check: "Welcome" should be "Willkommen" in German
  assert.ok(deItem.issues.some((i: any) => i.code === 'glossary_term_missing' && i.term === 'Welcome'))
  // Reject sk: the localized values written by the job are reverted (draft stays for de)
  const writer = await h.token(['content:read', 'content:write'])
  assert.equal((await h.call('POST', `${T}/review`, { token: writer, body: { decision: 'accept', items: [{ jobId: job.json.id }] } })).status, 403)
  const rej = await h.call('POST', `${T}/review`, { token: writer, body: { decision: 'reject', items: [{ jobId: job.json.id, documentId: 'home', locale: 'sk' }] } })
  assert.equal(rej.status, 200, rej.text)
  assert.equal(rej.json.results[0].outcome, 'rejected')
  assert.equal(doc('drafts.home').title.sk, undefined)
  assert.equal(doc('drafts.home').intro.de, '[de] Welcome to Separe.')
  const dry = await h.call('POST', `${T}/review`, { body: { decision: 'accept', items: [{ jobId: job.json.id }], dryRun: true } })
  assert.equal(dry.json.results[0].outcome, 'would_accept')
  const acc = await h.call('POST', `${T}/review`, { body: { decision: 'accept', items: [{ jobId: job.json.id }] } })
  assert.equal(acc.json.summary.ok, 1, acc.text)
  assert.equal(acc.json.results[0].outcome, 'accepted')
  // TES-936: accepting publishes nothing; the job is done and its item says that the draft is still there.
  assert.equal(doc('home').intro.de, undefined)
  assert.equal(doc('drafts.home').intro.de, '[de] Welcome to Separe.')
  const after = (await h.call('GET', `${T}/jobs/${job.json.id}`)).json
  assert.equal(after.status, 'done')
  assert.equal(after.items.find((i: any) => i.targetLocale === 'de').draft, true)
  // Publishing an accepted translation: named, with content:publish; the whole job only means what waits for review.
  const ref = { jobId: job.json.id, documentId: 'home', locale: 'de' }
  assert.equal((await h.call('POST', `${T}/review`, { token: writer, body: { decision: 'publish', items: [ref] } })).status, 403)
  assert.equal((await h.call('POST', `${T}/review`, { body: { decision: 'publish', items: [{ jobId: job.json.id }] } })).json.results.length, 0)
  assert.equal((await h.call('POST', `${T}/review`, { body: { decision: 'publish', items: [ref], dryRun: true } })).json.results[0].outcome, 'would_publish')
  assert.equal(doc('home').intro.de, undefined)
  const pub = await h.call('POST', `${T}/review`, { body: { decision: 'publish', items: [ref] } })
  assert.equal(pub.json.results[0].outcome, 'published', pub.text)
  assert.equal(doc('home').intro.de, '[de] Welcome to Separe.')
  assert.equal((await h.call('POST', `${T}/review`, { body: { decision: 'publish', items: [ref] } })).json.results[0].error.code, 'item_not_in_review')
  assert.equal((await h.call('GET', `${T}/jobs/${job.json.id}`)).json.status, 'done')
})

test('publishing a translation elsewhere accepts it', async () => {
  const pub = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'hello--sk', patch: { set: { title: 'Ahoj Separe', slug: { _type: 'slug', current: 'ahoj' } } } }, { actionType: 'sanity.action.document.publish', publishedId: 'hello--sk' }] } })
  assert.equal(pub.status, 200, pub.text)
  const items = (await h.call('GET', `${T}/review`)).json.items
  assert.ok(!items.some((i: any) => i.targetId === 'hello--sk'))
})

// ------------------------------------------------------------------------------------------------ agent provider over MCP

test('agent provider: the job waits for an MCP agent; pending work, submit, review queue', async () => {
  const agent = await h.token(['content:read', 'content:write'])
  const start = await mcp(agent, 'start_translation_job', { ids: ['hello2'], toLangs: ['de'], provider: 'agent' })
  assert.equal(start.error, false, start.text)
  await svc.idle()
  assert.equal((await mcp(agent, 'list_translation_jobs', { id: start.json.id })).json.status, 'waiting')
  const work = await mcp(agent, 'get_translation_work', {})
  assert.equal(work.json.items.length, 1, work.text)
  const item = work.json.items[0]
  assert.equal(item.targetLocale, 'de')
  assert.match(item.instructions, /Never translate: Separe/)
  const incomplete = await mcp(agent, 'submit_translations', { jobId: item.jobId, documentId: item.documentId, lang: 'de', translations: {} })
  assert.equal(incomplete.error, true)
  assert.match(incomplete.text, /translation_incomplete/)
  const translations = Object.fromEntries(item.segments.map((s: any) => [s.id, `DE ${s.text}`]))
  const sub = await mcp(agent, 'submit_translations', { jobId: item.jobId, documentId: item.documentId, lang: 'de', translations })
  assert.equal(sub.error, false, sub.text)
  assert.equal(doc('drafts.hello2--de').title, 'DE Hello Separe')
  assert.equal(sub.json.job.status, 'review')
  const q = await mcp(agent, 'list_translation_reviews', {})
  assert.ok(q.json.items.some((i: any) => i.targetId === 'hello2--de'))
  assert.match((await mcp(agent, 'list_tasks', { kind: ['draft_review'] })).text, /hello2--de/)
  // The agent can neither accept its own work nor publish it; rejecting needs a dry run or plain call.
  assert.equal((await mcp(agent, 'review_translation', { decision: 'publish', items: [{ jobId: item.jobId }] })).error, true)
  assert.equal((await mcp(agent, 'review_translation', { decision: 'accept', items: [{ jobId: item.jobId }] })).error, true)
  const rej = await mcp(agent, 'review_translation', { decision: 'reject', items: [{ jobId: item.jobId }] })
  assert.equal(rej.json.results[0].outcome, 'rejected', rej.text)
  assert.equal(doc('drafts.hello2--de'), null)
})

test('TES-936: a person who may not publish accepts; two languages in one draft are decided apart and published together', async () => {
  const role = await h.call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'writer-only', title: 'Writer', permissions: ['content:read', 'content:write'] } })
  assert.ok(role.status < 300, role.text)
  const { cookie: session, csrf } = await h.member('editor-tr@example.com', 'writer-only')
  const start = await h.call('POST', `${T}/jobs`, { body: { ids: ['home'], targetLocales: ['sk', 'de'], provider: 'llm', scope: 'all' } })
  assert.equal(start.status, 201, start.text)
  await svc.idle()
  const open = () => app.store.load(app.dataset(app.project(pid), 'production')).has('drafts.home')
  assert.ok(open())
  const waits = async () => (await h.call('GET', `/v1/projects/${pid}/tasks?kind=draft_review`)).text.includes('review:production:home')
  assert.ok(await waits())
  const one = await h.call('POST', `${T}/review`, { cookie: session, csrf, body: { decision: 'accept', items: [{ jobId: start.json.id, documentId: 'home', locale: 'sk' }] } })
  assert.equal(one.json?.results?.[0]?.outcome, 'accepted', one.text)
  assert.ok(await waits(), 'German still waits in the same draft')
  assert.equal((await h.call('POST', `${T}/review`, { cookie: session, csrf, body: { decision: 'publish', items: [{ jobId: start.json.id }] } })).status, 403)
  const all = await h.call('POST', `${T}/review`, { body: { decision: 'publish', items: ['sk', 'de'].map((locale) => ({ jobId: start.json.id, documentId: 'home', locale })) } })
  assert.deepEqual(all.json.results.map((r: any) => r.outcome), ['published', 'published'], all.text)
  assert.ok(!open())
  assert.ok(!(await waits()))
})

test('cancel stops a waiting job; resume requeues it', async () => {
  const start = await h.call('POST', `${T}/jobs`, { body: { ids: ['hello2'], targetLocales: ['de'], provider: 'agent' } })
  await svc.idle()
  const c = await h.call('POST', `${T}/jobs/${start.json.id}/cancel`)
  assert.equal(c.status, 200, c.text)
  assert.equal(c.json.status, 'cancelled')
  assert.equal(c.json.counts.cancelled, 1)
  assert.equal((await h.call('POST', `${T}/jobs/${start.json.id}/cancel`)).json.error.code, 'job_finished')
  const r = await h.call('POST', `${T}/jobs/${start.json.id}/resume`)
  assert.equal(r.json.requeued, 1, r.text)
  await svc.idle()
  assert.equal((await h.call('GET', `${T}/jobs/${start.json.id}`)).json.status, 'waiting')
  await h.call('POST', `${T}/jobs/${start.json.id}/cancel`)
})

// ------------------------------------------------------------------------------------------------ permissions and private types

test('denials: read-only principals cannot start jobs; private types stay hidden', async () => {
  const reader = await h.token(['content:read'])
  assert.equal((await h.call('POST', `${T}/jobs`, { token: reader, body: { type: 'post' } })).status, 403)
  assert.equal((await h.call('POST', `${T}/jobs/x/submit`, { token: reader, body: {} })).status, 403)
  assert.equal((await mcp(reader, 'start_translation_job', { type: 'post', dryRun: true })).error, true)
  // Private type: a token whose types.read does not name it does not see it (by type or by id).
  const writer = await h.token(['content:read', 'content:write'])
  assert.equal((await h.call('POST', `${T}/jobs`, { token: writer, body: { type: 'lead', dryRun: true } })).status, 404)
  const byId = await h.call('POST', `${T}/jobs`, { token: writer, body: { ids: ['lead1', 'home'], targetLocales: ['de'], scope: 'all', provider: 'agent', dryRun: true } })
  assert.equal(byId.status, 200, byId.text)
  assert.doesNotMatch(byId.text, /Secret customer message/)
  assert.deepEqual(byId.json.skipped, [{ id: 'lead1', reason: 'not_found' }])
  // A token without ai:use gets the agent as its default (it may not use the project's AI); asking for AI says why not.
  assert.equal((await h.call('POST', `${T}/jobs`, { token: writer, body: { type: 'page', targetLocales: ['de'], scope: 'all', dryRun: true } })).json.provider, 'agent')
  const noAi = await h.call('POST', `${T}/jobs`, { token: writer, body: { type: 'page', targetLocales: ['de'], scope: 'all', provider: 'llm', dryRun: true } })
  assert.equal(noAi.json.error.code, 'mt_not_configured', noAi.text)
  assert.match(noAi.json.error.hint, /agent provider/)
  // The session owner can translate the private type.
  const own = await h.call('POST', `${T}/jobs`, { body: { type: 'lead', targetLocales: ['sk'] } })
  assert.equal(own.status, 201, own.text)
  await svc.idle()
  assert.equal(doc('drafts.lead1').message.sk, '[sk] Secret customer message')
  // Jobs of another project's principal: 404, never data
  const other = await h.call('POST', '/v1/projects', { body: { name: 'Other' } })
  if (other.status === 201) {
    const otherToken = await h.token(['content:read', 'content:write'], {}, other.json.project?.id ?? other.json.id)
    assert.equal((await h.call('GET', `${T}/jobs/${own.json.id}`, { token: otherToken })).status, 404) // TES-743
  }
  // Settings tool needs admin
  assert.equal((await mcp(writer, 'update_settings', { section: 'translation', value: { defaultProvider: 'agent' } })).error, true)
})

test('AI errors: a budget refusal stops the job; without a model the AI provider is not ready', async () => {
  await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p4', _type: 'post', _lang: 'en', title: 'Quota' } }, { create: { _id: 'p5', _type: 'post', _lang: 'en', title: 'More' } }] } })
  llmError = new SepareError(402, 'ai_budget_exceeded', 'The AI budget of this project is used up')
  try {
    const job = await h.call('POST', `${T}/jobs`, { body: { ids: ['p4', 'p5'], targetLocales: ['de'], provider: 'llm' } })
    await svc.idle()
    const j = (await h.call('GET', `${T}/jobs/${job.json.id}`)).json
    assert.equal(j.status, 'failed')
    assert.match(j.error, /ai_budget_exceeded/)
    assert.equal(j.counts.failed + j.counts.cancelled, 2)
  } finally { llmError = null }
  // A model that answers with the wrong number of strings fails the item, not the whole job.
  const short = { ...mockLlm, async complete() { return { output: { translations: [] }, model: 'mock-translator', provider: 'mock' } } }
  agents(app).setProvider(short)
  try {
    const job = await h.call('POST', `${T}/jobs`, { body: { ids: ['p4'], targetLocales: ['de'], provider: 'llm' } })
    await svc.idle()
    const j = (await h.call('GET', `${T}/jobs/${job.json.id}`)).json
    assert.match(j.items[0].error, /mt_provider_error/)
  } finally { agents(app).setProvider(mockLlm) }
  agents(app).setProvider(null)
  try {
    const r = await h.call('POST', `${T}/jobs`, { body: { ids: ['p4'], provider: 'llm' } })
    assert.equal(r.json.error.code, 'mt_not_configured')
    assert.match(r.json.error.hint, /Server admin › AI/)
  } finally { agents(app).setProvider(mockLlm) }
})

test('MCP tools are annotated and in policy groups', async () => {
  const admin = await h.token(['admin'])
  const r = await h.call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const names = ['list_translation_jobs', 'start_translation_job', 'get_translation_work', 'submit_translations', 'review_translation', 'list_translation_reviews']
  const tools = r.json.result.tools.filter((t: any) => names.includes(t.name))
  assert.equal(tools.length, names.length)
  // TES-517: translation memory and XLIFF are gone, over MCP and HTTP.
  for (const gone of ['export_translations', 'import_translations', 'search_translation_memory', 'add_translation_memory', 'rebuild_translation_memory', 'delete_translation_memory']) assert.ok(!r.json.result.tools.some((t: any) => t.name === gone), gone)
  for (const [m, path] of [['POST', 'export'], ['POST', 'import'], ['GET', 'memory'], ['POST', 'memory/lookup']] as const) assert.equal((await h.call(m, `${T}/${path}`, { body: m === 'POST' ? {} : undefined })).status, 404, path)
  for (const t of tools) for (const k of ['readOnlyHint', 'destructiveHint', 'idempotentHint']) assert.equal(typeof t.annotations[k], 'boolean', `${t.name}.${k}`)
  assert.equal(tools.find((t: any) => t.name === 'review_translation').annotations.destructiveHint, true)
  // 0.121: the glossary and cancelling a job are call_api routes (the tools only forwarded to them); a DELETE needs confirm.
  for (const gone of ['list_glossary_terms', 'upsert_glossary_term', 'delete_glossary_term', 'cancel_translation_job']) assert.ok(!r.json.result.tools.some((t: any) => t.name === gone), gone)
  const del = await mcp(admin, 'call_api', { method: 'DELETE', path: `${T}/glossary/nope` })
  assert.match(del.text, /confirmation_required/)
  // An unknown job says where the ids are.
  const unknown = await mcp(admin, 'review_translation', { items: [{ jobId: 'tj_nope' }], decision: 'reject', dryRun: true })
  assert.match(unknown.text, /list_translation_jobs/)
})

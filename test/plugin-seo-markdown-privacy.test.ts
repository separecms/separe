// What a website hands to AI agents as Markdown is public, whoever asks the CMS for it. The website reads with its own
// token, and that token may see more than a visitor: the public outputs of AI visibility (Markdown pages, llms.txt,
// llms-full.txt, the JSON-LD of a page) hold only what an anonymous visitor may read, for every caller.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const next = (await import('../plugins/seo/next.js' as string)) as any
const dir = mkdtempSync(join(tmpdir(), 'separe-md-privacy-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-md'
await app.plugins.register(['builtin:seo'])
const http = createHttpApp(app)
after(() => { rmSync(dir, { recursive: true, force: true }) })

let cookie = '', csrf = '', pid = ''
const tokens: Record<string, string> = {}
async function call(method: string, path: string, opts: { body?: unknown; token?: string; as?: 'owner'; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (opts.as === 'owner') { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, text, headers: res.headers }
}
const block = (text: string) => ({ _type: 'block', _key: text.slice(0, 6).replace(/\W/g, '') || 'k', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text, marks: [] }] })
const slug = (current: string) => ({ _type: 'slug', current })
const publish = (id: string, attributes: Record<string, unknown>) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes }, { actionType: 'sanity.action.document.publish', publishedId: id }]

const text = { type: 'array', of: [{ type: 'block' }] }
const SCHEMA = { types: [
  { name: 'article', type: 'document', perDocumentVisibility: true, fields: [
    { name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'summary', type: 'text' }, { name: 'publishedAt', type: 'datetime' },
    { name: 'author', type: 'reference', to: [{ type: 'person' }], allowPrivateRef: true }, { name: 'body', ...text }, { name: 'faq', type: 'geoFaq' },
    { name: 'editorNotes', ...text, visibility: 'private' }, { name: 'privateFaq', type: 'geoFaq', visibility: 'private' }, { name: 'isAccessibleForFree', type: 'boolean' },
  ] },
  { name: 'person', type: 'document', visibility: 'private', fields: [{ name: 'name', type: 'string' }, { name: 'jobTitle', type: 'string' }] },
] }

/** Every value here is private; none may be in an answer. */
const SECRETS = ['SECRET-NOTE', 'SECRET-QUESTION', 'SECRET-ANSWER', 'SECRET-PERSON', 'SECRET-JOB', 'SECRET-PAGE', 'SECRET-DRAFT']
const clean = (what: string, body: string) => { for (const s of SECRETS) assert.ok(!body.includes(s), `${what} leaks ${s}:\n${body}`) }

test('setup: private fields, a private author, a private page, a draft and a paid article', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-md', email: 'owner@md.test', password: 'password1234', projectName: 'Paper' } })
  assert.equal(s.status, 201, s.text)
  csrf = s.json.csrfToken; pid = s.json.project.id
  const ok = async (r: Promise<{ status: number; text: string }>) => { const x = await r; assert.equal(x.status, 200, x.text) }
  await ok(call('POST', `/v1/projects/${pid}/schema/deploy`, { as: 'owner', body: { schema: SCHEMA } }))
  await ok(call('PUT', `/v1/projects/${pid}/sites`, { as: 'owner', body: { sites: [{ id: 'main', name: 'Paper', url: 'https://paper.test' }] } }))
  await ok(call('PATCH', `/v1/projects/${pid}/i18n`, { as: 'owner', body: { i18n: { languages: [{ id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }], defaultLanguage: 'en',
    routing: { strategy: 'prefix-except-default', trailingSlash: 'never' }, permalinks: { article: { pattern: '/news/{slug}' } } } } }))
  app.plugins.configure(pid, 'seo', { options: { llmsFull: true, authorTypes: ['person'] } })
  app.admin.createDataset(pid, 'closed', 'private')
  for (const ds of ['production', 'closed']) await ok(call('POST', `/p/${pid}/v1/data/actions/${ds}`, { as: 'owner', body: { actions: [
    ...publish('mole', { _type: 'person', name: 'SECRET-PERSON', jobTitle: 'SECRET-JOB' }),
    ...publish('open', { _type: 'article', title: 'Open article', slug: slug('open'), summary: 'For everybody.', author: { _type: 'reference', _ref: 'mole' }, body: [block('Public body.')],
      faq: { items: [{ question: 'Public question?', answer: [block('Public answer.')] }] },
      editorNotes: [block('SECRET-NOTE about the source.')], privateFaq: { items: [{ question: 'SECRET-QUESTION?', answer: [block('SECRET-ANSWER.')] }] } }),
    ...publish('inside', { _type: 'article', _visibility: 'private', title: 'SECRET-PAGE', slug: slug('inside'), body: [block('SECRET-PAGE body.')] }),
    ...publish('paid', { _type: 'article', title: 'Paid article', slug: slug('paid'), summary: 'The teaser.', isAccessibleForFree: false, body: [block('PAID-BODY')], faq: { items: [{ question: 'PAID-QUESTION?', answer: [block('PAID-ANSWER')] }] } }),
    { actionType: 'sanity.action.document.create', publishedId: 'later', attributes: { _type: 'article', title: 'SECRET-DRAFT', slug: slug('later'), body: [block('SECRET-DRAFT body.')] } },
  ] } }))
  tokens.read = app.admin.createToken({ projectId: pid, label: 'site', permissions: ['content:read'] }).secret
  tokens.strong = app.admin.createToken({ projectId: pid, label: 'strong', permissions: ['content:read', 'content:private-fields', 'content:write', 'admin'] }).secret
  // The strong token does see them through the content API: the test would prove nothing otherwise.
  const q = await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_id in ["open", "mole", "inside"]]')}`, { token: tokens.strong })
  for (const x of ['SECRET-NOTE', 'SECRET-PERSON', 'SECRET-PAGE']) assert.ok(q.text.includes(x), `${x} is readable with the strong token`)
})

for (const dataset of ['production', 'closed']) test(`public outputs hold nothing private for any caller (${dataset})`, async () => {
  const callers: [string, { token?: string; as?: 'owner' }][] = [...(dataset === 'production' ? [['anonymous', {}] as [string, object]] : []), ['read token', { token: tokens.read }], ['strong token', { token: tokens.strong }], ['owner session', { as: 'owner' }]]
  const at = (path: string, who: object) => call('GET', `/plugins/seo/${pid}/${path}${path.includes('?') ? '&' : '?'}dataset=${dataset}`, who)
  for (const [who, auth] of callers) {
    const page = await at('md?path=/news/open', auth)
    assert.equal(page.status, 200, page.text)
    assert.match(page.text, /Public body\./)
    assert.match(page.text, /Public answer\./)
    clean(`Markdown for ${who}`, page.text)
    for (const path of ['llms.txt', 'llms-full.txt', 'jsonld?path=/news/open', 'meta?path=/news/open', 'llms-preview']) {
      if (path === 'llms-preview' && who === 'anonymous') continue
      const r = await at(path, auth)
      assert.equal(r.status, 200, `${path}: ${r.text}`)
      clean(`${path} for ${who}`, r.text)
    }
    // A private page, a draft and the private author have no Markdown, by path or by id; the refusal names nothing.
    for (const ref of ['path=/news/inside', 'path=/news/later', 'id=inside', 'id=later', 'id=drafts.later', 'id=mole']) {
      const r = await at(`md?${ref}`, auth)
      assert.equal(r.status, 404, `${ref} for ${who}: ${r.text}`)
      clean(`${ref} for ${who}`, r.text)
    }
  }
})

test('a paid article: the title and the summary, never the paid text', async () => {
  for (const auth of [{}, { token: tokens.strong }]) {
    const r = await call('GET', `/plugins/seo/${pid}/md?path=/news/paid`, auth)
    assert.equal(r.status, 200, r.text)
    assert.match(r.text, /# Paid article\n\n> The teaser\./)
    assert.match(r.text, /^isAccessibleForFree: false$/m)
    assert.ok(!r.text.includes('PAID-'), r.text)
    const full = await call('GET', `/plugins/seo/${pid}/llms-full.txt`, auth)
    assert.match(full.text, /# Paid article/)
    assert.ok(!full.text.includes('PAID-'), full.text)
  }
})

test('through the website: no private page, draft or private field, with the strongest token', async () => {
  const seo = next.createSeo({ apiHost: 'http://cms.test', projectId: pid, token: tokens.strong, maxRetries: 0, fetch: async (url: string, init: any = {}) => http.request(url, { method: 'GET', headers: init.headers }) })
  const agent = { headers: { accept: 'text/markdown, text/html, */*' } }
  const open = await (await seo.negotiateMarkdown(new Request('https://paper.test/news/open', agent))).text()
  assert.match(open, /Public body\./)
  clean('negotiated Markdown', open)
  for (const path of ['/news/inside', '/news/later']) {
    assert.equal(await seo.negotiateMarkdown(new Request(`https://paper.test${path}`, agent)), null, path)
    const twin = await seo.markdown(new Request(`https://paper.test/page-md?path=${path}.md`))
    assert.equal(twin.status, 404)
    clean(path, await twin.text())
  }
  // What a visitor adds to the address never reaches the CMS: only the path does.
  const asked = await seo.markdown(new Request('https://paper.test/page-md?path=/news/nope&id=open&perspective=drafts&dataset=closed'))
  assert.equal(asked.status, 404)
})

test('ctx.content.query with visibility "public" narrows a caller and never widens one', () => {
  const project = app.project(pid)!, ds = app.admin.dataset(pid, 'closed')!
  const as = (principal: unknown) => ({ project, ds, access: app.identity.access(principal as never, pid) })
  const ids = (ctx: any) => (app.content.query(ctx, '*[_type in ["article", "person"]]._id', {}, 'published', { visibility: 'public' }).result as string[]).sort()
  const token = (extra: object) => ({ kind: 'token', token: app.admin.createToken({ projectId: pid, label: 't', permissions: ['content:read', 'content:private-fields'], ...extra } as never).token })
  assert.deepEqual(ids(as(token({}))), ['open', 'paid'], 'no private type, no private document')
  assert.deepEqual(ids(as(token({ types: { read: ['person'], write: null } }))), [], 'a type outside the scope of the token stays out')
  assert.throws(() => ids(as({ kind: 'anonymous' })), 'a private dataset stays closed to anonymous readers')
})

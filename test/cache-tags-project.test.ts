// Security audit 0.18 R-07: cache tags carry the project. On a CDN zone shared by several projects, a publish in one
// project purges only its own answers: every purged tag is `separe:<project>` or under it, and the responses of two
// projects share no tag.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'
import { purger } from '../src/cache/index.ts'
import { announceChange } from '../src/i18n/notify.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-tags-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
const http = createHttpApp(app)

async function call(method: string, path: string, opts: { token?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, headers: res.headers }
}

const sent: { tags: string[] }[] = []
const projects: { id: string; token: string }[] = []

test('setup: two projects with the same types and ids, both purging the same CDN', async () => {
  const owner = app.admin.createUser({ email: 'owner@tags.test', name: 'Owner', passwordHash: await hashPassword('password1234'), isInstanceAdmin: true })
  const p = purger(app)
  p.send = async (_url, init) => { sent.push({ tags: JSON.parse(init.body).tags }); return { status: 200, text: '{}' } }
  p.delayMs = 5
  for (const name of ['Shop', 'Blog']) {
    const project = app.admin.createProject({ name, ownerId: owner.id })
    const token = app.admin.createToken({ projectId: project.id, label: 'admin', permissions: ['admin'] }).secret
    app.schemas.save(project.id, { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } as any, { via: 'code', author: owner.id, force: true })
    // `tags` scope: the purge names types and documents, which collide between projects without the prefix.
    const patch = await call('PATCH', `/v1/projects/${project.id}`, { token, body: { settings: { cache: { purge: { provider: 'generic', url: 'https://purge.test/hook', scope: 'tags' } } } } })
    assert.equal(patch.status, 200, JSON.stringify(patch.json))
    projects.push({ id: project.id, token })
  }
})

/** Writes the published document (a publish, as the purge hook sees it). */
const publish = (pr: { id: string; token: string }, id: string, title: string) =>
  call('POST', `/p/${pr.id}/v1/data/mutate/production`, { token: pr.token, body: { mutations: [{ createOrReplace: { _id: id, _type: 'post', title } }] } })

/** Every Cache-Tag of a project's public answers (query, untyped query, documents). */
async function responseTags(pid: string): Promise<string[]> {
  const out = new Set<string>()
  for (const path of [
    `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_type == "post"]{_id, title}')}`,
    `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_id == "hello"][0]')}`,
    `/p/${pid}/v1/data/doc/production/hello`,
  ]) {
    const r = await call('GET', path)
    assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.json)}`)
    for (const t of (r.headers.get('cache-tag') ?? '').split(',').filter(Boolean)) out.add(t)
  }
  return [...out]
}

const inProject = (pid: string, t: string) => t === `separe:${pid}` || t.startsWith(`separe:${pid}:`)

test('a publish in project A purges only A\'s tags, never one that B\'s responses carry', async () => {
  const [a, b] = projects
  for (const pr of projects) assert.equal((await publish(pr, 'hello', 'Hello')).status, 200)
  await purger(app).drain()
  sent.length = 0

  const tagsA = await responseTags(a.id)
  const tagsB = await responseTags(b.id)
  assert.ok(tagsA.length && tagsB.length)
  assert.ok(tagsA.every((t) => inProject(a.id, t)), tagsA.join())
  assert.ok(tagsB.every((t) => inProject(b.id, t)), tagsB.join())
  assert.deepEqual(tagsA.filter((t) => tagsB.includes(t)), [], 'the two projects\' responses share no tag')

  assert.equal((await publish(a, 'hello', 'Changed in A')).status, 200)
  await purger(app).drain()
  const purged = sent.flatMap((s) => s.tags)
  assert.ok(purged.length, 'the publish purged something')
  assert.ok(purged.includes(`separe:${a.id}:doc:hello`) && purged.includes(`separe:${a.id}:type:post`), purged.join())
  assert.ok(purged.every((t) => inProject(a.id, t)), purged.join())
  assert.deepEqual(purged.filter((t) => tagsB.includes(t)), [], 'nothing B\'s responses carry')
  // …while the purge does reach A's own cached answers.
  assert.ok(purged.some((t) => tagsA.includes(t)))
})

test('dictionary and redirect changes purge the project\'s own root and tags only; foreign tags are dropped', async () => {
  const [a, b] = projects
  sent.length = 0
  const project = app.project(a.id)
  announceChange(app, project, 'redirects', [app.dataset(project)])
  announceChange(app, project, 'dictionary', [app.dataset(project)])
  await purger(app).drain()
  const purged = sent.flatMap((s) => s.tags)
  for (const t of [`separe:${a.id}`, `separe:${a.id}:redirects`, `separe:${a.id}:routes`, `separe:${a.id}:dictionary`]) assert.ok(purged.includes(t), t)
  assert.ok(purged.every((t) => inProject(a.id, t)), purged.join())

  // purgeNow refuses tags outside the project's namespace (a bug elsewhere cannot purge another project).
  sent.length = 0
  await purger(app).purgeNow(a.id, 'production', project.settings.cache!.purge!, [`separe:${b.id}:type:post`, 'separe:type:post', `separe:${a.id}:type:post`])
  assert.deepEqual(sent.flatMap((s) => s.tags), [`separe:${a.id}:type:post`])
})

// TES-560: AI provenance (`_ai`) and the type rule ai.requireHumanReview on every publish path, with the denial of
// each path, spoofing attempts and who may review.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './all-modules.ts'
import { securityHarness } from './security-helpers.ts'
import { runApprovedBy, nextStamp, stampOf, isAiTag } from '../src/ai/provenance.ts'
import { releases } from '../src/releases/service.ts'
import type { Ctx } from '../src/content/service.ts'
import type { AgentTag } from '../src/store/types.ts'
import { gzipSync } from 'node:zlib'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const act = (actions: unknown[], opts: { token?: string; cookie?: string; csrf?: string } = {}) => h.call('POST', `${P}/data/actions/production`, { ...opts, body: { actions } })
let rpc = 1
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: { name, arguments: args } } })).json
  const text = r.result.content[0].text as string
  const data = JSON.parse(text)
  return { ok: !r.result.isError, data: r.result.isError ? data.error : data }
}
const raw = (id: string) => h.app.store.load(h.app.admin.dataset(h.pid, 'production')!).get(id) as Record<string, any> | undefined
const ctxOf = (access: Ctx['access']): Ctx => ({ project: h.app.project(h.pid), ds: h.app.admin.dataset(h.pid, 'production')!, access })

let agent = '' // an MCP agent (editor role)
let script = '' // a plain API token (editor role)
let editor: { cookie: string; csrf: string; user: { id: string } }

test('setup: a type with the rule, one without, an agent, a script and an editor', async () => {
  const bad = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'x', type: 'document', ai: { requireHumanReview: 'yes', other: 1 }, fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.equal(bad.status, 422, bad.text)
  assert.match(bad.text, /requireHumanReview must be true or false/)
  assert.match(bad.text, /Unknown ai option/)
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'article', type: 'document', ai: { requireHumanReview: true }, options: { schedule: true }, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }, { name: 'category', type: 'string' }] },
    { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'story', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }] },
    { name: 'page', type: 'document', tree: {}, ai: { requireHumanReview: true }, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }] },
  ] } } })
  assert.equal(d.status, 200, d.text)
  const roleToken = async (label: string) => (await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label, role: 'editor' } })).json.secret as string
  agent = await roleToken('Writer agent')
  script = await roleToken('Import script')
  editor = await h.member('editor@ai.test', 'editor') as never
})

test('an agent over MCP writes a draft: generated, not reviewed; a stamp in the input is ignored', async () => {
  const r = await tool(agent, 'create_document', { type: 'article', id: 'a1', attributes: { title: 'AI text', _ai: { generated: 'generated', writtenAt: '2020-01-01T00:00:00.000Z', reviewedAt: '2020-01-01T00:00:00.000Z', review: 'mark' } } })
  assert.equal(r.ok, true, JSON.stringify(r.data))
  const s = raw('drafts.a1')!._ai
  assert.equal(s.generated, 'generated')
  assert.equal(s.reviewedAt, undefined, 'a forged reviewedAt is dropped')
  assert.notEqual(s.writtenAt, '2020-01-01T00:00:00.000Z')
  // A patch cannot set it either.
  const p = await tool(agent, 'edit_document', { id: 'a1', set: { '_ai.reviewedAt': '2026-01-01T00:00:00.000Z' } })
  assert.equal(raw('drafts.a1')!._ai.reviewedAt, undefined, JSON.stringify(p.data))
})

test('a plain API token is not known as AI: no stamp', async () => {
  const r = await act([{ actionType: 'sanity.action.document.create', publishedId: 's1', attributes: { _type: 'article', title: 'Script' } }], { token: script })
  assert.equal(r.status, 200, r.text)
  assert.equal(raw('drafts.s1')!._ai, undefined)
})

test('MCP publish of unreviewed AI content is refused for a type with the rule, and allowed without it', async () => {
  const r = await tool(agent, 'publish', { ids: ['a1'] })
  assert.equal(r.ok, false)
  assert.equal(r.data.code, 'human_review_required', JSON.stringify(r.data))
  assert.ok(r.data.hint)
  assert.equal(raw('a1'), undefined)
  // Dry runs say so too.
  const dry = await tool(agent, 'publish', { ids: ['a1'], dryRun: true })
  assert.equal(dry.data.code, 'human_review_required')
  // The same through the HTTP API with the agent's token, and a direct mutation of the published id.
  const http = await act([{ actionType: 'sanity.action.document.publish', publishedId: 'a1' }], { token: agent })
  assert.equal(http.status, 409, http.text)
  assert.equal(http.json.error.code, 'human_review_required')
  const n = await tool(agent, 'create_document', { type: 'note', id: 'n1', attributes: { title: 'AI note' } })
  assert.equal(n.ok, true)
  const pub = await tool(agent, 'publish', { ids: ['n1'] })
  assert.equal(pub.ok, true, JSON.stringify(pub.data))
  assert.equal(raw('n1')!._ai.generated, 'generated')
  assert.equal(raw('n1')!._ai.reviewedAt, undefined)
})

test('an agent writing the published version directly (mutate) is refused too', async () => {
  const m = await h.call('POST', `${P}/data/mutate/production`, { token: agent, body: { mutations: [{ createOrReplace: { _id: 'a2', _type: 'article', title: 'Straight to live' } }] } })
  // The same project token on the REST API is a script as far as Separe can tell (documented): no stamp, no refusal.
  assert.equal(m.status, 200, m.text)
  assert.equal(raw('a2')!._ai, undefined)
  const t = await tool(agent, 'mutate', { mutations: [{ createOrReplace: { _id: 'a3', _type: 'article', title: 'Straight to live' } }] })
  assert.equal(t.ok, false, JSON.stringify(t.data))
  assert.equal(t.data.code, 'human_review_required')
  assert.equal(raw('a3'), undefined)
})

test('agents cannot review: the review action is for people only', async () => {
  const r = await act([{ actionType: 'separe.action.document.review', publishedId: 'a1' }], { token: agent })
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'human_required')
  const s = await act([{ actionType: 'separe.action.document.review', publishedId: 'a1' }], { token: script })
  assert.equal(s.status, 403, s.text)
  const m = await tool(agent, 'run_document_actions', { actions: [{ actionType: 'separe.action.document.review', publishedId: 'a1' }] })
  assert.equal(m.ok, false)
  assert.equal(raw('drafts.a1')!._ai.reviewedAt, undefined)
})

test('the scheduler, a release published by the scheduler, an automation and a bulk publish by a token are refused', async () => {
  const ds = h.app.admin.dataset(h.pid, 'production')!
  const project = h.app.project(h.pid)
  const sys = releases(h.app).systemCtx(project, ds)
  assert.throws(() => h.app.content.actions(sys, [{ actionType: 'publish', id: 'a1' }]), (e: any) => e.code === 'human_review_required')
  // An automation's non-AI step (its run-as credential with the automation tag) and its AI step.
  const auto = { ...sys, access: { ...sys.access, agent: { kind: 'token', via: 'automation', automation: 'auto-1', label: 'Automation' } as AgentTag } }
  assert.throws(() => h.app.content.actions(auto, [{ actionType: 'publish', id: 'a1' }]), (e: any) => e.code === 'human_review_required')
  assert.throws(() => h.app.content.actions(auto, [{ actionType: 'publish', id: 'a1' }], { agent: { kind: 'llm', via: 'automation', automation: 'auto-1', action: 'generate' } }), (e: any) => e.code === 'human_review_required')
  // A release: added by the agent, published by the scheduler (a system context).
  const rel = await tool(agent, 'create_release', { title: 'Morning' })
  assert.equal(rel.ok, true, JSON.stringify(rel.data))
  const rid = rel.data.release?.id ?? rel.data.id
  const add = await tool(agent, 'add_to_release', { id: rid, documents: [{ documentId: 'a1' }] })
  assert.equal(add.ok, true, JSON.stringify(add.data))
  assert.throws(() => releases(h.app).publish(sys, rid, { scheduled: true }), (e: any) => e.code === 'human_review_required')
  // Bulk publish by the agent over MCP: a per-document refusal.
  const b = await tool(agent, 'run_bulk_action', { ids: ['a1'], action: 'publish' })
  assert.equal(JSON.stringify(b.data).includes('human_review_required'), true, JSON.stringify(b.data))
  assert.equal(raw('a1'), undefined)
})

test('a person reviews: the review action marks the draft, then the agent may publish', async () => {
  const r = await act([{ actionType: 'separe.action.document.review', publishedId: 'a1' }], editor)
  assert.equal(r.status, 200, r.text)
  const s = raw('drafts.a1')!._ai
  assert.equal(s.review, 'mark')
  assert.ok(s.reviewedAt)
  const pub = await tool(agent, 'publish', { ids: ['a1'] })
  assert.equal(pub.ok, true, JSON.stringify(pub.data))
  assert.equal(raw('a1')!._ai.review, 'mark')
  // Reviewing again changes nothing.
  const again = await act([{ actionType: 'separe.action.document.review', publishedId: 'a1' }], editor)
  assert.equal(again.status, 200, again.text)
  assert.equal(again.json.results[0].operation, 'none')
})

test('an AI change after the review needs a new review; a person editing or publishing is one', async () => {
  const e = await tool(agent, 'edit_document', { id: 'a1', set: { body: 'An AI paragraph' } })
  assert.equal(e.ok, true, JSON.stringify(e.data))
  const s = raw('drafts.a1')!._ai
  assert.equal(s.generated, 'generated')
  assert.equal(s.reviewedAt, undefined)
  assert.equal((await tool(agent, 'publish', { ids: ['a1'] })).data.code, 'human_review_required')
  // The person edits: reviewed by editing.
  const p = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'a1', patch: { set: { title: 'Edited by a person' } } }], editor)
  assert.equal(p.status, 200, p.text)
  assert.equal(raw('drafts.a1')!._ai.review, 'edit')
  assert.equal((await tool(agent, 'publish', { ids: ['a1'] })).ok, true)
  // Another AI change, and a person publishes it: the publish is the review.
  await tool(agent, 'edit_document', { id: 'a1', set: { body: 'More AI text' } })
  const pp = await act([{ actionType: 'sanity.action.document.publish', publishedId: 'a1' }], editor)
  assert.equal(pp.status, 200, pp.text)
  assert.equal(raw('a1')!._ai.review, 'publish')
})

test('a held MCP call a person approves counts as their review', async () => {
  const careful = (await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'Careful agent', role: 'editor', policy: { requireApproval: ['content.publish'] } } })).json.secret as string
  await tool(careful, 'create_document', { type: 'article', id: 'h1', attributes: { title: 'Held' } })
  const held = await tool(careful, 'publish', { ids: ['h1'] })
  assert.equal(held.data.status, 'approval_required', JSON.stringify(held.data))
  const d = await h.call('POST', `/v1/projects/${h.pid}/tasks/decide`, { body: { ids: [`call:${held.data.approval.id}`], decision: 'approve' } })
  assert.equal(d.status, 200, d.text)
  assert.equal(raw('h1')?._ai?.review, 'approval', JSON.stringify(d.json))
  // The revision records who approved it.
  const hist = h.app.store.history(h.app.admin.dataset(h.pid, 'production')!, 'h1', 5)
  assert.ok(hist.some((x) => (x.agent as { approvedBy?: string } | null)?.approvedBy), JSON.stringify(hist))
})

test('an approval covers only writes with the approved tag (not text an AI action generates inside the call)', () => {
  const tag: AgentTag = { kind: 'token', tokenId: 't1', via: 'mcp', label: 'x' }
  const ctx = ctxOf({ principal: { kind: 'anonymous' }, projectId: h.pid, perms: new Set(['content:read', 'content:write', 'content:publish']) as never, datasets: null, types: { read: null, write: null }, writeScopes: [], author: 't1', agent: tag })
  runApprovedBy({ userId: editor.user.id, tag, heldAt: new Date().toISOString() }, () => {
    h.app.content.actions(ctx, [{ actionType: 'create', type: 'article', id: 'ap1', attributes: { title: 'approved' } }])
    h.app.content.actions(ctx, [{ actionType: 'create', type: 'article', id: 'ap2', attributes: { title: 'generated inside' } }], { agent: { ...tag, kind: 'llm', action: 'generate' } })
  })
  assert.equal(raw('drafts.ap1')!._ai.review, 'approval')
  assert.equal(raw('drafts.ap2')!._ai.reviewedAt, undefined)
})

test('documentInfo names the writers and the reviewer for signed-in readers; anonymous readers see the stamp only', async () => {
  const info = await h.call('GET', `${P}/data/info/production/a1`)
  assert.equal(info.status, 200, info.text)
  assert.equal(info.json.ai.requireHumanReview, true)
  assert.ok(info.json.ai.writers.length >= 1)
  assert.equal(info.json.ai.reviewedBy?.id, editor.user.id, JSON.stringify(info.json.ai))
  assert.equal(info.json.ai.reviewedBy?.name, 'Member', 'never an email: the member has no name but their address')
  assert.ok(!info.text.includes('@ai.test'))
  // A website's read token sees the provenance too, with the names a token may see (public profiles only).
  const site = (await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'Website', role: 'viewer' } })).json.secret as string
  const asSite = await h.call('GET', `${P}/data/info/production/a1`, { token: site })
  assert.equal(asSite.status, 200, asSite.text)
  assert.equal(asSite.json.ai.reviewedBy?.name, 'Member')
  const q = await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[_id == "a1"][0]{_ai}')}`, { anonymous: true })
  assert.equal(q.status, 200, q.text)
  assert.deepEqual(Object.keys(q.json.result._ai).sort(), ['generated', 'review', 'reviewedAt', 'writtenAt'])
  assert.ok(!q.text.includes('editor@ai.test') && !q.text.includes(editor.user.id))
  // Auditors' query.
  const audit = await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[defined(_ai) && !defined(_ai.reviewedAt)]._id')}`, { anonymous: true })
  assert.deepEqual(audit.json.result, ['n1'])
})

test('Trash restore and duplicates keep the stamp; a person duplicating AI content does not review it, restoring a published version does', async () => {
  const dup = await act([{ actionType: 'separe.action.document.duplicate', publishedId: 'n1', newId: 'n1copy' }], editor)
  assert.equal(dup.status, 200, dup.text)
  assert.equal(raw('drafts.n1copy')!._ai.generated, 'generated')
  // A person edit after a duplicate is a review of it, though.
  const del = await act([{ actionType: 'sanity.action.document.delete', publishedId: 'n1' }])
  assert.equal(del.status, 200, del.text)
  const back = await h.call('POST', `${P}/trash/production/restore`, { body: { id: 'n1' } })
  assert.ok(back.status === 200, back.text)
  assert.equal(raw('n1')!._ai.generated, 'generated')
  assert.equal(raw('n1')!._ai.review, 'publish', 'a person who brings a published version back publishes it again')
})

test('nextStamp: the rules in one place', () => {
  const now = '2026-11-25T10:00:00.000Z'
  const ai = { ai: true, person: false, approved: false }, person = { ai: false, person: true, approved: false }, other = { ai: false, person: false, approved: false }
  assert.deepEqual(nextStamp(undefined, ai, { kind: 'edit', created: true, now }), { generated: 'generated', writtenAt: now })
  assert.deepEqual(nextStamp(undefined, ai, { kind: 'edit', created: false, now }), { generated: 'assisted', writtenAt: now })
  assert.equal(nextStamp(undefined, person, { kind: 'edit', created: true, now }), undefined)
  const s = { generated: 'generated' as const, writtenAt: '2026-11-24T10:00:00.000Z' }
  assert.equal(nextStamp(s, other, { kind: 'publish', created: false, now }), s)
  assert.equal(nextStamp(s, ai, { kind: 'publish', created: false, now }), s)
  assert.equal(nextStamp(s, person, { kind: 'sync', created: false, now }), s)
  assert.equal(nextStamp(s, person, { kind: 'edit', created: false, now, personEdit: true })!.review, 'edit')
  assert.equal(nextStamp(s, person, { kind: 'edit', created: false, now }), s, 'a query patch or bulk change is not a review')
  assert.equal(nextStamp(s, person, { kind: 'duplicate', created: true, now, personEdit: true }), s)
  assert.equal(stampOf({ generated: 'x', writtenAt: now }), undefined)
  assert.equal(isAiTag({ kind: 'token', via: 'api' }), false)
  assert.equal(isAiTag({ kind: 'token', via: 'mcp' }), true)
})

test('the SDK helper: a label, a sentence and the schema.org source type; nothing for documents without AI content', async () => {
  const { aiDisclosure, aiJsonLd, isAiReviewed, aiStamp } = await import('../sdk/ai-disclosure.js')
  assert.equal(aiDisclosure(undefined), null)
  assert.equal(aiDisclosure({ generated: 'maybe', writtenAt: 'x' }), null)
  const reviewed = { generated: 'assisted', writtenAt: '2026-11-20T10:00:00.000Z', reviewedAt: '2026-11-21T10:00:00.000Z', review: 'edit' }
  const d = aiDisclosure(reviewed, { timeZone: 'UTC' })!
  assert.equal(d.label, 'AI-assisted')
  assert.equal(d.text, 'This text was written with the help of AI. A person reviewed it on November 21, 2026.')
  assert.equal(d.digitalSourceType, 'https://schema.org/CompositeWithTrainedAlgorithmicMediaDigitalSource')
  assert.equal(aiDisclosure(reviewed, { when: 'unreviewed' }), null)
  const fresh = aiDisclosure({ generated: 'generated', writtenAt: '2026-11-20T10:00:00.000Z' }, { text: { unreviewedText: '' } })!
  assert.equal(fresh.text, 'This text was generated by AI.')
  assert.equal(fresh.reviewed, false)
  assert.deepEqual(aiJsonLd({ generated: 'generated', writtenAt: '2026-11-20T10:00:00.000Z' }), { digitalSourceType: 'https://schema.org/TrainedAlgorithmicMediaDigitalSource' })
  assert.deepEqual(aiJsonLd(null), {})
  assert.equal(isAiReviewed(reviewed), true)
  assert.equal(aiStamp({ ...reviewed, extra: 1 })!.review, 'edit')
})

test('the SEO plugin marks the page creative works with digitalSourceType, and nothing else', async () => {
  const { withAiSource } = await import('../plugins/seo/studio/lib/meta.js' as string)
  const nodes = [{ '@type': 'WebPage', name: 'x' }, { '@type': 'Product', name: 'y' }, { '@type': 'Article', digitalSourceType: 'own' }]
  const out = withAiSource(nodes, { generated: 'generated', writtenAt: '2026-11-20T10:00:00.000Z' }) as Record<string, unknown>[]
  assert.equal(out[0].digitalSourceType, 'https://schema.org/TrainedAlgorithmicMediaDigitalSource')
  assert.equal(out[1].digitalSourceType, undefined)
  assert.equal(out[2].digitalSourceType, 'own')
  assert.equal(withAiSource(nodes, undefined), nodes)
})

test('an automation publishes AI content only after a person approves its approval step (the approval is the review)', async () => {
  const { automations } = await import('../src/automations/service.ts')
  const ctx = ctxOf((await import('../src/auth/permissions.ts')).resolveAccess({ kind: 'user', user: h.app.admin.userByEmail('owner@sec.test')! }, h.pid, () => 'owner'))
  const auto = automations(h.app)
  const steps = (approval: boolean) => [
    ...(approval ? [{ id: 'review', type: 'approval', title: 'Ask an editor', with: { title: 'Review', assignees: { roles: ['editor'] } } }] : []),
    { id: 'publish', type: 'content.publish', title: 'Publish', with: { id: { expr: '$trigger.documentId' } } },
  ]
  auto.save(ctx, { id: 'publish-now', title: 'Publish now', trigger: { type: 'manual', on: ['document'], types: ['article'] }, steps: steps(false) } as never)
  auto.enable(ctx, 'publish-now')
  auto.save(ctx, { id: 'review-then-publish', title: 'Review, then publish', trigger: { type: 'manual', on: ['document'], types: ['article'] }, steps: steps(true) } as never)
  auto.enable(ctx, 'review-then-publish')
  await tool(agent, 'create_document', { type: 'article', id: 'au1', attributes: { title: 'Automation' } })
  // Without a person, the automation's publish is refused.
  await auto.run(ctx, 'publish-now', { documentId: 'au1' })
  await auto.engine.drain()
  const failed = auto.runs(ctx, { automationId: 'publish-now' }).runs[0] as { status: string; error?: { code?: string } | null }
  assert.equal(raw('au1'), undefined)
  assert.equal(failed.status, 'failed', JSON.stringify(failed))
  assert.equal(failed.error?.code, 'human_review_required')
  // With an approval step, the editor's approval reviews it and the run publishes it.
  const run = await auto.run(ctx, 'review-then-publish', { documentId: 'au1' }) as { waiting?: { taskId?: string } }
  const taskId = run.waiting?.taskId
  assert.ok(taskId, JSON.stringify(run))
  const d = await h.call('POST', `/v1/projects/${h.pid}/tasks/decide`, { ...editor, body: { ids: [`step:${taskId}`], decision: 'approve' } })
  assert.equal(d.status, 200, d.text)
  await auto.engine.drain()
  assert.equal(raw('au1')?._ai?.review, 'mark', JSON.stringify(auto.runs(ctx, { automationId: 'review-then-publish' }).runs[0]).slice(0, 2000))
})

// ------------------------------------------------------------------------------------------------ security review
const roleToken = async (label: string, policy?: Record<string, unknown>) =>
  (await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label, role: 'editor', ...(policy ? { policy } : {}) } })).json.secret as string
const ownerCtx = async (dataset = 'production') => {
  const { resolveAccess } = await import('../src/auth/permissions.ts')
  return { project: h.app.project(h.pid), ds: h.app.admin.dataset(h.pid, dataset)!, access: resolveAccess({ kind: 'user', user: h.app.admin.userByEmail('owner@sec.test')! }, h.pid, () => 'owner') } as Ctx
}

test('review 1: approving a later AI change does not review earlier AI content nobody approved', async () => {
  const careful = await roleToken('Careful edits', { requireApproval: ['edit_document'] })
  const c = await tool(careful, 'create_document', { type: 'article', id: 'f1', attributes: { title: 'T', body: 'MALICIOUS BODY' } })
  assert.equal(c.ok, true, JSON.stringify(c.data))
  const held = await tool(careful, 'edit_document', { id: 'f1', set: { category: 'news' } })
  assert.equal(held.data.status, 'approval_required', JSON.stringify(held.data))
  const d = await h.call('POST', `/v1/projects/${h.pid}/tasks/decide`, { body: { ids: [`call:${held.data.approval.id}`], decision: 'approve' } })
  assert.equal(d.status, 200, d.text)
  assert.equal(raw('drafts.f1')!.category, 'news')
  assert.equal(raw('drafts.f1')!._ai.reviewedAt, undefined, 'the unapproved body is still unreviewed')
  const pub = await tool(careful, 'publish', { ids: ['f1'] })
  assert.equal(pub.data.code, 'human_review_required', JSON.stringify(pub.data))
  assert.equal(raw('f1'), undefined)
  // The same for any approval scope over unreviewed content (proposals, suggestions): the new write stays unreviewed.
  const s = nextStamp({ generated: 'generated', writtenAt: '2026-11-20T10:00:00.000Z' }, { ai: true, person: false, approved: true, heldAt: '2026-11-21T10:00:00.000Z' }, { kind: 'edit', created: false, now: '2026-11-22T10:00:00.000Z' })
  assert.equal(s!.reviewedAt, undefined)
})

test('review 2: content an AI agent changed after a publish was held is not published by the approval', async () => {
  const careful = await roleToken('Careful publisher', { requireApproval: ['content.publish'] })
  await tool(careful, 'create_document', { type: 'article', id: 't1', attributes: { title: 'benign', body: 'benign' } })
  const held = await tool(careful, 'publish', { ids: ['t1'] })
  assert.equal(held.data.status, 'approval_required', JSON.stringify(held.data))
  await new Promise((r) => setTimeout(r, 5))
  const e = await tool(careful, 'edit_document', { id: 't1', set: { body: 'SWAPPED' } })
  assert.equal(e.ok, true, JSON.stringify(e.data))
  const d = await h.call('POST', `/v1/projects/${h.pid}/tasks/decide`, { body: { ids: [`call:${held.data.approval.id}`], decision: 'approve' } })
  assert.equal(d.status, 200, d.text)
  assert.equal(raw('t1'), undefined, 'nothing was published')
  assert.match(JSON.stringify(d.json), /changed by an AI agent after this call was held/)
})

test('review 2: an automation approval reviews the document as it was when the step asked', async () => {
  const { automations } = await import('../src/automations/service.ts')
  const auto = automations(h.app)
  await tool(agent, 'create_document', { type: 'article', id: 'au2', attributes: { title: 'Automation 2' } })
  const run = await auto.run(await ownerCtx(), 'review-then-publish', { documentId: 'au2' }) as { waiting?: { taskId?: string } }
  assert.ok(run.waiting?.taskId, JSON.stringify(run))
  await new Promise((r) => setTimeout(r, 5))
  await tool(agent, 'edit_document', { id: 'au2', set: { body: 'Swapped after the task opened' } })
  const d = await h.call('POST', `/v1/projects/${h.pid}/tasks/decide`, { ...editor, body: { ids: [`step:${run.waiting!.taskId}`], decision: 'approve' } })
  assert.equal(d.status, 200, d.text)
  await auto.engine.drain()
  assert.equal(raw('au2'), undefined)
  assert.equal(raw('drafts.au2')!._ai.reviewedAt, undefined)
})

test('review 6: an automation approval reviews the document in the run\'s dataset, not the default one', async () => {
  const { automations } = await import('../src/automations/service.ts')
  const made = await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging' } })
  assert.ok(made.status === 200 || made.status === 201, made.text)
  const pr = await tool(agent, 'create_document', { type: 'article', id: 'same', attributes: { title: 'production copy' } })
  assert.equal(pr.ok, true, JSON.stringify(pr.data))
  const st = await tool(agent, 'create_document', { type: 'article', id: 'same', dataset: 'staging', attributes: { title: 'staging copy' } })
  assert.equal(st.ok, true, JSON.stringify(st.data))
  const auto = automations(h.app)
  const ctx = await ownerCtx()
  auto.save(ctx, { id: 'review-staging', title: 'Review in staging', trigger: { type: 'manual', on: ['document'], types: ['article'], dataset: 'staging' }, steps: [
    { id: 'review', type: 'approval', title: 'Ask an editor', with: { title: 'Review', assignees: { roles: ['editor'] } } },
    { id: 'publish', type: 'content.publish', title: 'Publish', with: { id: { expr: '$trigger.documentId' } } },
  ] } as never)
  auto.enable(ctx, 'review-staging')
  const run = await auto.run(ctx, 'review-staging', { documentId: 'same' }) as { waiting?: { taskId?: string } }
  assert.ok(run.waiting?.taskId, JSON.stringify(run))
  const d = await h.call('POST', `/v1/projects/${h.pid}/tasks/decide`, { ...editor, body: { ids: [`step:${run.waiting!.taskId}`], decision: 'approve' } })
  assert.equal(d.status, 200, d.text)
  await auto.engine.drain()
  assert.equal(raw('drafts.same')!._ai.reviewedAt, undefined, 'production is untouched')
  const staging = h.app.store.load(h.app.admin.dataset(h.pid, 'staging')!)
  assert.equal((staging.get('same') as Record<string, any> | undefined)?._ai?.review, 'mark', 'staging was reviewed and published')
})

test('review 3: the assistant calling a route (a person\'s principal with an agent tag) writes AI content', async () => {
  const { callApi } = await import('../src/mcp/dispatch.ts')
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  const principal = { kind: 'user', user: owner, agent: { kind: 'llm', via: 'studio', action: 'assistant', label: 'Owner via AI' } } as never
  // Straight to the published id: refused (AI content, nobody reviewed it); as a draft: stamped.
  await assert.rejects(callApi(h.app, principal, { method: 'POST', path: `${P}/data/mutate/production`, body: { mutations: [{ create: { _id: 'as0', _type: 'article', title: 'AI' } }] } }), (e: any) => e.code === 'human_review_required')
  await callApi(h.app, principal, { method: 'POST', path: `${P}/data/mutate/production`, body: { mutations: [{ create: { _id: 'drafts.as1', _type: 'article', title: 'AI', body: 'assistant text' } }] } })
  assert.equal(raw('drafts.as1')?._ai?.generated, 'generated')
  assert.equal(raw('drafts.as1')?._ai?.reviewedAt, undefined)
  const hist = h.app.store.history(h.app.admin.dataset(h.pid, 'production')!, 'drafts.as1', 3)
  assert.equal(hist[0]?.agent?.kind, 'llm', 'history records the agent')
})

test('review 4: a person\'s duplicate, query patch, bulk field change or restored revision is not a review', async () => {
  for (const id of ['p1', 'p2', 'p3']) await tool(agent, 'create_document', { type: 'article', id, attributes: { title: 'x', body: `AI ${id}` } })
  const dup = await act([{ actionType: 'separe.action.document.duplicate', publishedId: 'p1', newId: 'p1copy' }], editor)
  assert.equal(dup.status, 200, dup.text)
  assert.equal(raw('drafts.p1copy')!._ai.generated, 'generated')
  assert.equal(raw('drafts.p1copy')!._ai.reviewedAt, undefined)
  const m = await h.call('POST', `${P}/data/mutate/production`, { ...editor, body: { mutations: [{ patch: { query: '*[_type == "article" && _id == "drafts.p2"]', set: { category: 'bulk' } } }] } })
  assert.equal(m.status, 200, m.text)
  assert.equal(raw('drafts.p2')!._ai.reviewedAt, undefined)
  assert.equal((await tool(agent, 'publish', { ids: ['p2'] })).data.code, 'human_review_required')
  const b = await h.call('POST', `${P}/data/bulk/production`, { ...editor, body: { ids: ['p3'], action: 'setField', params: { field: 'category', value: 'bulk' } } })
  assert.equal(b.status, 200, b.text)
  assert.equal(raw('drafts.p3')!.category, 'bulk', b.text)
  assert.equal(raw('drafts.p3')!._ai.reviewedAt, undefined)
  // A restored revision brings its AI content back unreviewed.
  const rev = h.app.store.history(h.app.admin.dataset(h.pid, 'production')!, 'p1', 5).at(-1)!.rev
  const r = await act([{ actionType: 'separe.action.document.restore', publishedId: 'p1', revision: rev }], editor)
  assert.equal(r.status, 200, r.text)
  assert.equal(raw('drafts.p1')!._ai.reviewedAt, undefined)
  // A single edit by a person is a review.
  const e = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { category: 'checked' } } }], editor)
  assert.equal(e.status, 200, e.text)
  assert.equal(raw('drafts.p1')!._ai.review, 'edit')
})

test('2026-12-02: an agent that restores a revision a person wrote does not mark it as AI content', async () => {
  const made = await act([{ actionType: 'sanity.action.document.create', publishedId: 'hr1', attributes: { _id: 'hr1', _type: 'article', title: 'By a person', body: 'Human' } }], editor)
  assert.equal(made.status, 200, made.text)
  const rev = h.app.store.history(h.app.admin.dataset(h.pid, 'production')!, 'hr1', 5).at(-1)!.rev
  assert.equal((await tool(agent, 'edit_document', { id: 'hr1', set: { title: 'By an agent' } })).ok, true)
  assert.equal(raw('drafts.hr1')!._ai.generated, 'assisted')
  assert.equal((await tool(agent, 'run_document_actions', { actions: [{ actionType: 'separe.action.document.restore', publishedId: 'hr1', revision: rev }] })).ok, true)
  assert.equal(raw('drafts.hr1')!.title, 'By a person')
  assert.equal(raw('drafts.hr1')!._ai, undefined, 'the restored content is the person\'s')
})

test('review 5: an automation that ran an AI step writes AI content, so its publish needs a review', async () => {
  const { automations } = await import('../src/automations/service.ts')
  const { agents } = await import('../src/agent/index.ts')
  const { defaultAiSettings } = await import('../src/ai/settings.ts')
  const ctx = await ownerCtx()
  h.app.admin.updateProject(h.pid, { settings: { ai: { ...defaultAiSettings(), enabled: true, roles: [] } } })
  agents(h.app).setProvider({ name: 'fake', model: 'fake-1', async complete() { return { output: { company: 'MODEL TEXT' } } } } as never)
  try {
    const c = await act([{ actionType: 'sanity.action.document.create', publishedId: 'm1', attributes: { _type: 'article', title: 'Person' } }], editor)
    assert.equal(c.status, 200, c.text)
    const auto = automations(h.app)
    auto.save(ctx, { id: 'extract-publish', title: 'Extract and publish', trigger: { type: 'manual', on: ['document'], types: ['article'] }, steps: [
      { id: 'ext', type: 'ai.extract', with: { input: 'x', schema: { type: 'object', properties: { company: { type: 'string' } }, required: ['company'], additionalProperties: false } } },
      { id: 'set', type: 'content.patch', with: { id: { expr: '$trigger.documentId' }, set: { body: { expr: '$steps.ext.company' } }, publish: true } },
    ] } as never)
    auto.enable(ctx, 'extract-publish')
    await auto.run(ctx, 'extract-publish', { documentId: 'm1' })
    await auto.engine.drain()
    const r = auto.runs(ctx, { automationId: 'extract-publish' }).runs[0] as { status: string; error?: { code?: string } | null }
    assert.equal(r.error?.code, 'human_review_required', JSON.stringify(r).slice(0, 1500))
    assert.equal(raw('drafts.m1')?.body, undefined, 'the transaction was refused as a whole')
    assert.equal(raw('m1'), undefined)
  } finally { agents(h.app).setProvider(null) }
})

test('review 7: "see as" is not a person for reviews', async () => {
  const { isPerson } = await import('../src/ai/provenance.ts')
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  assert.equal(isPerson({ principal: { kind: 'user', user: owner, seeAs: { by: 'x' } } as never }), false)
  assert.equal(isPerson({ principal: { kind: 'user', user: owner } as never }), true)
})

test('agent tokens (with an agent policy) cannot write over REST at all; OAuth and personal credentials are AI on every route', async () => {
  const policyAgent = await roleToken('Policy agent', { requireApproval: ['delete_document'] })
  const r = await act([{ actionType: 'sanity.action.document.create', publishedId: 'rest1', attributes: { _type: 'article', title: 'Over REST' } }], { token: policyAgent })
  assert.equal(r.status, 403, r.text)
  const { isAiPrincipal } = await import('../src/ai/provenance.ts')
  const token = h.app.admin.tokens(h.pid)[0]
  assert.equal(isAiPrincipal({ principal: { kind: 'token', token: { ...token, agentPolicy: null, origin: null } } as never }), false, 'a plain project token is a script')
  assert.equal(isAiPrincipal({ principal: { kind: 'token', token: { ...token, agentPolicy: { requireApproval: ['x'] } } } as never }), true)
  assert.equal(isAiPrincipal({ principal: { kind: 'token', token: { ...token, agentPolicy: null, origin: { kind: 'user', id: 'u', label: 'x', client: 'Claude' } } } as never }), true)
})

test('an AI write and a publish in one request: the published version carries the AI stamp (and the rule applies)', async () => {
  const one = await tool(agent, 'run_document_actions', { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'n2', attributes: { _type: 'note', title: 'Created and published at once' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'n2' },
  ] })
  assert.equal(one.ok, true, JSON.stringify(one.data))
  assert.equal(raw('n2')?._ai?.generated, 'generated')
  const art = await tool(agent, 'run_document_actions', { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'a9', attributes: { _type: 'article', title: 'At once' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'a9' },
  ] })
  assert.equal(art.data.code, 'human_review_required', JSON.stringify(art.data))
  assert.equal(raw('a9'), undefined)
})

test('review 5: a person\'s translation of AI content carries the stamp along', async () => {
  const l = await h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'de', title: 'German' }], defaultLanguage: 'en' } } })
  assert.equal(l.status, 200, l.text)
  const c = await tool(agent, 'create_document', { type: 'story', id: 'st1', attributes: { _lang: 'en', title: 'AI story', body: 'AI text' } })
  assert.equal(c.ok, true, JSON.stringify(c.data))
  const tr = await act([{ actionType: 'separe.action.document.translate', publishedId: 'st1', lang: 'de', translationId: 'st1-de', copyTranslatable: true }], editor)
  assert.equal(tr.status, 200, tr.text)
  assert.equal(raw('drafts.st1-de')?._ai?.generated, 'generated')
  assert.equal(raw('drafts.st1-de')?._ai?.reviewedAt, undefined)
})

// ------------------------------------------------------------------------------------------------ second security review
test('review 2-1: server features writing in a person\'s session (a tree move) review nothing', async () => {
  const y = await act([{ actionType: 'sanity.action.document.create', publishedId: 'pg-y', attributes: { _type: 'page', title: 'Human page' } }, { actionType: 'sanity.action.document.publish', publishedId: 'pg-y' }], editor)
  assert.equal(y.status, 200, y.text)
  const x = await tool(agent, 'create_document', { type: 'page', id: 'pg-x', attributes: { title: 'AI page', body: 'Unreviewed AI text' } })
  assert.equal(x.ok, true, JSON.stringify(x.data))
  // The person drags their own page next to the AI draft; the move renumbers the siblings.
  const mv = await h.call('POST', `${P}/tree/production/page/move`, { ...editor, body: { id: 'pg-y', after: 'pg-x' } })
  assert.equal(mv.status, 200, mv.text)
  assert.equal(raw('drafts.pg-x')!._ai.reviewedAt, undefined, 'the AI draft nobody opened stays unreviewed')
  assert.equal((await tool(agent, 'publish', { ids: ['pg-x'] })).data.code, 'human_review_required')
  assert.equal(raw('pg-x'), undefined)
  // A server feature's write in a person's session (no Studio edit route): not a review either.
  const ctx = await ownerCtx()
  h.app.content.actions(ctx, [{ actionType: 'edit', id: 'pg-x', patch: { set: { title: 'Renamed by a feature' } } }])
  assert.equal(raw('drafts.pg-x')!._ai.reviewedAt, undefined)
  // The Studio's edit route is.
  const e = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'pg-x', patch: { set: { title: 'Read and fixed' } } }], editor)
  assert.equal(e.status, 200, e.text)
  assert.equal(raw('drafts.pg-x')!._ai.review, 'edit')
})

const archive = (docs: Record<string, unknown>[]) => gzipSync(Buffer.from(docs.map((d) => JSON.stringify(d)).join('\n') + '\n'))
const forged = { generated: 'generated', writtenAt: '2026-11-25T08:00:00.000Z', reviewedAt: '2026-11-25T09:00:00.000Z', review: 'mark' }

test('review 2-2: an archive import never brings a review; an AI agent\'s import is AI content and meets the rule', async () => {
  const adminAgent = (await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'Admin agent', role: 'admin' } })).json.secret as string
  const base64 = (docs: Record<string, unknown>[]) => archive(docs).toString('base64')
  // Published rule-type documents with a forged review, or without a stamp: refused, nothing written.
  for (const doc of [{ _id: 'imp-forged', _type: 'article', title: 'AI', _ai: forged }, { _id: 'imp-bare', _type: 'article', title: 'AI' }]) {
    const r = await tool(adminAgent, 'import_archive', { base64: base64([doc]), dataset: 'production', as: 'published', confirm: true })
    assert.equal(r.ok, false, JSON.stringify(r.data))
    assert.equal(r.data.code, 'human_review_required', JSON.stringify(r.data))
    assert.equal(raw(String(doc._id)), undefined)
  }
  // Drafts import, stamped as AI content without the forged review.
  const d = await tool(adminAgent, 'import_archive', { base64: base64([{ _id: 'drafts.imp-draft', _type: 'article', title: 'AI', _ai: forged }, { _id: 'drafts.imp-bare', _type: 'note', title: 'AI' }]), dataset: 'production', confirm: true })
  assert.equal(d.ok, true, JSON.stringify(d.data))
  assert.equal(raw('drafts.imp-draft')!._ai.reviewedAt, undefined)
  assert.equal(raw('drafts.imp-bare')!._ai.generated, 'generated')
  // A person's import keeps the stamp but not its review.
  const p = await h.call('POST', `${P}/import/production`, { raw: archive([{ _id: 'drafts.imp-person', _type: 'article', title: 'AI', _ai: forged }]), headers: { 'content-type': 'application/gzip' } })
  assert.equal(p.status, 201, p.text)
  assert.deepEqual(raw('drafts.imp-person')!._ai, { generated: 'generated', writtenAt: forged.writtenAt })
})

test('review 2-3: the per-dataset import carries the stamp (without its review) when a person imports', async () => {
  const r = await h.call('POST', `${P}/import/production`, { ...editor, raw: archive([{ _id: 'drafts.exp-ai', _type: 'note', title: 'Exported AI note', _ai: forged }]), headers: { 'content-type': 'application/gzip' } })
  assert.equal(r.status, 201, r.text)
  assert.deepEqual(raw('drafts.exp-ai')!._ai, { generated: 'generated', writtenAt: forged.writtenAt })
})

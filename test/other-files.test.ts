// TES-587: Attachments (src/files/; docs/guides/images-and-media/other-files-and-privacy.md#attachments). One browser for every file outside
// the media library through the file source registry: comment attachments, form uploads, files of private documents and
// plugin sources. Every rule with its denial: files:manage (admins, custom and organization roles that grant it, never
// editors or website tokens), each source's own access check, signed URLs, ZIP limits and entry names, delete by the
// source's rule (re-checked, recorded, never by an AI agent alone), copy to the library keeping privacy, the "files of
// this person" filter, storage by source, the orphans report (conservative: references, the Trash, age) and the MCP tools.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { setTransformLimits, withTransformSlot } from '../src/media/media.ts'
import { utimesSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { definePlugin } from '../sdk/schema.js'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { privateBlobKey } from '../src/forms/signed.ts'
import { attachmentBlobKey, commentAttachments } from '../src/workspace/attachments.ts'
import { runQueuedScans, runHygiene, ORPHAN_MIN_AGE_MS } from '../src/files/orphans.ts'
import { usageOf } from '../src/organizations/usage.ts'
import { parseFileId } from '../src/files/registry.ts'
import { runInAiCall } from '../src/ai/runtime/scope.ts'
import { activityEvents } from './activity-helpers.ts'
import { otherFiles } from '../src/files/service.ts'

const vaultFiles = new Map<string, { name: string; bytes: Uint8Array }>([['contract-1', { name: 'contract.pdf', bytes: new TextEncoder().encode('%PDF-1.4 vault') }]])
const vault = definePlugin({
  name: 'vault', version: '1.0.0',
  fileSources: [{
    name: 'contracts', label: 'Signed contracts', description: 'Contracts the vault plugin keeps.', deleteRule: 'The contract is removed from the vault.',
    list: (ctx: any) => ctx.can('content:read') && ctx.dataset?.name === 'production' ? [...vaultFiles].map(([id, f]) => ({ id, name: f.name, mimeType: 'application/pdf', size: f.bytes.byteLength, createdAt: '2026-11-01T10:00:00Z', uploadedBy: 'not-a-user', subjects: ['Ana@Example.com'] })) : [],
    read: (_ctx: any, id: string) => vaultFiles.get(id)?.bytes ?? null,
    delete: (_ctx: any, ids: string[]) => ids.filter((id) => vaultFiles.delete(id)),
  }],
} as any)

const h = await securityHarness({}, { plugins: [vault] })
test.after(() => h.cleanup())
const { app, call, pid } = h
const P = `/p/${pid}/v1`
const V = `/v1/projects/${pid}`
const F = `${V}/files`
type Member = Awaited<ReturnType<typeof h.member>>
const as = (m: Member) => ({ cookie: m.cookie, csrf: m.csrf })
const path = (url: string) => url.replace('http://cms.test', '')
const png = async (w = 64, hgt = 40) => new Uint8Array(await sharp({ create: { width: w, height: hgt, channels: 3, background: '#2b3fd8' } }).png().toBuffer())
const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.4\n% ${text}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`)
const events = (action: string) => activityEvents(app, { projectId: pid, action }) as any[]
let n = 0
const rpc = async (token: string, method: string, params?: unknown, toolsets = 'media') => (await call('POST', `/mcp?toolsets=${toolsets}`, { token, body: { jsonrpc: '2.0', id: ++n, method, ...(params ? { params } : {}) } })).json
const tool = async (token: string, name: string, args: unknown = {}) => {
  const r = (await rpc(token, 'tools/call', { name, arguments: args })).result
  return { isError: !!r?.isError, out: r?.structuredContent ?? JSON.parse(r?.content?.[0]?.text ?? 'null') }
}

const SCHEMA = { types: [
  { name: 'page', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] },
  { name: 'post', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] },
  { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'scan', type: 'file' }] },
  { name: 'application', type: 'document', title: 'Job applications', visibility: 'private', fields: [
    { name: 'name', type: 'string', validation: { required: true } },
    { name: 'email', type: 'email', validation: { required: true } },
    { name: 'cv', type: 'file' },
  ], form: { enabled: true, maxFileMb: 1, accept: 'application/pdf', maxFiles: 1 } },
] }

let editor: Member, manager: Member, orgManager: Member
let editorToken = '', managerToken = '', readToken = ''
let shotId = '', pendingId = '', formFileId = '', memoFileId = '', unusedFileId = '', applicationId = ''

test('setup: two comment files (one never sent), a form upload, a private document file and an unused private file', async () => {
  assert.equal((await call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  setInstanceModules(app, onlyModules(['workspace.comments', 'forms']), { replace: true })
  await call('PATCH', '/v1/instance/plugins', { body: { plugins: { vault: true } } })
  await call('PATCH', `${V}/plugins`, { body: { plugins: { vault: true } } })
  editor = await h.member('edith@files.test', 'editor')
  const role = await call('POST', `${V}/roles`, { body: { name: 'File keeper', permissions: ['content:read', 'content:private-fields', 'files:manage', 'assets:write'], types: { read: null, write: null } } })
  assert.equal(role.status, 201, role.text)
  manager = await h.member('mira@files.test', role.json.role.id)
  editorToken = await h.token(['content:read', 'content:write', 'assets:write'])
  managerToken = await h.token(['content:read', 'files:manage', 'assets:write'], { types: { read: null, write: null } })
  readToken = await h.token(['content:read'])
  const m = await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.p1', _type: 'page', title: 'Onboarding' } }] } })
  assert.equal(m.status, 200, m.text)
  // Comment attachments: a sent one and a pending one, both by the editor.
  const up = async (name: string) => (await call('POST', `${P}/comments/production/attachments?documentId=p1&filename=${name}`, { ...as(editor), raw: (await png()) as never, headers: { 'content-type': 'application/octet-stream' } })).json.attachment.id as string
  shotId = await up('screenshot.png')
  pendingId = await up('never-sent.png')
  const c = await call('POST', `${P}/comments/production`, { ...as(editor), body: { documentId: 'p1', body: '', attachments: [shotId] } })
  assert.equal(c.status, 201, c.text)
  // A form upload by a website visitor, named to try a path traversal in a ZIP.
  const fd = new FormData()
  fd.set('name', 'Ana Novak'); fd.set('email', 'ana@example.com')
  fd.set('cv', new File([pdf('Ana CV') as BlobPart], '../../etc/ana-cv.pdf', { type: 'application/pdf' }))
  const sub = await call('POST', `${P}/forms/production/application`, { anonymous: true, raw: fd as never, headers: { 'x-forwarded-for': '203.0.113.9' } })
  assert.equal(sub.status, 201, sub.text)
  applicationId = sub.json.id
  formFileId = (app.store.load(app.dataset(app.project(pid), 'production')).get(applicationId)!.cv as any).asset._ref
  // A private document's file, and a private file nothing uses.
  const memo = await call('POST', `${P}/assets/files/production?filename=memo-scan.pdf&private=true`, { raw: pdf('memo') as never, headers: { 'content-type': 'application/pdf' } })
  assert.equal(memo.status, 201, memo.text)
  memoFileId = memo.json.document._id
  assert.equal((await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'memo-1', _type: 'memo', title: 'Board memo', scan: { _type: 'file', asset: { _type: 'reference', _ref: memoFileId } } } }] } })).status, 200)
  const loose = await call('POST', `${P}/assets/files/production?filename=loose.pdf&private=true`, { raw: pdf('loose') as never, headers: { 'content-type': 'application/pdf' } })
  unusedFileId = loose.json.document._id
})

test('list: every source in one list, with states, where used, people labels and signed URLs', async () => {
  const r = await call('GET', F)
  assert.equal(r.status, 200, r.text)
  const ids = r.json.files.map((f: any) => f.id)
  for (const id of [`comments:production:${shotId}`, `comments:production:${pendingId}`, `forms:production:${formFileId}`, `private:production:${memoFileId}`, `private:production:${unusedFileId}`, 'vault.contracts:production:contract-1']) assert.ok(ids.includes(id), id)
  const by = (id: string) => r.json.files.find((f: any) => f.id === id)
  const shot = by(`comments:production:${shotId}`)
  assert.equal(shot.state, 'live')
  assert.deepEqual([shot.uploadedBy.kind, shot.uploadedBy.id], ['user', editor.user.id])
  assert.ok(!/@/.test(JSON.stringify(r.json.files.map((f: any) => f.uploadedBy))), 'uploaders never carry an email')
  assert.deepEqual([shot.usedIn[0].kind, shot.usedIn[0].documentId, shot.usedIn[0].label], ['comment', 'p1', 'Onboarding'])
  assert.match(shot.usedIn[0].studioUrl, /\/admin\/p\/[^/]+\/production\/content\/page\/p1\?comment=cmt_/)
  assert.match(shot.thumbUrl, /\/files\/comments%3Aproduction%3Acatt_[^/]+\/content\?exp=\d+&sig=[^&]+&w=480/)
  assert.equal(by(`comments:production:${pendingId}`).state, 'pending')
  const form = by(`forms:production:${formFileId}`)
  assert.deepEqual([form.state, form.sourceLabel, form.uploadedBy.kind, form.uploadedBy.name, form.usedIn[0].kind, form.usedIn[0].label], ['live', 'Form uploads', 'visitor', 'Website visitor', 'submission', 'Job applications'])
  assert.match(form.usedIn[0].studioUrl, /\/submissions\/application\//)
  assert.equal(by(`private:production:${memoFileId}`).usedIn[0].label, 'Board memo')
  assert.equal(by(`private:production:${unusedFileId}`).state, 'unused')
  const vaultFile = by('vault.contracts:production:contract-1')
  assert.deepEqual([vaultFile.sourceLabel, vaultFile.uploadedBy], ['Signed contracts', null], 'a plugin cannot name an uploader that is not a user id')
  assert.ok(r.json.sources.some((s: any) => s.id === 'vault.contracts' && s.label === 'Signed contracts' && s.delete === true))
  assert.equal(r.json.sources.find((s: any) => s.id === 'comments').count, 2)
  // Library assets never show here, and no file of another kind leaks into the library.
  const lib = await call('GET', `${P}/assets/production`)
  assert.ok(!JSON.stringify(lib.json).includes(formFileId) && !JSON.stringify(lib.json).includes(shotId))
})

test('filters: source, kind, state, uploader, date, size, name, and files of this person', async () => {
  const q = async (qs: string) => (await call('GET', `${F}?${qs}`)).json
  assert.deepEqual((await q('source=forms')).files.map((f: any) => f.source), ['forms'])
  assert.ok((await q('kind=image')).files.every((f: any) => f.kind === 'image'))
  assert.deepEqual((await q('state=pending')).files.map((f: any) => f.name), ['never-sent.png'])
  assert.equal((await q(`uploader=${editor.user.id}`)).total, 2)
  assert.equal((await q('uploader=visitor')).total, 1)
  assert.equal((await q('q=memo')).total, 1)
  assert.equal((await q('from=2999-01-01')).total, 0)
  assert.ok((await q('maxSize=10')).files.every((f: any) => f.size <= 10))
  // A person by email: the form upload whose submission has the address, and the plugin file about them.
  const ana = await q('person=ANA@example.com')
  assert.deepEqual(ana.files.map((f: any) => f.source).sort(), ['forms', 'vault.contracts'])
  // A person by user id: what they uploaded.
  assert.deepEqual((await q(`person=${editor.user.id}`)).files.map((f: any) => f.source), ['comments', 'comments'])
  assert.equal((await call('GET', `${F}?person=nobody`)).status, 400)
  assert.equal((await call('GET', `${F}?kind=movie`)).status, 400)
  const paged = await q('pageSize=2&page=2&sort=name&order=asc')
  assert.deepEqual([paged.page, paged.pageSize, paged.files.length], [2, 2, 2])
})

test('denials: editors, website tokens, anonymous and other projects never see the routes or the tools', async () => {
  for (const [m, p, body] of [['GET', F, undefined], ['GET', `${F}/sources`, undefined], ['GET', `${F}/usage`, undefined], ['POST', `${F}/zip`, { ids: [`forms:production:${formFileId}`] }],
    ['POST', `${F}/delete`, { ids: [`forms:production:${formFileId}`], dryRun: true }], ['POST', `${F}/copy-to-library`, { id: `forms:production:${formFileId}` }],
    ['GET', `${F}/orphans`, undefined], ['POST', `${F}/orphans/scan`, undefined], ['POST', `${F}/orphans/cleanup`, { dryRun: true }], ['GET', `${F}/${encodeURIComponent(`forms:production:${formFileId}`)}`, undefined]] as const) {
    const e = await call(m, p, { ...as(editor), body })
    assert.equal(e.status, 403, `${m} ${p} (editor): ${e.text}`)
    assert.equal(e.json.error.details.required, 'files:manage')
    assert.equal((await call(m, p, { token: editorToken, body })).status, 403, `${m} ${p} (token)`)
    assert.equal((await call(m, p, { token: readToken, body })).status, 403)
    assert.ok([401, 403].includes((await call(m, p, { anonymous: true, body })).status), `${m} ${p} (anonymous)`)
  }
  // The content without a signature: refused to everyone but a manager.
  const content = `${F}/${encodeURIComponent(`forms:production:${formFileId}`)}/content`
  assert.equal((await call('GET', content, { anonymous: true })).status, 401)
  assert.equal((await call('GET', content, as(editor))).status, 403)
  assert.equal((await call('GET', `${content}?exp=9999999999&sig=${'a'.repeat(43)}`, { anonymous: true })).status, 403, 'a forged signature')
  // Another project's file id: never found there.
  const other = (await call('POST', '/v1/projects', { body: { name: 'Other' } })).json.project.id as string
  assert.equal((await call('GET', `/v1/projects/${other}/files/${encodeURIComponent(`forms:production:${formFileId}`)}`)).status, 404)
  // MCP: the editor's agent sees none of the tools; the core set never has them.
  const listed = async (token: string, ts?: string) => ((await rpc(token, 'tools/list', undefined, ts)).result.tools as any[]).map((t) => t.name)
  for (const name of ['list_other_files', 'copy_file_to_library', 'clean_up_orphaned_files']) {
    assert.ok(!(await listed(editorToken, 'all')).includes(name), name)
    assert.ok(!(await listed(managerToken, 'core')).includes(name), `${name} is not core`)
    assert.ok((await listed(managerToken)).includes(name), name)
  }
  // TES-856: deleting other files is Studio only: no tool, for a manager's agent either.
  assert.ok(!(await listed(managerToken, 'all')).includes('delete_other_files'))
  const denied = await rpc(editorToken, 'tools/call', { name: 'list_other_files', arguments: {} })
  assert.ok(denied.error || denied.result?.isError)
})

test('custom roles grant it: a project role, an organization role, and a dataset-scoped token', async () => {
  const r = await call('GET', F, as(manager))
  assert.equal(r.status, 200, r.text)
  assert.ok(r.json.total >= 5)
  const oid = app.admin.project(pid)!.organizationId
  const orl = await call('POST', `/v1/organizations/${oid}/roles`, { body: { name: 'Org file keeper', permissions: ['content:read', 'content:private-fields', 'files:manage'], types: { read: null, write: null } } })
  assert.equal(orl.status, 201, orl.text)
  orgManager = await h.member('olga@files.test', orl.json.role.id)
  assert.equal((await call('GET', F, as(orgManager))).status, 200)
  // A token limited to another dataset: none of the production files.
  await call('POST', `${V}/datasets`, { body: { name: 'staging', visibility: 'private' } })
  const staging = await h.token(['content:read', 'files:manage'], { datasets: ['staging'] })
  const s = await call('GET', F, { token: staging })
  assert.equal(s.status, 200, s.text)
  assert.equal(s.json.total, 0)
  assert.equal((await call('GET', `${F}?dataset=production`, { token: staging })).status, 403)
  assert.equal((await call('GET', `${F}/${encodeURIComponent(`forms:production:${formFileId}`)}`, { token: staging })).status, 404)
  assert.equal((await call('GET', `${F}/orphans`, { token: staging })).status, 403, 'the orphans report covers every dataset')
  // The developer role does not have it; admins do.
  const dev = await h.member('dev@files.test', 'developer')
  assert.equal((await call('GET', F, as(dev))).status, 403)
  const admin = await h.member('ada@files.test', 'admin')
  assert.equal((await call('GET', F, as(admin))).status, 200)
})

test('content: signed URLs serve the file privately; previews of images; downloads are attachments', async () => {
  const f = (await call('GET', `${F}?source=comments&state=live`)).json.files[0]
  const img = await call('GET', path(f.url), { anonymous: true })
  assert.equal(img.status, 200)
  assert.equal(img.headers.get('content-type'), 'image/png')
  assert.match(img.headers.get('cache-control')!, /^private/)
  assert.equal(img.headers.get('x-content-type-options'), 'nosniff')
  assert.match(img.headers.get('content-disposition')!, /^inline/)
  const thumb = await call('GET', path(f.thumbUrl), { anonymous: true })
  assert.equal(thumb.status, 200)
  // TES-707: under load a preview not ready in time is the stored file (200, never 503, never cached); signatures still hold.
  const prev = setTransformLimits({ concurrency: 1, burst: 1, waitMs: 40 })
  let free!: () => void
  const held = withTransformSlot(() => new Promise<void>((r) => { free = r }))
  try {
    const late = await call('GET', path(`${f.url}&w=33&fm=webp`), { anonymous: true })
    assert.deepEqual([late.status, late.headers.get('content-type'), late.headers.get('x-image-fallback'), late.headers.get('cache-control')], [200, 'image/png', 'original', 'private, no-store'])
    assert.equal((await call('GET', `${path(f.url).split('?')[0]}?w=33`, { anonymous: true })).status, 401)
  } finally { free(); await held; setTransformLimits(prev) }
  const dl = await call('GET', path(f.downloadUrl), { anonymous: true })
  assert.match(dl.headers.get('content-disposition')!, /^attachment; filename="screenshot.png"/)
  const pdfFile = (await call('GET', `${F}?source=forms`)).json.files[0]
  const p = await call('GET', path(pdfFile.url), { anonymous: true })
  assert.match(p.headers.get('content-disposition')!, /^attachment/, 'a PDF opens inline only in the Studio')
  const range = await call('GET', path(pdfFile.url), { anonymous: true, headers: { range: 'bytes=0-3' } })
  assert.deepEqual([range.status, range.text], [206, '%PDF'])
  // A tampered id under a valid signature for another file.
  const sig = new URL(pdfFile.url).search
  assert.equal((await call('GET', `${F}/${encodeURIComponent(`private:production:${memoFileId}`)}/content${sig}`, { anonymous: true })).status, 403)
  // Plugin files come from the plugin.
  const v = (await call('GET', `${F}?source=vault.contracts`)).json.files[0]
  assert.equal((await call('GET', path(v.downloadUrl), { anonymous: true })).text, '%PDF-1.4 vault')
})

test('ZIP: one streamed archive, a folder per source, safe entry names, limits', async () => {
  const ids = [`comments:production:${shotId}`, `forms:production:${formFileId}`, 'vault.contracts:production:contract-1']
  const r = await h.http.request(`http://cms.test${F}/zip`, { method: 'POST', headers: { cookie: h.owner.cookie, 'x-csrf-token': h.owner.csrf, 'content-type': 'application/json' }, body: JSON.stringify({ ids }) })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'application/zip')
  const zip = Buffer.from(await r.arrayBuffer())
  const names: string[] = []
  for (let i = 0; i + 46 < zip.length; i++) {
    if (zip.readUInt32LE(i) !== 0x02014b50) continue
    const len = zip.readUInt16LE(i + 28)
    names.push(zip.subarray(i + 46, i + 46 + len).toString('utf8'))
  }
  assert.equal(names.length, 3)
  assert.ok(names.every((x) => !x.includes('..') && x.split('/').length === 2), JSON.stringify(names))
  assert.ok(names.includes('comments/screenshot.png') && names.includes('vault.contracts/contract.pdf'))
  const many = await call('POST', `${F}/zip`, { body: { ids: Array.from({ length: 501 }, (_, i) => `comments:production:catt_${i}`) } })
  assert.deepEqual([many.status, many.json.error.code], [413, 'too_many_files'])
  assert.equal((await call('POST', `${F}/zip`, { body: { ids: ['nope'] } })).status, 404)
})

test('copy to the library: private by default (says so), or a library asset in a folder; needs assets:write', async () => {
  const id = `forms:production:${formFileId}`
  const dry = await call('POST', `${F}/copy-to-library`, { body: { id, dryRun: true } })
  assert.deepEqual([dry.status, dry.json.visibility], [200, 'private'])
  const priv = await call('POST', `${F}/copy-to-library`, { body: { id, title: 'Ana CV' } })
  assert.equal(priv.status, 201, priv.text)
  assert.equal(priv.json.asset.private, true)
  assert.match(priv.json.asset._id, /^private-file-/)
  const folder = await call('POST', `${P}/assets/production/folders`, { body: { name: 'From comments' } })
  const lib = await call('POST', `${F}/copy-to-library`, { body: { id: `comments:production:${shotId}`, visibility: 'library', folder: folder.json.folder.id, altText: 'A blue screenshot' } })
  assert.equal(lib.status, 201, lib.text)
  assert.match(lib.json.asset._id, /^image-/)
  assert.deepEqual([lib.json.asset.folder, lib.json.asset.altText, lib.json.asset.private], [folder.json.folder.id, 'A blue screenshot', undefined])
  assert.ok(existsSync(app.blobs.path(attachmentBlobKey(pid, commentAttachments(app).row(shotId)!.file))), 'the original stays')
  assert.equal(events('file.copied_to_library').length, 2)
  // A role with files:manage but no assets:write.
  const r = await call('POST', `${V}/roles`, { body: { name: 'Files only', permissions: ['content:read', 'content:private-fields', 'files:manage'], types: { read: null, write: null } } })
  const keeper = await h.member('kay@files.test', r.json.role.id)
  const no = await call('POST', `${F}/copy-to-library`, { ...as(keeper), body: { id } })
  assert.deepEqual([no.status, no.json.error.details.required], [403, 'assets:write'])
  assert.equal((await call('POST', `${F}/copy-to-library`, { body: { id, visibility: 'public' } })).status, 400)
})

test('delete: dry run first; each source by its rule; recorded; re-checked; never by an AI agent alone', async () => {
  const ids = [`comments:production:${shotId}`, `comments:production:${pendingId}`, `forms:production:${formFileId}`, `private:production:${memoFileId}`, `private:production:${unusedFileId}`]
  const dry = await call('POST', `${F}/delete`, { body: { ids, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.deleted.map((x: any) => x.id).sort(), ids.filter((x) => x !== `private:production:${memoFileId}`).sort())
  assert.deepEqual(dry.json.skipped.map((x: any) => [x.id, x.code]), [[`private:production:${memoFileId}`, 'file_in_use']])
  assert.equal((await call('GET', F)).json.files.filter((f: any) => ids.includes(f.id)).length, 5, 'a dry run changes nothing')
  // An AI agent's call is refused by the service itself (the floor).
  const ownerAccess = app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! } as never, pid)
  await assert.rejects(runInAiCall({ runId: 'run_x', projectId: pid, agentId: 'agt_x', floorApproved: false, writes: 0 }, () => otherFiles(app).delete(app.project(pid), ownerAccess, [ids[0]])), (e: any) => e.code === 'ai_floor')
  const formBlob = privateBlobKey(pid, formFileId.replace(/^private-file-/, '').replace(/-pdf$/, '.pdf'))
  assert.ok(app.privateBlobs.exists(formBlob))
  const r = await call('POST', `${F}/delete`, { body: { ids } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.deleted.length, 4)
  // The comment stays and says what happened; the pending upload is gone.
  const thread = await call('GET', `${P}/comments/production?documentId=p1`)
  const c = thread.json.threads[0].comments[0]
  assert.deepEqual([c.attachments.length, /removed/.test(c.body)], [0, true])
  assert.equal(commentAttachments(app).row(pendingId), undefined)
  // The submission keeps its data without the file; the asset and its blob are gone.
  const sub = app.store.load(app.dataset(app.project(pid), 'production')).get(applicationId)!
  assert.deepEqual([sub.cv, sub.email, (sub._submission as any).files ?? []], [undefined, 'ana@example.com', []])
  assert.equal(app.store.load(app.dataset(app.project(pid), 'production')).has(formFileId), false)
  assert.equal(app.privateBlobs.exists(formBlob), false)
  const ev = events('file.deleted')
  assert.equal(ev.length, 3, 'one event per source and dataset')
  assert.ok(ev.every((e) => e.details.count >= 1 && e.details.files.length >= 1))
  // Deleting again: nothing there.
  const again = await call('POST', `${F}/delete`, { body: { ids: [ids[2]] } })
  assert.deepEqual(again.json.skipped.map((x: any) => x.code), ['file_not_found'])
  // Plugin files: the plugin deletes them.
  assert.equal((await call('POST', `${F}/delete`, { body: { ids: ['vault.contracts:production:contract-1'] } })).json.deleted.length, 1)
  assert.equal(vaultFiles.size, 0)
  assert.equal((await call('POST', `${F}/delete`, { body: { ids: Array.from({ length: 201 }, (_, i) => `x:production:${i}`) } })).status, 413)
})

test('storage: every source counts in the organization quota, with a breakdown by source, per project and on the instance', async () => {
  const up = await call('POST', `${P}/comments/production/attachments?documentId=p1&filename=late.png`, { ...as(editor), raw: (await png(80, 60)) as never, headers: { 'content-type': 'application/octet-stream' } })
  assert.equal(up.status, 201)
  const oid = app.admin.project(pid)!.organizationId
  const u = usageOf(app, oid)
  for (const k of ['assets', 'comments', 'forms', 'private']) assert.equal(typeof u.storageBySource[k], 'number', k)
  assert.ok(u.storageBySource.comments > 0 && u.storageBySource.private > 0 && u.storageBySource.assets > 0)
  assert.equal(u.storageBytes, Object.values(u.storageBySource).reduce((a, b) => a + b, 0))
  const p = await call('GET', `${F}/usage`)
  assert.equal(p.status, 200)
  assert.ok(p.json.bySource.some((s: any) => s.id === 'comments' && s.label === 'Comment attachments' && s.bytes > 0))
  const inst = await call('GET', '/v1/instance/storage/usage')
  assert.equal(inst.status, 200, inst.text)
  assert.ok(inst.json.projects.some((x: any) => x.id === pid && x.bySource.comments > 0))
  assert.equal((await call('GET', '/v1/instance/storage/usage', as(manager))).status, 403)
})

test('hygiene: a pending upload older than a day expires in the daily job', async () => {
  const late = (await call('GET', `${F}?state=pending`)).json.files[0]
  assert.ok(late)
  const r = await runHygiene(app, Date.now() + 2 * 24 * 3600_000)
  assert.ok(r.expired >= 1)
  assert.equal((await call('GET', `${F}?state=pending`)).json.total, 0)
})

test('orphans: a background scan finds only old, unreferenced files; cleanup re-checks, keeps what is used, records it', async () => {
  const root = join(h.dir, 'blobs')
  const sha = (c: string) => c.repeat(40)
  const put = (rel: string, old: boolean) => {
    const p = join(root, 'private', pid, rel)
    mkdirSync(join(p, '..'), { recursive: true })
    writeFileSync(p, 'orphan bytes')
    if (old) { const t = (Date.now() - ORPHAN_MIN_AGE_MS - 3600_000) / 1000; utimesSync(p, t, t) }
  }
  put(`${sha('a')}.pdf`, true) // an old orphan (a form upload whose submission was refused)
  put(`comments/${sha('b')}-10x10.png`, true) // an old orphaned comment file
  put(`${sha('c')}.pdf`, false) // written just now: kept
  put('notes.txt', true) // not a name Separe writes: kept
  // A referenced old file: the unused private file is still an asset document.
  const memoBlob = join(root, privateBlobKey(pid, memoFileId.replace(/^private-file-/, '').replace(/-pdf$/, '.pdf')))
  const t = (Date.now() - ORPHAN_MIN_AGE_MS - 3600_000) / 1000
  utimesSync(memoBlob, t, t)
  // Queued, then the job runs it: never in the request.
  const q = await call('POST', `${F}/orphans/scan`)
  assert.deepEqual([q.status, q.json.status], [202, 'queued'])
  assert.equal((await call('GET', `${F}/orphans`)).json.status, 'queued')
  assert.equal(await runQueuedScans(app), 1)
  const st = (await call('GET', `${F}/orphans`)).json
  assert.equal(st.status, 'done', JSON.stringify(st))
  assert.deepEqual(st.report.orphans.map((o: any) => o.key).sort(), [`private/${pid}/${sha('a')}.pdf`, `private/${pid}/comments/${sha('b')}-10x10.png`])
  assert.deepEqual([st.report.kept.recent, st.report.kept.unknownName], [1, 1])
  // The Trash names a hash: kept. A file that is used again before the cleanup: kept.
  const dry = await call('POST', `${F}/orphans/cleanup`, { body: { dryRun: true } })
  assert.equal(dry.json.deleted.length, 2)
  assert.ok(existsSync(join(root, 'private', pid, `${sha('a')}.pdf`)))
  // An AI agent's cleanup waits for a person.
  const ai = await tool(managerToken, 'clean_up_orphaned_files', {})
  assert.equal(ai.isError, true, 'a real cleanup needs confirm: true')
  const r = await call('POST', `${F}/orphans/cleanup`, { body: {} })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual([r.json.deleted.length, existsSync(join(root, 'private', pid, `${sha('a')}.pdf`)), existsSync(join(root, 'private', pid, `${sha('c')}.pdf`)), existsSync(memoBlob)], [2, false, true, true])
  assert.equal(events('files.orphans_cleaned').length, 1)
  assert.equal((await call('GET', `${F}/orphans`)).json.report.orphans.length, 0)
})

test('MCP: three tools in the media toolset, annotated, with dry runs and the AI floor; deleting is Studio only', async () => {
  const tools = (await rpc(managerToken, 'tools/list')).result.tools as any[]
  const t = (name: string) => tools.find((x) => x.name === name)
  assert.deepEqual([t('list_other_files').annotations.readOnlyHint, t('list_other_files').annotations.destructiveHint], [true, false])
  assert.deepEqual([t('clean_up_orphaned_files').annotations.destructiveHint, t('copy_file_to_library').annotations.readOnlyHint], [true, false])
  for (const x of ['list_other_files', 'copy_file_to_library', 'clean_up_orphaned_files']) assert.ok(t(x).description.length > 150, x)
  assert.equal(t('delete_other_files'), undefined, 'delete_other_files is not a tool')
  // A token without the grant for private content sees no private files (they follow the documents that use them).
  const plain = await h.token(['content:read', 'files:manage'])
  assert.equal((await tool(plain, 'list_other_files', { source: ['private', 'forms'] })).out.total, 0)
  const l = await tool(managerToken, 'list_other_files', { source: ['private'] })
  assert.equal(l.isError, false, JSON.stringify(l.out))
  assert.ok(l.out.files.length >= 1 && l.out.files.every((f: any) => f.source === 'private'), JSON.stringify(l.out).slice(0, 500))
  const id = l.out.files[0].id
  assert.ok(parseFileId(id))
  const gone = await rpc(managerToken, 'tools/call', { name: 'delete_other_files', arguments: { ids: [id], dryRun: true } })
  assert.equal(gone.error?.data?.code, 'unknown_tool', JSON.stringify(gone))
  // Through call_api: the dry run is a read and runs; the deletion is refused with the Studio address.
  const dry = await tool(managerToken, 'call_api', { method: 'POST', path: `${F}/delete`, body: { ids: [id], dryRun: true }, dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.out))
  const del = await tool(managerToken, 'call_api', { method: 'POST', path: `${F}/delete`, body: { ids: [id] }, confirm: true })
  assert.equal(del.isError, true)
  assert.equal(del.out.error.code, 'studio_only', JSON.stringify(del.out))
  assert.match(del.out.error.details.url, /\/media$/)
  const copy = await tool(managerToken, 'copy_file_to_library', { id, dryRun: true })
  assert.equal(copy.out.visibility, 'private')
  // 0.121 (FAM-4): one orphans tool: the report with a dry run, a scan without confirm, a cleanup with confirm.
  assert.ok(!t('check_orphaned_files'), 'merged into clean_up_orphaned_files')
  const rep = await tool(managerToken, 'clean_up_orphaned_files', { dryRun: true })
  assert.equal(rep.isError, false, JSON.stringify(rep.out))
  assert.equal(rep.out.status, 'done')
  assert.ok(rep.out.report && rep.out.wouldDelete && Array.isArray(rep.out.wouldDelete.deleted), JSON.stringify(rep.out).slice(0, 400))
  const scan = await tool(managerToken, 'clean_up_orphaned_files', { scan: true })
  assert.equal(scan.isError, false, JSON.stringify(scan.out))
  assert.equal((await tool(managerToken, 'clean_up_orphaned_files', {})).isError, true, 'a cleanup needs confirm: true')
  const plainOrphans = await tool(await h.token(['content:read']), 'clean_up_orphaned_files', { dryRun: true })
  assert.equal(plainOrphans.isError, true, 'needs files:manage')
})

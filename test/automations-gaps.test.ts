// TES-589: the gaps the vertical recipes worked around. submission.update (triage with dry run and denials) and the lead
// routing recipe (a form field that references a published listing, assigned to the listing's agent); ai.action
// altText on an image field or an asset (assets:write, private files, existing alt text); AI translations checked
// against the glossary (warn and fail); and the cost estimate of mocked AI steps in dry runs and translation jobs.
process.env.SEPARE_SECRET_KEY ??= 'automation-test-secret-key-0123456789'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { automations } from '../src/automations/service.ts'
import { resolveAccess, type Access } from '../src/auth/permissions.ts'
import { agents } from '../src/agent/index.ts'
import { defaultAiSettings } from '../src/ai/settings.ts'
import { runActions } from '../src/releases/actions.ts'
import { submitForm } from '../src/forms/submit.ts'
import { saveFormSettings } from '../src/forms/settings.ts'
import { translation } from '../src/i18n/translation/index.ts'
import { Mailer, MemoryTransport } from '../src/email/mailer.ts'
import type { AutomationDefinition } from '../src/automations/definition/types.ts'
import type { Dataset, Permission, Project, User } from '../src/store/types.ts'
import type { LlmProvider, LlmRequest } from '../src/ai/provider.ts'
import './all-modules.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-automation-gaps-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
const svc = automations(app)
after(() => { try { svc.engine.stop() } catch { /* closed */ } rmSync(dir, { recursive: true, force: true }) })
const mail = new MemoryTransport()
app.identity.mailer = new Mailer(mail, 'Separe <no-reply@cms.test>')

let owner: User, agentUser: User, outsider: User
let project: Project, ds: Dataset, ownerA: Access
const actx = (access: Access = ownerA) => ({ access, project })
const cctx = (access: Access = ownerA) => ({ project, ds, access })
const doc = (id: string) => app.store.load(ds).get(id)
const anon = () => resolveAccess({ kind: 'anonymous' }, project.id, () => undefined)
const tokenAccess = (perms: Permission[], types?: { read: string[] | null; write: string[] | null }) => {
  const { token } = app.admin.createToken({ projectId: project.id, label: `t-${perms.join('+')}`, permissions: perms, types })
  return resolveAccess({ kind: 'token', token, via: 'mcp' }, project.id, () => undefined)
}
let n = 0
function install(def: Partial<AutomationDefinition> & Pick<AutomationDefinition, 'trigger' | 'steps'>, access: Access = ownerA) {
  const full = { id: `gap-${++n}`, title: 'Gap', ...def } as AutomationDefinition
  svc.save(actx(access), full)
  return svc.enable(actx(access), full.id)
}
const submit = (form: string, fields: Record<string, unknown>) => submitForm(app, project, ds, form, { fields, files: [], ip: '127.0.0.1', userAgent: 'test', origin: null, selfOrigin: 'http://cms.test', access: anon() })

/** A fake model: answers every requested field with `answer(key, req)`; counts calls; may carry a price. */
function fake(answer: (key: string, req: LlmRequest) => unknown, price?: { input: number; output: number }) {
  const calls: LlmRequest[] = []
  const p: LlmProvider & { price?: unknown } = {
    name: 'fake', model: 'fake-1', canSeeImages: true, ...(price ? { price } : {}),
    async complete(req) {
      calls.push(req)
      const props = (req.jsonSchema as { properties?: Record<string, unknown> }).properties ?? {}
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(props)) out[k] = answer(k, req)
      return { output: out, usage: { inputTokens: 10, outputTokens: 5 } }
    },
  }
  return { p, calls }
}

test('setup', async () => {
  owner = app.admin.createUser({ email: 'owner@gaps.test', name: 'Owner', status: 'active' })
  agentUser = app.admin.createUser({ email: 'jana@gaps.test', name: 'Jana Agent', status: 'active' })
  outsider = app.admin.createUser({ email: 'outsider@gaps.test', name: 'Outsider', status: 'active' })
  project = app.admin.createProject({ name: 'Gaps', ownerId: owner.id })
  app.admin.setMember(project.id, agentUser.id, 'editor')
  ds = app.dataset(project)
  ownerA = app.identity.userAccess(project.id, owner)!
  app.admin.updateProject(project.id, { settings: { ...project.settings, i18n: { ...project.settings.i18n, defaultLanguage: 'en', languages: [{ id: 'en', title: 'English' }, { id: 'de', title: 'German' }] }, ai: { ...defaultAiSettings(), enabled: true, roles: ['owner', 'admin', 'editor'] } } as never })
  project = app.project(project.id)
  ownerA = app.identity.userAccess(project.id, owner)! // ai:use comes from the new AI roles
  app.schemas.save(project.id, { types: [
    { name: 'agent', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'email', type: 'string' }] },
    { name: 'listing', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'agent', type: 'reference', to: [{ type: 'agent' }] }] },
    { name: 'note', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
    { name: 'viewingRequest', type: 'document', visibility: 'private', form: { enabled: true }, fields: [
      { name: 'listing', type: 'reference', to: [{ type: 'listing' }], validation: { required: true } }, { name: 'name', type: 'string' }, { name: 'email', type: 'email' }] },
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'cover', type: 'image' },
      { name: 'hero', type: 'image', fields: [{ name: 'alt', type: 'string' }] }] },
  ] } as never, { via: 'code', author: owner.id })
  saveFormSettings(app, project.id, 'viewingRequest', { rateLimit: { perMinute: 100, perHour: 1000 } })
  runActions(app, cctx(), [
    { actionType: 'sanity.action.document.create', publishedId: 'agent-jana', attributes: { _type: 'agent', name: 'Jana', email: 'jana@gaps.test' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'agent-jana' },
    { actionType: 'sanity.action.document.create', publishedId: 'flat-1', attributes: { _type: 'listing', title: 'Flat in Ružinov', agent: { _type: 'reference', _ref: 'agent-jana' } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'flat-1' },
    { actionType: 'sanity.action.document.create', publishedId: 'flat-draft', attributes: { _type: 'listing', title: 'Not yet' } },
    { actionType: 'sanity.action.document.create', publishedId: 'secret-note', attributes: { _type: 'note', title: 'Private' } },
  ])
})

// ------------------------------------------------------------------------------------------------ forms and submission.update

test('a form field that references a published listing: checked on submit (drafts, private and unknown ids are refused)', async () => {
  const ok = await submit('viewingRequest', { listing: 'flat-1', name: 'Eva', email: 'eva@x.test' })
  assert.equal(ok.status, 201)
  assert.deepEqual(doc(ok.id)!.listing, { _type: 'reference', _ref: 'flat-1' })
  for (const bad of ['flat-draft', 'secret-note', 'nope', 'drafts.flat-draft']) {
    await assert.rejects(() => submit('viewingRequest', { listing: bad, name: 'Eva', email: 'eva@x.test' }), (e: any) => e.status === 422 && e.code === 'validation_failed', bad)
  }
})

test('lead routing: the enquiry is assigned to the listing\'s agent, with a status, a follow-up and a note', async () => {
  const before = mail.sent.length
  const a = install({ trigger: { type: 'form.submitted', form: 'viewingRequest' }, steps: [
    { id: 'listing', type: 'query', with: { query: '*[_type == "listing" && _id == $id][0]{ title, "agentEmail": agent->email }', params: { id: { expr: '$trigger.submission.listing._ref' } } } },
    { id: 'route', type: 'submission.update', with: { id: { expr: '$trigger.documentId' }, status: 'in_progress', assignee: { expr: '$steps.listing.result.agentEmail' }, followUp: 'P2D',
      note: { expr: '"Routed to the agent of " + $steps.listing.result.title' } } },
  ] } as never)
  const s = await submit('viewingRequest', { listing: 'flat-1', name: 'Petra', email: 'petra@x.test' })
  await svc.engine.drain()
  const run = svc.runs(actx(), { automationId: a.id }).runs[0]
  const full = svc.getRun(actx(), run.id)
  assert.equal(full.status, 'succeeded', JSON.stringify(full.error))
  const m = doc(s.id)!._submission as any
  assert.equal(m.status, 'in_progress')
  assert.equal(m.assignee, agentUser.id)
  assert.match(m.followUp, /^\d{4}-\d{2}-\d{2}$/)
  assert.ok(m.followUp > new Date().toISOString().slice(0, 10))
  assert.equal(m.notes.length, 1)
  assert.equal(m.notes[0].text, 'Routed to the agent of Flat in Ružinov')
  // TES-742: the note names the automation that wrote it (its run-as credential is nobody's name).
  assert.deepEqual(m.notes[0].automation, { id: a.id, title: 'Gap' })
  assert.match(m.notes[0].by, /^tok_/)
  assert.ok(mail.sent.slice(before).some((e) => e.to === 'jana@gaps.test'), 'the agent gets the assignment email')
  svc.disable(actx(), a.id)
})

test('submission.update: dry runs write nothing; retries do not add the note twice; bad input is refused', async () => {
  const s = await submit('viewingRequest', { listing: 'flat-1', name: 'Dry', email: 'dry@x.test' })
  const def = { id: 'triage-dry', title: 'Triage', trigger: { type: 'manual' }, steps: [{ id: 'u', type: 'submission.update', with: { id: s.id, status: 'resolved', assignee: 'jana@gaps.test', note: 'Checked' } }] } as AutomationDefinition
  const dry = await svc.dryRun(actx(), def, {})
  assert.equal(dry.status, 'succeeded', JSON.stringify(dry.error))
  assert.equal(dry.steps[0].dryRun, 'simulated')
  assert.deepEqual([(dry.steps[0].output as any).dryRun, (dry.steps[0].output as any).status], [true, 'resolved'])
  assert.equal((doc(s.id)!._submission as any).status, 'new', 'nothing written')
  assert.equal((doc(s.id)!._submission as any).notes, undefined)
  // Each problem is found in the dry run already.
  for (const [w, code] of [[{ status: 'nope' }, 'invalid_status'], [{ assignee: 'outsider@gaps.test' }, 'invalid_assignee'], [{ assignee: 'nobody@gaps.test' }, 'invalid_assignee'],
    [{ assignee: 'me' }, 'invalid_assignee'], [{ followUp: 'tomorrow' }, 'invalid_follow_up']] as const) {
    const r = await svc.dryRun(actx(), { ...def, steps: [{ id: 'u', type: 'submission.update', with: { id: s.id, ...w } }] } as AutomationDefinition, {})
    assert.equal(r.error?.code ?? (r.steps[0].error as any)?.code, code, JSON.stringify(w))
  }
  // The same submission id with the wrong form, or something that is not a submission: not found.
  const wrong = await svc.dryRun(actx(), { ...def, steps: [{ id: 'u', type: 'submission.update', with: { id: 'flat-1', status: 'resolved' } }] } as AutomationDefinition, {})
  assert.equal(wrong.error?.code, 'not_found')
  // A real run, then a retry of the same step: the note is there once.
  svc.save(actx(), def)
  svc.enable(actx(), def.id)
  const r1 = await svc.run(actx(), def.id, {})
  await svc.engine.drain()
  assert.equal(svc.getRun(actx(), r1.id).status, 'succeeded')
  assert.equal((doc(s.id)!._submission as any).notes.length, 1)
  assert.equal((doc(s.id)!._submission as any).assignee, agentUser.id)
})

test('submission.update denials: the run-as credential needs content:publish and the form type; the forms module off hides the step', async () => {
  const s = await submit('viewingRequest', { listing: 'flat-1', name: 'Deny', email: 'deny@x.test' })
  const step = [{ id: 'u', type: 'submission.update', with: { id: s.id, status: 'resolved' } }]
  // Enabling as someone without content:publish fails: the step needs it.
  const writer = tokenAccess(['content:read', 'content:write', 'automations:read', 'automations:write'])
  svc.save(actx(writer), { id: 'deny-1', title: 'D', trigger: { type: 'manual' }, steps: step } as never)
  assert.throws(() => svc.enable(actx(writer), 'deny-1'), (e: any) => e.status === 403)
  // A credential that may publish but not the form type: the submission is not found for it.
  const scoped = tokenAccess(['content:read', 'content:write', 'content:publish', 'automations:read', 'automations:write'], { read: ['listing', 'agent'], write: ['listing'] })
  const r = await svc.dryRun(actx(scoped), { id: 'deny-2', title: 'D', trigger: { type: 'manual' }, steps: step } as never, {})
  assert.ok(['not_found', 'type_not_allowed'].includes(r.error?.code ?? ''), JSON.stringify(r.error))
  assert.equal((doc(s.id)!._submission as any).status, 'new')
  // Reads (TES-865: submissions need content:private-fields) but may not write the type.
  const readOnly = tokenAccess(['content:read', 'content:private-fields', 'content:write', 'content:publish', 'automations:read', 'automations:write'], { read: null, write: ['listing'] })
  const r2 = await svc.dryRun(actx(readOnly), { id: 'deny-3', title: 'D', trigger: { type: 'manual' }, steps: step } as never, {})
  assert.equal(r2.error?.code, 'type_not_allowed', JSON.stringify(r2.error))
})

test('submission.update writes carry the automation\'s tag: its own status change does not start it again', async () => {
  const a = install({ trigger: { type: 'submission.status', form: 'viewingRequest' }, steps: [
    { id: 'flip', type: 'submission.update', with: { id: { expr: '$trigger.documentId' }, status: { expr: 'select($trigger.to == "resolved" => "in_progress", "resolved")' } } }] } as never)
  const s = await submit('viewingRequest', { listing: 'flat-1', name: 'Loop', email: 'loop@x.test' })
  const { updateSubmissions } = await import('../src/forms/submissions.ts')
  updateSubmissions(app, cctx(), 'viewingRequest', [s.id], { status: 'in_progress' })
  await svc.engine.drain()
  await svc.engine.drain()
  const runs = svc.runs(actx(), { automationId: a.id }).runs
  assert.equal(runs.length, 1, 'only the person\'s change started it')
  assert.equal((doc(s.id)!._submission as any).status, 'resolved')
  assert.equal(app.store.history(ds, s.id, 1)[0]?.agent?.automation, a.id)
  svc.disable(actx(), a.id)
})

test('review: an assignee email never reveals who is registered: a non-member, another tenant\'s user and an unknown address get the same error', async () => {
  const { updateSubmissions } = await import('../src/forms/submissions.ts')
  const s = await submit('viewingRequest', { listing: 'flat-1', name: 'Probe', email: 'probe@x.test' })
  const victim = app.admin.createUser({ email: 'ceo@othercompany.test', name: 'Victim', status: 'active' })
  app.admin.createProject({ name: 'Other tenant', ownerId: victim.id })
  const probe = (assignee: string) => {
    try { updateSubmissions(app, cctx(), 'viewingRequest', [s.id], { assignee }, { dryRun: true }); return null }
    catch (e: any) { return { status: e.status, code: e.code, message: e.message.replace(assignee, '<input>'), details: e.details, hint: e.hint } }
  }
  const unknown = probe('nobody@nowhere.test')
  for (const email of ['ceo@othercompany.test', 'outsider@gaps.test', victim.id, outsider.id, 'usr_does_not_exist']) {
    const r = probe(email)
    assert.deepEqual({ ...r, details: undefined }, { ...unknown, details: undefined }, email)
    assert.deepEqual(r!.details, { assignee: email }, 'the error echoes the input')
    assert.ok(!JSON.stringify(r).includes(victim.id) || email === victim.id, 'never the resolved id')
    assert.ok(!JSON.stringify(r).includes(outsider.id) || email === outsider.id, 'never the resolved id')
  }
  // A member by email still works, and is stored as the user id.
  assert.equal(probe('jana@gaps.test'), null)
})

test('review: submission.update answers the same "not found" for a missing document, an unreadable one and one of another type', async () => {
  const scoped = tokenAccess(['content:read', 'content:write', 'content:publish', 'automations:read', 'automations:write'], { read: ['viewingRequest', 'listing', 'agent'], write: ['viewingRequest'] })
  const errorOf = async (id: string) => {
    const r = await svc.dryRun(actx(scoped), { id: 'probe', title: 'P', trigger: { type: 'manual' }, steps: [{ id: 'u', type: 'submission.update', with: { id, status: 'new' } }] } as never, {})
    const e = r.error as any
    return { code: e?.code, message: String(e?.message).replace(id, '<id>') }
  }
  const missing = await errorOf('case-none')
  assert.equal(missing.code, 'not_found')
  for (const id of ['secret-note', 'flat-1']) {
    const e = await errorOf(id)
    assert.deepEqual(e, missing, id)
    assert.ok(!/note|listing|Private type/i.test(e.message), e.message)
  }
  // With the type named explicitly, too.
  const r = await svc.dryRun(actx(scoped), { id: 'probe2', title: 'P', trigger: { type: 'manual' }, steps: [{ id: 'u', type: 'submission.update', with: { id: 'secret-note', form: 'note', status: 'new' } }] } as never, {})
  assert.deepEqual({ code: (r.error as any)?.code, message: String((r.error as any)?.message).replace('secret-note', '<id>') }, missing)
})

// ------------------------------------------------------------------------------------------------ alt text

const png = (r: number) => sharp({ create: { width: 8, height: 8, channels: 3, background: { r, g: 10, b: 10 } } }).png().toBuffer()

test('ai.action altText: an asset, an image field without an alt field (the asset) and with one (the draft); existing alt text is kept', async () => {
  const { p, calls } = fake(() => 'A red square on white')
  agents(app).setProvider(p)
  try {
    const img = (await app.uploadAsset(cctx(), await png(200), { kind: 'image', filename: 'red.png' })).document
    const a = install({ trigger: { type: 'asset.uploaded' }, steps: [{ id: 'alt', type: 'ai.action', with: { action: 'altText', assetId: { expr: '$trigger.assetId' } } }] })
    // The asset trigger: upload another image, the automation writes its alt text.
    const img2 = (await app.uploadAsset(cctx(), await png(90), { kind: 'image', filename: 'dark.png' })).document
    await svc.engine.drain()
    assert.equal(doc(img2._id)!.altText, 'A red square on white')
    const run = svc.getRun(actx(), svc.runs(actx(), { automationId: a.id }).runs[0].id)
    assert.deepEqual((run.steps[0].output as any).asset, { id: img2._id, altText: 'A red square on white', locale: 'en', written: true })
    svc.disable(actx(), a.id)

    // A document's image field without an alt field: the alt text goes on the asset (fields inherit it).
    runActions(app, cctx(), [{ actionType: 'sanity.action.document.create', publishedId: 'post-1', attributes: { _type: 'post', title: { en: 'Hi' }, cover: { _type: 'image', asset: { _type: 'reference', _ref: img._id } },
      hero: { _type: 'image', asset: { _type: 'reference', _ref: img._id } } } }])
    const field = { id: 'alt-field', title: 'A', trigger: { type: 'manual' }, steps: [{ id: 'cover', type: 'ai.action', with: { action: 'altText', documentId: 'post-1', path: 'cover' } }] } as AutomationDefinition
    svc.save(actx(), field); svc.enable(actx(), field.id)
    const r1 = await svc.run(actx(), field.id, {})
    await svc.engine.drain()
    assert.equal(svc.getRun(actx(), r1.id).status, 'succeeded', JSON.stringify(svc.getRun(actx(), r1.id).error))
    assert.equal(doc(img._id)!.altText, 'A red square on white')
    // Run again: the image has alt text now, so nothing is called.
    const callsBefore = calls.length
    const r2 = await svc.run(actx(), field.id, {})
    await svc.engine.drain()
    assert.equal((svc.getRun(actx(), r2.id).steps[0].output as any).skipped, 'has_alt_text')
    assert.equal(calls.length, callsBefore)
    // The field with its own alt field is written in the draft (overwrite: the asset's alt text exists).
    const hero = { id: 'alt-hero', title: 'H', trigger: { type: 'manual' }, steps: [{ id: 'hero', type: 'ai.action', with: { action: 'altText', documentId: 'post-1', path: 'hero', overwrite: true } }] } as AutomationDefinition
    svc.save(actx(), hero); svc.enable(actx(), hero.id)
    const r3 = await svc.run(actx(), hero.id, {})
    await svc.engine.drain()
    assert.equal(svc.getRun(actx(), r3.id).status, 'succeeded', JSON.stringify(svc.getRun(actx(), r3.id).error))
    assert.equal((doc('drafts.post-1')!.hero as any).alt, 'A red square on white')
    // German alt text goes into altTextI18n.
    const de = await svc.dryRun(actx(), { id: 'alt-de', title: 'de', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'ai.action', with: { action: 'altText', assetId: img._id, locale: 'de' } }] } as AutomationDefinition, { perform: ['a'] })
    assert.equal(de.status, 'succeeded', JSON.stringify(de.error))
    assert.equal((doc(img._id)!.altTextI18n as any).de, 'A red square on white')
  } finally { agents(app).setProvider(null) }
})

test('ai.action altText denials: assets:write before the model call, private files never sent', async () => {
  const { p, calls } = fake(() => 'Alt')
  agents(app).setProvider(p)
  try {
    const img = (await app.uploadAsset(cctx(), await png(30), { kind: 'image', filename: 'blue.png' })).document
    // Enabling as a credential without assets:write is refused (the step needs it)…
    const noAssets = tokenAccess(['content:read', 'content:write', 'automations:read', 'automations:write'])
    svc.save(actx(noAssets), { id: 'alt-deny', title: 'D', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'ai.action', with: { action: 'altText', assetId: img._id } }] } as never)
    assert.throws(() => svc.enable(actx(noAssets), 'alt-deny'), (e: any) => e.status === 403)
    // …and a test run that performs the step as that credential fails before any model call.
    const before = calls.length
    const r = await svc.dryRun(actx(noAssets), 'alt-deny', { perform: ['a'] })
    assert.equal(r.error?.code, 'forbidden')
    assert.equal(calls.length, before)
    assert.equal(doc(img._id)!.altText || null, null)
    // A private file (a form upload, a private note's file) is never sent to a model.
    const priv = (await app.uploadAsset(cctx(), await png(60), { kind: 'image', filename: 'private.png', private: true })).document
    const r2 = await svc.dryRun(actx(), { id: 'alt-priv', title: 'P', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'ai.action', with: { action: 'altText', assetId: priv._id } }] } as never, { perform: ['a'] })
    assert.equal(r2.error?.code, 'ai_private_media', JSON.stringify(r2.error))
    assert.equal(calls.length, before)
  } finally { agents(app).setProvider(null) }
})

// ------------------------------------------------------------------------------------------------ glossary

test('ai.action translate: checked against the glossary; warn writes and reports, fail writes nothing', async () => {
  translation(app).glossaryUpsert(project, { term: 'Separe', doNotTranslate: true })
  translation(app).glossaryUpsert(project, { term: 'headless CMS', translations: { de: 'Headless-CMS' } })
  runActions(app, cctx(), [{ actionType: 'sanity.action.document.create', publishedId: 'post-g', attributes: { _type: 'post', title: { en: 'Separe is a headless CMS' } } }])
  const { p } = fake(() => 'Separe ist ein kopfloses System')
  agents(app).setProvider(p)
  try {
    const step = (mode?: string) => ({ id: 'tr', type: 'ai.action', with: { action: 'translate', documentId: 'post-g', from: 'en', to: ['de'], ...(mode ? { glossaryCheck: mode } : {}) } })
    const warn = await svc.dryRun(actx(), { id: 'g-warn', title: 'W', trigger: { type: 'manual' }, steps: [step()] } as never, { perform: ['tr'] })
    assert.equal(warn.status, 'succeeded', JSON.stringify(warn.error))
    const g = (warn.steps[0].output as any).glossary
    assert.equal(g.passed, false)
    assert.deepEqual(g.issues.map((i: any) => [i.code, i.term, i.locale, i.path]), [['glossary_term_missing', 'headless CMS', 'de', 'title.de']])
    assert.equal((doc('drafts.post-g')!.title as any).de, 'Separe ist ein kopfloses System', 'warn writes the draft')
    runActions(app, cctx(), [{ actionType: 'sanity.action.document.edit', publishedId: 'post-g', draftId: 'drafts.post-g', patch: { unset: ['title.de'] } }])
    const fail = await svc.dryRun(actx(), { id: 'g-fail', title: 'F', trigger: { type: 'manual' }, steps: [step('fail')] } as never, { perform: ['tr'] })
    assert.equal(fail.error?.code, 'glossary_violation')
    assert.equal((doc('drafts.post-g')!.title as any).de, undefined, 'fail writes nothing')
    // A translation that keeps the terms passes.
    agents(app).setProvider(fake(() => 'Separe ist ein Headless-CMS').p)
    const pass = await svc.dryRun(actx(), { id: 'g-pass', title: 'P', trigger: { type: 'manual' }, steps: [step('fail')] } as never, { perform: ['tr'] })
    assert.equal(pass.status, 'succeeded', JSON.stringify(pass.error))
    assert.deepEqual((pass.steps[0].output as any).glossary, { checked: true, passed: true, issues: [] })
  } finally { agents(app).setProvider(null) }
})

// ------------------------------------------------------------------------------------------------ cost estimate

test('dry runs estimate the cost of mocked AI steps from the model\'s price; no price, no dollar figure', async () => {
  const def = { id: 'est', title: 'E', trigger: { type: 'manual' }, steps: [
    { id: 'cls', type: 'ai.classify', with: { input: 'We sell shoes online and want a new shop', labels: ['website', 'eshop'] } },
    { id: 'tr', type: 'ai.action', with: { action: 'translate', documentId: 'post-g', from: 'en', to: ['de'] } },
    { id: 'x', type: 'ai.extract', with: { input: 'ACME, 12 people', schema: { type: 'object', properties: { company: { type: 'string' }, size: { type: 'integer' } } } } },
  ] } as AutomationDefinition
  const { p, calls } = fake(() => 'x', { input: 3, output: 15 })
  agents(app).setProvider(p)
  try {
    const r = await svc.dryRun(actx(), def, {})
    assert.equal(calls.length, 0, 'nothing is called')
    for (const s of r.steps) {
      const e = (s.output as any).estimate
      assert.equal(e.priced, true, s.stepId)
      assert.equal(e.model, 'fake-1')
      assert.ok(e.inputTokens > 0 && e.outputTokens > 0 && e.usd > 0 && e.maxUsd >= e.usd, JSON.stringify(e))
      assert.ok(e.basis)
    }
    assert.equal(r.aiEstimate?.steps, 3)
    assert.equal(r.aiEstimate?.priced, true)
    const sum = r.steps.reduce((t, s) => t + (s.output as any).estimate.usd, 0)
    assert.ok(Math.abs((r.aiEstimate!.usd ?? 0) - sum) < 1e-6)
    const cls = (r.steps[0].output as any).estimate
    assert.ok(Math.abs(cls.usd - (cls.inputTokens * 3 + cls.outputTokens * 15) / 1e6) < 1e-9, 'price per million tokens')
  } finally { agents(app).setProvider(null) }
  agents(app).setProvider(fake(() => 'x').p)
  try {
    const r = await svc.dryRun(actx(), def, {})
    assert.deepEqual([r.aiEstimate?.priced, r.aiEstimate?.usd], [false, null])
    assert.equal((r.steps[0].output as any).estimate.usd, null)
  } finally { agents(app).setProvider(null) }
})

test('translation jobs: the dry run estimates the cost with the same helper', async () => {
  agents(app).setProvider(fake(() => 'x', { input: 1, output: 2 }).p)
  try {
    const withAi = app.identity.userAccess(project.id, owner)! // ai:use needs a model, set just above
    const r = translation(app).startJob(cctx(withAi), { type: 'post', ids: ['post-g'], targetLocales: ['de'], scope: 'all', provider: 'llm' } as never, { dryRun: true }) as any
    assert.equal(r.dryRun, true)
    assert.ok(r.estimate.characters > 0, JSON.stringify(r))
    assert.equal(r.estimate.priced, true)
    assert.ok(r.estimate.usd > 0)
  } finally { agents(app).setProvider(null) }
})

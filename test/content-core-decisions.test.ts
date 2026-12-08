// TES-519: three decisions from the content core review.
//  1. Deleting a document cancels its pending single-document schedules (they used to run at their time and fail).
//  2. Deleting a document takes its versions out of open releases (publishing the release used to create it again);
//     a restore from the Trash puts them back into the releases that are still open, and says which were not.
//  3. `set` of a whole localized field with a plain value changes the default locale only (it used to drop the others).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { releases } from '../src/releases/service.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
type Auth = { token?: string }
const act = (actions: unknown[], auth: Auth = {}, extra: Record<string, unknown> = {}) => h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions, ...extra } })
const mutate = (mutations: unknown[], auth: Auth = {}) => h.call('POST', `${P}/data/mutate/production`, { ...auth, body: { mutations } })
const ok = async (p: Promise<{ status: number; text: string; json: any }>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const create = (type: string, id: string, attributes: Record<string, unknown>, publish = true) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } },
  ...(publish ? [{ actionType: 'sanity.action.document.publish', publishedId: id }] : []),
]
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  return { error: r.json.result.isError as boolean, text: r.json.result.content[0].text as string }
}
const doc = async (id: string) => (await ok(h.call('GET', `${P}/data/doc/production/${id}`))).documents[0] ?? null
const at = () => new Date(Date.now() + 3_600_000).toISOString()
const due = () => new Date(Date.now() + 7_200_000)
const schedule = async (documentId: string, action = 'publish') => (await ok(h.call('POST', `${P}/schedules/production`, { body: { documentId, action, at: at() } }))).id as string
const schedules = async (documentId: string) => (await ok(h.call('GET', `${P}/schedules/production?documentId=${documentId}`))).schedules.map((s: any) => `${s.action}:${s.state}`).sort()
const flush = () => (h.app.admin.db as unknown as { flush?: () => void }).flush?.()
const events = async (action: string, target: string) => { flush(); return (await ok(h.call('GET', `/v1/projects/${h.pid}/activity?action=${action}&target=${target}`))).events as any[] }
const inRelease = async (release: string) => (await ok(h.call('GET', `${P}/releases/production/${release}`))).documents.map((d: any) => d.id).sort()
const version = (release: string, id: string, title: string) => [
  { actionType: 'sanity.action.document.version.create', publishedId: id, versionId: `versions.${release}.${id}` },
  { actionType: 'sanity.action.document.edit', publishedId: id, versionId: `versions.${release}.${id}`, patch: { set: { title } } },
]

let admin = ''
test('setup', async () => {
  await ok(h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }] },
    { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug', localized: true }, { name: 'count', type: 'number' }] },
    // TES-609: localized fields inside a named object type, an inline object and array members.
    { name: 'seoMeta', type: 'object', fields: [{ name: 'metaTitle', type: 'string', localized: true }, { name: 'noIndex', type: 'boolean' }] },
    { name: 'hero', type: 'object', fields: [{ name: 'heading', type: 'string', localized: true }] },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'seo', type: 'seoMeta' },
      { name: 'inline', type: 'object', fields: [{ name: 'label', type: 'string', localized: true }, { name: 'meta', type: 'seoMeta' }] },
      { name: 'sections', type: 'array', of: [{ type: 'hero' }, { name: 'cta', type: 'object', fields: [{ name: 'label', type: 'string', localized: true }] }] }] },
  ] } } }))
  await ok(h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovak' }, { id: 'de', title: 'German' }], defaultLanguage: 'en' } } }))
  admin = await h.token(['admin'])
})

// ------------------------------------------------------------------------------------------------ 1. schedules

test('deleting a document cancels its pending schedules, on every delete path, and the activity says why', async () => {
  await ok(act([...create('post', 's1', { title: 'One' }), ...create('post', 's2', { title: 'Two' }), ...create('post', 's3', { title: 'Three' }), ...create('post', 's4', { title: 'Four' }, false)]))
  await ok(act(['s1', 's2', 's3'].map((id) => ({ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { title: 'Edited' } } }))))
  // The delete action.
  const a = await schedule('s1'), b = await schedule('s1', 'unpublish')
  await ok(act([{ actionType: 'sanity.action.document.delete', publishedId: 's1' }]))
  assert.deepEqual(await schedules('s1'), ['publish:cancelled', 'unpublish:cancelled'])
  // Mutations that delete both versions.
  await schedule('s2')
  await ok(mutate([{ delete: { id: 's2' } }, { delete: { id: 'drafts.s2' } }]))
  assert.deepEqual(await schedules('s2'), ['publish:cancelled'])
  // The MCP tool.
  await schedule('s3')
  const tool = await mcp(admin, 'delete_document', { ids: ['s3'], confirm: true })
  assert.equal(tool.error, false, tool.text)
  assert.deepEqual(await schedules('s3'), ['publish:cancelled'])
  // Discarding a draft that was never published deletes the document.
  await schedule('s4')
  await ok(act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.s4' }]))
  assert.deepEqual(await schedules('s4'), ['publish:cancelled'])
  // Nothing is left to run and fail at the scheduled time.
  assert.deepEqual(releases(h.app).runDue(due()).schedules, [])
  // Recorded like a cancellation by hand, with the reason.
  const log = await events('schedule.cancelled', 's1')
  assert.equal(log.length, 2)
  assert.deepEqual(log.map((e) => e.details.scheduleId).sort(), [a, b].sort())
  assert.ok(log.every((e) => e.details.reason === 'document_deleted' && /the document was deleted/.test(e.summary)), JSON.stringify(log[0]))
})

test('a discarded draft cancels the pending publish only; publishing and unpublishing cancel nothing', async () => {
  await ok(act(create('post', 'k1', { title: 'Keep' })))
  await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'k1', patch: { set: { title: 'Draft' } } }]))
  await schedule('k1'); await schedule('k1', 'unpublish')
  await ok(act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.k1' }]))
  assert.deepEqual(await schedules('k1'), ['publish:cancelled', 'unpublish:scheduled'])
  assert.equal((await events('schedule.cancelled', 'k1'))[0].details.reason, 'draft_discarded')
  // A publish by hand deletes the draft too, but the document lives: its schedules stay (and do nothing at their time).
  await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'k1', patch: { set: { title: 'Again' } } }]))
  await schedule('k1')
  await ok(act([{ actionType: 'sanity.action.document.publish', publishedId: 'k1' }]))
  await ok(act([{ actionType: 'sanity.action.document.unpublish', publishedId: 'k1' }]))
  assert.deepEqual(await schedules('k1'), ['publish:cancelled', 'publish:scheduled', 'unpublish:scheduled'])
  // A restore from the Trash does not bring cancelled schedules back.
  await ok(act([{ actionType: 'sanity.action.document.delete', publishedId: 'k1' }]))
  await ok(h.call('POST', `${P}/trash/production/restore`, { body: { id: 'k1' } }))
  assert.deepEqual(await schedules('k1'), ['publish:cancelled', 'publish:cancelled', 'unpublish:cancelled'])
})

// ------------------------------------------------------------------------------------------------ 2. releases

test('deleting a document takes its versions out of open releases; publishing does not create it again', async () => {
  await ok(act([...create('post', 'r1', { title: 'In releases' }), ...create('post', 'r2', { title: 'Stays' })]))
  for (const id of ['spring', 'summer', 'autumn', 'old']) await ok(act([{ actionType: 'sanity.action.release.create', releaseId: id, metadata: { title: `Release ${id}` } }]))
  await ok(act([...version('spring', 'r1', 'Spring title'), ...version('spring', 'r2', 'Spring two'), ...version('summer', 'r1', 'Summer title'), ...version('summer', 'r2', 'Summer two'),
    ...version('autumn', 'r1', 'Autumn title'), ...version('old', 'r1', 'Old title')]))
  await ok(act([{ actionType: 'sanity.action.release.schedule', releaseId: 'summer', publishAt: at() }, { actionType: 'sanity.action.release.archive', releaseId: 'old' }]))

  await ok(act([{ actionType: 'sanity.action.document.delete', publishedId: 'r1' }]))
  assert.deepEqual(await inRelease('spring'), ['r2'])
  assert.deepEqual(await inRelease('summer'), ['r2'], 'a scheduled release loses it too and stays scheduled')
  assert.deepEqual(await inRelease('autumn'), [])
  assert.deepEqual(await inRelease('old'), ['r1'], 'an archived release is not open: it keeps its record')
  assert.equal((await ok(h.call('GET', `${P}/releases/production/membership`))).documents.r1, undefined)
  // The release's activity names the version that left.
  const left = await events('release.document_removed', 'spring')
  assert.equal(left.length, 1)
  assert.equal(left[0].details.documentId, 'r1')
  assert.equal(left[0].details.reason, 'document_deleted')
  assert.match(left[0].summary, /the document was deleted/)

  // Publishing the release publishes the rest and does not bring the deleted document back.
  const pub = await ok(act([{ actionType: 'sanity.action.release.publish', releaseId: 'spring' }]))
  assert.deepEqual(pub.releases[0].results.map((x: any) => x.id), ['r2'])
  assert.equal(await doc('r1'), null)
  assert.equal((await doc('r2')).title, 'Spring two')
  await ok(act([{ actionType: 'sanity.action.release.archive', releaseId: 'autumn' }, { actionType: 'sanity.action.release.delete', releaseId: 'autumn' }]))
})

test('a restore from the Trash puts the versions back into the releases that are still open, and warns about the others', async () => {
  // The Trash item shows what a restore will do: summer is still open; spring was published, autumn deleted.
  const item = await ok(h.call('GET', `${P}/trash/production/r1`))
  assert.deepEqual(item.releases.restored, [{ releaseId: 'summer', title: 'Release summer' }])
  assert.deepEqual(item.releases.skipped.map((s: any) => `${s.releaseId}:${s.reason}`).sort(), ['autumn:deleted', 'spring:published'])
  // Denied: a reader cannot restore, and nothing comes back.
  const reader = await h.token(['content:read'])
  assert.equal((await h.call('POST', `${P}/trash/production/restore`, { token: reader, body: { id: 'r1' } })).status, 403)
  assert.deepEqual(await inRelease('summer'), ['r2'])
  // A dry run reports the same and writes nothing.
  const dry = await ok(h.call('POST', `${P}/trash/production/restore`, { body: { id: 'r1', dryRun: true } }))
  assert.deepEqual(dry.releases.restored.map((r: any) => r.releaseId), ['summer'])
  assert.equal(dry.warnings[0].code, 'release_versions_not_restored')
  assert.deepEqual(await inRelease('summer'), ['r2'])

  const r = await ok(h.call('POST', `${P}/trash/production/restore`, { body: { id: 'r1' } }))
  assert.equal(r.restoredAs, 'published')
  assert.deepEqual(r.releases.restored, [{ releaseId: 'summer', title: 'Release summer' }])
  assert.deepEqual(r.releases.skipped.map((s: any) => s.releaseId).sort(), ['autumn', 'spring'])
  assert.equal(r.warnings.length, 1)
  assert.equal(r.warnings[0].code, 'release_versions_not_restored')
  assert.match(r.warnings[0].message, /“Release spring” \(the release was published\)/)
  assert.match(r.warnings[0].message, /autumn \(the release was deleted\)/)
  // The version is back as it was, in the release that is still scheduled; the published release is untouched.
  assert.deepEqual(await inRelease('summer'), ['r1', 'r2'])
  assert.equal((await ok(h.call('GET', `${P}/releases/production/summer/documents/r1`))).document.title, 'Summer title')
  assert.deepEqual(await inRelease('spring'), ['r2'])
  assert.equal((await doc('r1')).title, 'In releases')
  const back = await events('release.document_added', 'summer')
  const restored = back.filter((e) => e.details.reason === 'document_restored')
  assert.equal(restored.length, 1)
  assert.equal(restored[0].details.documentId, 'r1')
  assert.match(restored[0].summary, /restored from the Trash/)
  // The scheduled release publishes both at its time.
  const run = releases(h.app).runDue(due())
  assert.deepEqual(run.releases, [{ id: 'summer', ok: true }])
  assert.equal((await doc('r1')).title, 'Summer title')
})

test('a restore without release versions has no releases and no warning; bulk restores report per document', async () => {
  await ok(act([...create('post', 'b1', { title: 'B1' }), ...create('post', 'b2', { title: 'B2' }), { actionType: 'sanity.action.release.create', releaseId: 'winter', metadata: { title: 'Winter' } }, ...version('winter', 'b1', 'Winter b1')]))
  await ok(act([{ actionType: 'sanity.action.document.delete', publishedId: 'b1' }, { actionType: 'sanity.action.document.delete', publishedId: 'b2' }]))
  assert.deepEqual(await inRelease('winter'), [])
  const tool = await mcp(admin, 'restore_deleted_document', { ids: ['b1', 'b2'] })
  assert.equal(tool.error, false, tool.text)
  const results = JSON.parse(tool.text).results
  assert.deepEqual(results.find((x: any) => x.id === 'b1').releases, { restored: [{ releaseId: 'winter', title: 'Winter' }], skipped: [] })
  assert.equal(results.find((x: any) => x.id === 'b1').warnings, undefined)
  assert.equal(results.find((x: any) => x.id === 'b2').releases, undefined)
  assert.deepEqual(await inRelease('winter'), ['b1'])
})

// ------------------------------------------------------------------------------------------------ 3. localized set

test('set of a whole localized field: a plain value is the default locale, an object is exactly its locales', async () => {
  const fresh = async (id: string) => { await ok(act(create('note', id, { title: { en: 'Hello', sk: 'Ahoj', de: 'Hallo' }, slug: { en: { current: `hello-${id}` }, sk: { current: `ahoj-${id}` } }, count: 1 }, false))); return id }
  const title = async (id: string) => (await doc(`drafts.${id}`)).title
  // The HTTP mutation.
  await fresh('l1')
  await ok(mutate([{ patch: { id: 'drafts.l1', set: { title: 'Hi' } } }]))
  assert.deepEqual(await title('l1'), { en: 'Hi', sk: 'Ahoj', de: 'Hallo' })
  // The edit action.
  await fresh('l2')
  await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'l2', patch: { set: { title: 'Hi', count: 2 } } }]))
  assert.deepEqual(await title('l2'), { en: 'Hi', sk: 'Ahoj', de: 'Hallo' })
  assert.equal((await doc('drafts.l2')).count, 2)
  // The MCP tool.
  await fresh('l3')
  const tool = await mcp(admin, 'edit_document', { id: 'l3', set: { title: 'Hi', slug: 'hi-there' } })
  assert.equal(tool.error, false, tool.text)
  assert.deepEqual(await title('l3'), { en: 'Hi', sk: 'Ahoj', de: 'Hallo' })
  // A plain value of a field that is an object itself (a slug) goes to the default locale too.
  assert.deepEqual((await doc('drafts.l3')).slug, { en: { _type: 'slug', current: 'hi-there' }, sk: { _type: 'slug', current: 'ahoj-l3' } })
  // An object of locales replaces the field with exactly those locales (the Studio saves fields this way).
  await ok(mutate([{ patch: { id: 'drafts.l3', set: { title: { en: 'One', sk: 'Jeden' } } } }]))
  assert.deepEqual(await title('l3'), { en: 'One', sk: 'Jeden' })
  // One locale by its path, and unset, work as before.
  await ok(mutate([{ patch: { id: 'drafts.l3', set: { 'title.de': 'Eins' }, unset: ['title.sk'] } }]))
  assert.deepEqual(await title('l3'), { en: 'One', de: 'Eins' })
  // A field without a value yet, and a create, take the plain value as the default locale.
  await ok(act(create('note', 'l4', { count: 1 }, false)))
  await ok(mutate([{ patch: { id: 'drafts.l4', set: { title: 'First' } } }]))
  assert.deepEqual(await title('l4'), { en: 'First' })
  // A release version is patched the same way.
  await ok(act([{ actionType: 'sanity.action.document.publish', publishedId: 'l1' }, { actionType: 'sanity.action.release.create', releaseId: 'loc', metadata: { title: 'Loc' } },
    { actionType: 'sanity.action.document.version.create', publishedId: 'l1', versionId: 'versions.loc.l1' },
    { actionType: 'sanity.action.document.edit', publishedId: 'l1', versionId: 'versions.loc.l1', patch: { set: { title: 'In release' } } }]))
  assert.deepEqual((await ok(h.call('GET', `${P}/releases/production/loc/documents/l1`))).document.title, { en: 'In release', sk: 'Ahoj', de: 'Hallo' })
})

test('TES-609: a plain set on a nested localized field changes the default locale only, on every write path', async () => {
  const both = (en: string) => ({ en, sk: `${en}-sk` })
  const fresh = async (id: string) => {
    await ok(act(create('page', id, { title: both('T'), seo: { metaTitle: both('M'), noIndex: false }, inline: { label: both('L'), meta: { metaTitle: both('IM') } },
      sections: [{ _key: 'h1', _type: 'hero', heading: both('H') }, { _key: 'c1', _type: 'cta', label: both('C') }] }, false)))
    return id
  }
  const draft = (id: string) => doc(`drafts.${id}`)
  // The HTTP mutation: a named object type, an inline object, an object in an object, array members by key and index.
  await fresh('n1')
  await ok(mutate([{ patch: { id: 'drafts.n1', set: { 'seo.metaTitle': 'M2', 'inline.label': 'L2', 'inline.meta.metaTitle': 'IM2',
    'sections[_key=="h1"].heading': 'H2', 'sections[1].label': 'C2', 'seo.noIndex': true } } }]))
  let d = await draft('n1')
  assert.deepEqual(d.seo, { _type: 'seoMeta', metaTitle: { en: 'M2', sk: 'M-sk' }, noIndex: true })
  assert.deepEqual(d.inline.label, { en: 'L2', sk: 'L-sk' })
  assert.deepEqual(d.inline.meta.metaTitle, { en: 'IM2', sk: 'IM-sk' })
  assert.deepEqual(d.sections.map((x: any) => x.heading ?? x.label), [{ en: 'H2', sk: 'H-sk' }, { en: 'C2', sk: 'C-sk' }])
  // An object of locales still replaces the nested field with exactly those locales; a locale path sets one locale.
  await ok(mutate([{ patch: { id: 'drafts.n1', set: { 'seo.metaTitle': { sk: 'Len' }, 'sections[_key=="c1"].label.sk': 'C3' } } }]))
  d = await draft('n1')
  assert.deepEqual(d.seo.metaTitle, { sk: 'Len' })
  assert.deepEqual(d.sections[1].label, { en: 'C2', sk: 'C3' })
  // The top-level case is unchanged.
  await ok(mutate([{ patch: { id: 'drafts.n1', set: { title: 'T2' } } }]))
  assert.deepEqual((await draft('n1')).title, { en: 'T2', sk: 'T-sk' })
  // The edit action (what automations' content steps send).
  await fresh('n2')
  await ok(act([{ actionType: 'sanity.action.document.edit', publishedId: 'n2', patch: { set: { 'seo.metaTitle': 'M2', 'sections[_key=="h1"].heading': 'H2' } } }]))
  d = await draft('n2')
  assert.deepEqual(d.seo.metaTitle, { en: 'M2', sk: 'M-sk' })
  assert.deepEqual(d.sections[0].heading, { en: 'H2', sk: 'H-sk' })
  // The MCP tool.
  await fresh('n3')
  const tool = await mcp(admin, 'edit_document', { id: 'n3', set: { 'seo.metaTitle': 'M2', 'sections[_key=="c1"].label': 'C2' } })
  assert.equal(tool.error, false, tool.text)
  d = await draft('n3')
  assert.deepEqual(d.seo.metaTitle, { en: 'M2', sk: 'M-sk' })
  assert.deepEqual(d.sections[1].label, { en: 'C2', sk: 'C-sk' })
  // A nested field without languages yet takes the plain value as the default locale; a whole object is normalized as before.
  await ok(act(create('page', 'n4', { title: both('T') }, false)))
  await ok(mutate([{ patch: { id: 'drafts.n4', set: { 'seo.metaTitle': 'First' } } }]))
  assert.deepEqual((await draft('n4')).seo.metaTitle, { en: 'First' })
  await ok(mutate([{ patch: { id: 'drafts.n4', set: { seo: { metaTitle: 'Whole' } } } }]))
  assert.deepEqual((await draft('n4')).seo.metaTitle, { en: 'Whole' })
})

test('TES-609: a default language id with a hyphen (pt-BR) works for plain and locale paths, top-level and nested', async () => {
  await ok(h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [{ id: 'pt-BR', title: 'Português' }, { id: 'en', title: 'English' }], defaultLanguage: 'pt-BR' }, force: true } }))
  await ok(act(create('page', 'br1', { title: { 'pt-BR': 'Olá', en: 'Hello' }, seo: { metaTitle: { 'pt-BR': 'M', en: 'M-en' } }, sections: [{ _key: 'h1', _type: 'hero', heading: { 'pt-BR': 'H', en: 'H-en' } }] }, false)))
  await ok(mutate([{ patch: { id: 'drafts.br1', set: { title: 'Oi', 'seo.metaTitle': 'M2', 'sections[_key=="h1"].heading': 'H2' } } }]))
  let d = await doc('drafts.br1')
  assert.deepEqual(d.title, { 'pt-BR': 'Oi', en: 'Hello' })
  assert.deepEqual(d.seo.metaTitle, { 'pt-BR': 'M2', en: 'M-en' })
  assert.deepEqual(d.sections[0].heading, { 'pt-BR': 'H2', en: 'H-en' })
  // The locale path itself, set and unset.
  await ok(mutate([{ patch: { id: 'drafts.br1', set: { 'seo.metaTitle.pt-BR': 'M3' }, unset: ['title.en'] } }]))
  d = await doc('drafts.br1')
  assert.deepEqual(d.seo.metaTitle, { 'pt-BR': 'M3', en: 'M-en' })
  assert.deepEqual(d.title, { 'pt-BR': 'Oi' })
})

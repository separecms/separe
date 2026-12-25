// TES-457, TES-549: transcripts and AI tags in the Studio, desktop and 375 px. The server's LLM is a tiny
// OpenAI-compatible mock in the test process (/chat/completions for the image tags, /audio/transcriptions for the
// transcript), so this spec starts its own throwaway server (the seeded server's Server admin › AI must
// stay untouched). Flows: Transcribe on an audio field, edit a line, captions in the player, the draft and its WebVTT;
// a private dataset refuses to send its media; tags for new uploads; AI for a selection; the file
// page's ✨ AI menu (TES-837): Fill missing metadata and a field's ✨ come back for review, Save writes them.
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { request, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'
import { png } from '../support/png.ts'

let mock: Server
let server: ChildProcess | null = null
let url = ''
let PID = ''
let auth = { cookie: '', csrf: '' }
const calls: { path: string; body: string }[] = []
/** SEPARE_E2E_SHOTS=<dir> saves screenshots of the new screens (reviews, docs). */
const SHOTS = process.env.SEPARE_E2E_SHOTS ?? ''

const TRANSCRIPT = { text: ' Welcome to the show. Today we talk about content. ', language: 'english', duration: 2,
  segments: [{ id: 0, start: 0, end: 1, text: ' Welcome to the show.' }, { id: 1, start: 1, end: 2, text: ' Today we talk about content.' }] }

/** A 2 s 8 kHz mono WAV; `salt` makes the bytes (and so the asset id) unique per test. */
function wav(salt: string): Buffer {
  const n = 16000, b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8, 'latin1')
  b.write('fmt ', 12, 'latin1'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34)
  b.write('data', 36, 'latin1'); b.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 330 * i) / 8000) * 6000), 44 + i * 2)
  for (let i = 0; i < salt.length; i++) b.writeInt16LE(salt.charCodeAt(i), 44 + i * 2)
  return b
}

test.beforeAll(async () => {
  mock = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1')
      calls.push({ path: req.url ?? '', body })
      res.setHeader('content-type', 'application/json')
      if (req.url?.endsWith('/audio/transcriptions')) { res.end(JSON.stringify(TRANSCRIPT)); return }
      // /chat/completions: structured output filled from the request's JSON schema (tags, alt text, a focal point).
      const schema = (() => { try { return JSON.parse(body).response_format?.json_schema?.schema } catch { return null } })()
      const fill = (x: any): unknown => x?.type === 'object' ? Object.fromEntries(Object.entries(x.properties ?? {}).map(([k, v]) => [k, fill(v)]))
        : x?.type === 'array' ? ['harbour', 'fishing boats', 'blue sky'] : x?.type === 'number' ? 0.4 : x?.type === 'string' ? 'Fishing boats in a small harbour' : null
      res.end(JSON.stringify({ model: 'e2e-vision-1', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(fill(schema) ?? { tags: ['harbour', 'fishing boats', 'blue sky'] }) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 900, completion_tokens: 12, cost: 0.0004 } }))
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  const llm = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
  const name = uid('media-ai-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, SEPARE_UPDATE_CHECK: '0', SEPARE_CONFIG: 'e2e/support/media-ai.config.mjs', SEPARE_SECRET_KEY: Buffer.alloc(32, 9).toString('base64') },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the media-ai server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@media-ai.test', password: 'owner-password-1', projectName: 'Podcast' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await apiFor()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  // The server's LLM: the mock as a custom endpoint, with a Transcription model of its own (Use for › Transcription).
  await ok(api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: llm }], models: [{ provider: 'main', model: 'e2e-vision-1' }], secrets: { main: { apiKey: 'sk-e2e-media-ai-0123456789' } } } }))
  await ok(api.patch('/v1/instance/ai', { data: { purposes: { transcription: [{ provider: 'main', model: 'whisper-1' }] } } }))
  await ok(api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } }))
  await ok(api.post(`/v1/projects/${PID}/datasets`, { data: { name: 'vault', visibility: 'private' } }))
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [{ name: 'episode', type: 'document', title: 'Episode', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'audio', type: 'audio', title: 'Audio' }] }] } }))
  await api.dispose()
  await ctx.dispose()
})
test.afterAll(async () => {
  if (server && server.exitCode === null) server.kill('SIGTERM')
  await new Promise<void>((r) => mock.close(() => r()))
})

const apiFor = () => request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
async function signedIn(browser: Browser, mobile: boolean): Promise<{ context: BrowserContext; page: Page }> {
  const [name, value] = auth.cookie.split('=')
  const context = await browser.newContext({ baseURL: url, viewport: mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile })
  await context.addCookies([{ name, value, url }])
  return { context, page: await context.newPage() }
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const shot = async (page: Page, name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, name), fullPage: false }) } }

async function episode(api: APIRequestContext, dataset: string, tag: string) {
  const up = await api.post(`/p/${PID}/v1/assets/files/${dataset}?filename=${tag}.wav`, { data: wav(tag), headers: { 'content-type': 'audio/wav' } })
  expect(up.ok(), await up.text()).toBe(true)
  const asset = (await up.json()).document as { _id: string }
  const id = `ep-${tag}`
  const r = await api.post(`/p/${PID}/v1/data/actions/${dataset}`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'episode', title: `Episode ${tag}`, audio: { _type: 'audio', asset: { _type: 'reference', _ref: asset._id } } } }] } })
  expect(r.ok(), await r.text()).toBe(true)
  return id
}

test('transcripts: Transcribe on an audio field, edit a line, captions in the player; the draft and its WebVTT', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const api = await apiFor()
  const { context, page } = await signedIn(browser, mobile)
  try {
    const tag = uid('t')
    const id = await episode(api, 'production', tag)
    await page.goto(`/admin/p/${PID}/production/content/episode/${id}`)
    const panel = page.getByTestId('audio-transcript')
    await panel.scrollIntoViewIfNeeded()
    await expect(panel).toContainText('No transcript yet')
    const before = calls.filter((c) => c.path.endsWith('/audio/transcriptions')).length
    await panel.getByTestId('transcribe').click()
    await expect(panel.getByTestId('transcript-line')).toHaveCount(2)
    const sent = calls.filter((c) => c.path.endsWith('/audio/transcriptions'))
    expect(sent.length).toBe(before + 1)
    expect(sent.at(-1)!.body).toContain('name="model"\r\n\r\nwhisper-1')
    await expect(panel.getByLabel('Line 1 text')).toHaveValue('Welcome to the show.')
    await expect(panel.getByLabel('Language')).toHaveValue('en')
    await panel.getByLabel('Line 2 text').fill('Today we talk about structured content.')
    // The player shows the lines as captions (on by default).
    const player = page.getByTestId('audio-player')
    await expect(player.getByTestId('audio-captions-toggle')).toHaveAttribute('aria-pressed', 'true')
    await expect(player.getByTestId('audio-caption')).toBeVisible()
    if (mobile) await noOverflow(page)
    await shot(page, `transcript-${mobile ? 'mobile' : 'desktop'}.png`)

    // Saved with the draft: the edited line and the text built from the lines; the WebVTT route serves them.
    await expect.poll(async () => (await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${id}`)).json()).documents?.[0]?.audio?.transcript?.segments?.[1]?.text, { timeout: 15_000 })
      .toBe('Today we talk about structured content.')
    const draft = (await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${id}`)).json()).documents[0]
    expect(draft.audio.transcript.text).toBe('Welcome to the show. Today we talk about structured content.')
    const vtt = await api.get(`/p/${PID}/v1/transcripts/production/${id}.vtt?field=audio&perspective=drafts`)
    expect(vtt.status()).toBe(200)
    expect(await vtt.text()).toContain('00:00:01.000 --> 00:00:02.000\nToday we talk about structured content.')
  } finally { await context.close(); await api.dispose() }
})

test('transcripts: a private dataset does not send its media until Settings › AI allows it', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the same panel; the 375 px layout is covered above')
  const api = await apiFor()
  const { context, page } = await signedIn(browser, false)
  try {
    const id = await episode(api, 'vault', uid('v'))
    await page.goto(`/admin/p/${PID}/vault/content/episode/${id}`)
    const panel = page.getByTestId('audio-transcript')
    await panel.scrollIntoViewIfNeeded()
    await expect(panel.getByTestId('transcribe-unavailable')).toContainText('Not sent from a private dataset')
    await expect(panel.getByTestId('transcribe')).toBeDisabled()
    // The project admin allows it in Settings › AI › Advanced.
    await page.goto(`/admin/p/${PID}/vault/settings/ai`)
    // Under Advanced, which starts open only when something in it is in use.
    const advanced = page.getByTestId('ai-advanced')
    await expect(advanced).toBeVisible()
    if (!(await advanced.getAttribute('data-open'))) await page.getByTestId('ai-advanced-toggle').click()
    const sw = page.getByTestId('ai-private-media-switch')
    await sw.scrollIntoViewIfNeeded()
    await expect(sw).toHaveAttribute('aria-checked', 'false')
    await sw.click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(async () => (await (await api.get(`/v1/projects/${PID}/ai`)).json()).settings.privateMedia).toBe(true)
    await page.goto(`/admin/p/${PID}/vault/content/episode/${id}`)
    await page.getByTestId('audio-transcript').getByTestId('transcribe').click()
    await expect(page.getByTestId('audio-transcript').getByTestId('transcript-line')).toHaveCount(2)
  } finally {
    await api.patch(`/v1/projects/${PID}/ai`, { data: { privateMedia: false } })
    await context.close(); await api.dispose()
  }
})

/** The project's tags for new uploads (Settings › Media › AI tags for new images). */
const tagUploads = async (api: APIRequestContext, onUpload: string) => { const r = await api.patch(`/v1/projects/${PID}`, { data: { settings: { media: { aiTags: { onUpload, max: 8, perDay: 200 } } } } }); expect(r.ok(), await r.text()).toBe(true) }

test('AI tags for new images: the setting, the suggestions of an upload, add one, then all; the filter; dismiss', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the Studio is desktop first')
  const api = await apiFor()
  const { context, page } = await signedIn(browser, false)
  const upload = async (prefix: string) => {
    const up = await api.post(`/p/${PID}/v1/assets/images/production?filename=${uid(prefix)}.png`, { data: png(96, 64), headers: { 'content-type': 'image/png' } })
    expect(up.ok(), await up.text()).toBe(true)
    return (await up.json()).document._id as string
  }
  try {
    // The setting is off until an admin chooses.
    await page.goto(`/admin/p/${PID}/production/settings/media`)
    const mode = page.getByTestId('media-ai-tags')
    await mode.scrollIntoViewIfNeeded()
    await expect(mode).toContainText('Off')
    await tagUploads(api, 'suggest')

    const id = await upload('harbour-')
    const tags = async () => (await (await api.get(`/p/${PID}/v1/data/doc/production/${id}`)).json()).documents[0].tags ?? []
    // The background job tags it within seconds; the suggestion is not written to the asset.
    await expect.poll(async () => (await (await api.get(`/p/${PID}/v1/assets/production?suggested=1`)).json()).assets.map((a: { _id: string }) => a._id), { timeout: 30_000 }).toContain(id)
    expect(await tags()).toEqual([])
    await page.goto(`/admin/p/${PID}/production/media/${id}`)
    const section = page.getByTestId('asset-suggested-tags')
    await expect(section).toContainText('harbour')
    await shot(page, 'suggested-tags-desktop.png')
    await section.getByRole('button', { name: 'Add tag harbour' }).click()
    await expect(section).not.toContainText('harbour')
    await section.getByRole('button', { name: 'Add all' }).click()
    await expect(section).toHaveCount(0)
    expect(await tags()).toEqual([]) // in the form, not saved
    await page.getByTestId('asset-save').click()
    await expect.poll(tags).toEqual(['harbour', 'fishing boats', 'blue sky'])

    // Another one is dismissed.
    const other = await upload('pier-')
    await expect.poll(async () => (await (await api.get(`/p/${PID}/v1/assets/production?suggested=1`)).json()).total, { timeout: 30_000 }).toBe(1)
    await page.goto(`/admin/p/${PID}/production/media/${other}`)
    await page.getByTestId('asset-suggested-tags').getByRole('button', { name: 'Dismiss' }).click()
    await expect(page.getByTestId('asset-suggested-tags')).toHaveCount(0)
    await expect.poll(async () => (await (await api.get(`/p/${PID}/v1/assets/production?suggested=1`)).json()).total).toBe(0)
  } finally { await tagUploads(api, 'off'); await context.close(); await api.dispose() }
})

test('AI for a selection: fills only what is empty and saves it', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the Studio is desktop first')
  const api = await apiFor()
  const { context, page } = await signedIn(browser, false)
  try {
    const names = [uid('bulk-a-'), uid('bulk-b-')]
    const ids: string[] = []
    for (const n of names) {
      const up = await api.post(`/p/${PID}/v1/assets/images/production?filename=${n}.png`, { data: png(96, 64), headers: { 'content-type': 'image/png' } })
      ids.push((await up.json()).document._id)
    }
    const doc = async (id: string) => (await (await api.get(`/p/${PID}/v1/data/doc/production/${id}`)).json()).documents[0]
    const kept = await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [{ patch: { id: ids[1], set: { altText: 'Written by a person' } } }] } })
    expect(kept.ok(), await kept.text()).toBe(true)
    await page.goto(`/admin/p/${PID}/production/media`)
    for (const n of names) await page.getByRole('checkbox', { name: `Select ${n}.png` }).click()
    await page.getByTestId('bulk-more').click()
    await page.getByTestId('bulk-ai').click()
    const dialog = page.getByTestId('bulk-ai-dialog')
    if (await dialog.getByTestId('bulk-ai-altText').getAttribute('aria-checked') !== 'true') await dialog.getByTestId('bulk-ai-altText').click()
    if (await dialog.getByTestId('bulk-ai-tags').getAttribute('aria-checked') !== 'true') await dialog.getByTestId('bulk-ai-tags').click()
    await shot(page, 'bulk-ai-desktop.png')
    await dialog.getByTestId('bulk-ai-start').click()
    await expect(dialog.getByTestId('bulk-ai-progress')).toContainText('Finished: 2 images filled in.', { timeout: 30_000 })
    expect(await doc(ids[0])).toMatchObject({ altText: 'Fishing boats in a small harbour', tags: ['harbour', 'fishing boats', 'blue sky'] })
    expect(await doc(ids[1])).toMatchObject({ altText: 'Written by a person', tags: ['harbour', 'fishing boats', 'blue sky'] })
  } finally { await context.close(); await api.dispose() }
})

// TES-837: the AI area of a media file's page. The ✨ AI menu lists the registry's actions (alt text, title and
// description, tags, focal point); Fill missing metadata runs them for the empty fields and shows one
// review; accepted values go
// into the form and only Save writes them. A field's ✨ runs one action; Reject leaves the form as it was. A file of a
// private dataset says why AI is off.
test('the file page: Fill missing metadata and a field\'s ✨ come back for review; Save writes them; a private dataset says why AI is off', async ({ browser }, info) => {
  test.skip(info.project.name === 'mobile', 'the Studio is desktop first')
  const api = await apiFor()
  const { context, page } = await signedIn(browser, false)
  try {
    const up = await api.post(`/p/${PID}/v1/assets/images/production?filename=${uid('boats-')}.png`, { data: png(96, 64), headers: { 'content-type': 'image/png' } })
    expect(up.ok(), await up.text()).toBe(true)
    const asset = (await up.json()).document as { _id: string }
    const stored = async () => (await (await api.get(`/p/${PID}/v1/data/doc/production/${asset._id}`)).json()).documents[0]
    await page.goto(`/admin/p/${PID}/production/media/${asset._id}`)
    await page.getByTestId('asset-ai-menu').click()
    await expect(page.getByTestId('asset-ai-fill-missing')).toBeVisible()
    await expect(page.getByTestId('asset-ai-action-core.alt-text')).toBeVisible()
    await expect(page.getByTestId('asset-ai-action-core.title-description')).toBeVisible()
    await expect(page.getByTestId('asset-ai-fill-missing')).toContainText('Alt text, Title, Description, Tags, Focal point')
    await expect(page.getByTestId('asset-ai-action-core.tags')).toBeVisible()
    await expect(page.getByTestId('asset-ai-action-core.focal-point')).toBeVisible()
    await page.getByTestId('asset-ai-fill-missing').click()
    const review = page.getByTestId('asset-ai-review')
    await expect(review).toContainText('Fishing boats in a small harbour')
    await expect(review).toContainText('harbour, fishing boats, blue sky')
    await expect(review).toContainText('Focal point 40% × 40%')
    // The title and the description come from the core describeImage action (one diff each).
    await expect(review.getByText('Title', { exact: true })).toBeVisible()
    await expect(review.getByText('Description', { exact: true })).toBeVisible()
    await expect(review).not.toContainText('No AI action fills')
    expect(calls.some((c) => c.path.endsWith('/chat/completions') && c.body.includes('__title') && c.body.includes('__description'))).toBe(true)
    await shot(page, 'asset-ai-review-desktop.png')
    await review.getByTestId('ai-assist-accept').click()
    await expect(review).toBeHidden()
    await expect(page.locator('#asset-alt')).toHaveValue('Fishing boats in a small harbour')
    await expect(page.locator('#asset-title')).toHaveValue('Fishing boats in a small harbour')
    await expect(page.locator('#asset-desc')).toHaveValue('Fishing boats in a small harbour')
    await expect(page.getByTestId('asset-hotspot-summary')).toContainText('Focal point 40% × 40%')
    expect((await stored()).altText ?? '').toBe('') // accepted into the form, not saved
    expect((await stored()).title ?? '').toBe('')
    await page.getByTestId('asset-save').click()
    await expect(page.getByText('File details saved')).toBeVisible()
    await expect.poll(async () => { const d = await stored(); return { alt: d.altText, title: d.title, description: d.description, tags: d.tags, x: d.hotspot?.x } })
      .toEqual({ alt: 'Fishing boats in a small harbour', title: 'Fishing boats in a small harbour', description: 'Fishing boats in a small harbour', tags: ['harbour', 'fishing boats', 'blue sky'], x: 0.4 })
    // The ✨ next to Title asks the core action for the title only; accepting fills the form, the description stays.
    await page.locator('#asset-title').fill('Boats')
    await page.locator('#asset-desc').fill('Kept')
    await page.locator('[data-testid=asset-field-ai][data-field=title]').click()
    await expect(page.getByRole('menuitem', { name: /Generate title and description/ })).toHaveCount(0) // named for the field it fills from here
    await page.getByRole('menuitem', { name: 'Generate title', exact: true }).click()
    await expect(review).toContainText('Fishing boats in a small harbour')
    await expect(review.getByText('Description', { exact: true })).toHaveCount(0)
    await review.getByTestId('ai-assist-accept').click()
    await expect(review).toBeHidden()
    await expect(page.locator('#asset-title')).toHaveValue('Fishing boats in a small harbour')
    await expect(page.locator('#asset-desc')).toHaveValue('Kept')
    await page.getByTestId('asset-save-bar').getByRole('button', { name: 'Reset' }).click()

    // A field's ✨: one action for that field, shown against the unsaved value; Reject keeps the form as it is.
    await page.locator('#asset-alt').fill('Boats')
    await page.locator('[data-testid=asset-field-ai][data-field=altText]').click()
    await page.getByRole('menuitem', { name: /Generate alt text/ }).click()
    await expect(review).toContainText('Fishing boats in a small harbour')
    await review.getByRole('button', { name: 'Reject' }).click()
    await expect(review).toBeHidden()
    await expect(page.locator('#asset-alt')).toHaveValue('Boats')
    await page.getByTestId('asset-save-bar').getByRole('button', { name: 'Reset' }).click()
    await expect(page.locator('#asset-alt')).toHaveValue('Fishing boats in a small harbour')

    // A private dataset that may not send its files: the menu says why and where to allow it.
    const vault = await api.post(`/p/${PID}/v1/assets/images/vault?filename=${uid('vault-')}.png`, { data: png(64, 40), headers: { 'content-type': 'image/png' } })
    expect(vault.ok(), await vault.text()).toBe(true)
    await page.goto(`/admin/p/${PID}/vault/media/${((await vault.json()).document as { _id: string })._id}`)
    await page.getByTestId('asset-ai-menu').click()
    await expect(page.getByTestId('asset-ai-off')).toContainText('private dataset')
    await expect(page.getByTestId('asset-ai-fill-missing')).toHaveCount(0)
  } finally { await context.close(); await api.dispose() }
})

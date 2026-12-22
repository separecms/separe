// TES-482 (N3): mentions of people in page text. Typing "@" in a Notion-style page lists the people who may read it,
// picking one inserts a chip with their name (the stored value is the user id only), the person finds the mention
// under the bell and opens the page at its block, and a mention of someone no longer in the project shows "Former
// member". Each run creates its own project with the comments part off (page mentions notify without it) and a second
// person to mention. Runs at desktop width and at 375 px (the "@" menu is a bottom sheet there).
// SEPARE_E2E_SHOTS=<folder> saves screenshots of the menu, the chip and the bell.
import { test, expect, uid, adminApi, seeded, type APIRequestContext } from '../support/fixtures.ts'
import type { Browser, Page, Locator } from '@playwright/test'

const DS = 'production'
const PASSWORD = 'mentions-e2e-password-1'
const SHOTS = process.env.SEPARE_E2E_SHOTS

const schema = { types: [
  // A Notion-style page: people can be mentioned in its body by default.
  { name: 'wiki', type: 'document', title: 'Wiki page', editor: { mode: 'document', icon: true }, fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }] },
  ] },
] }

let PID = ''
let api: APIRequestContext
let nora = { email: '', id: '', name: 'Nora Notified' }

test.beforeAll(async () => {
  api = await adminApi()
  const created = await api.post('/v1/projects', { data: { name: uid('People ') } })
  expect(created.status(), await created.text()).toBe(201)
  PID = (await created.json()).project.id
  expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  const s = await api.put(`/v1/projects/${PID}/schema`, { data: schema })
  expect(s.status(), await s.text()).toBe(200)
  // TES-482 (N3): page mentions notify whether or not the comments part is on: it stays off here.
  expect((await api.patch(`/v1/projects/${PID}/modules`, { data: { modules: { 'workspace.comments': false } } })).ok()).toBe(true)
  const email = `${uid('nora-')}@example.com`
  const u = await api.post('/v1/instance/users', { data: { email, name: nora.name, password: PASSWORD } })
  expect(u.status(), await u.text()).toBe(201)
  nora = { ...nora, email, id: (await u.json()).user.id }
  const m = await api.post(`/v1/projects/${PID}/members`, { data: { email, role: 'viewer' } })
  expect(m.status(), await m.text()).toBeLessThan(300)
})
test.afterAll(async () => {
  await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  await api.dispose()
})

async function create(attributes: Record<string, unknown>) {
  const id = uid('wiki-')
  const r = await api.post(`/p/${PID}/v1/data/actions/${DS}`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'wiki', ...attributes } }] } })
  expect(r.ok(), await r.text()).toBe(true)
  return id
}
const draft = async (id: string) => (await (await api.get(`/p/${PID}/v1/data/doc/${DS}/drafts.${id}`)).json()).documents?.[0] ?? null
async function open(page: Page, id: string, query = '') {
  await page.goto(`/admin/p/${PID}/${DS}/content/wiki/${id}${query}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
}
const saved = (page: Page) => expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
const bodyEditor = (page: Page): Locator => page.getByTestId('pt-page-editor').locator('[contenteditable=true]')
const people = (doc: any) => (doc?.body ?? []).flatMap((b: any) => (b.children ?? []).filter((c: any) => c._type === 'mention' && 'user' in c))
async function signIn(browser: Browser, email: string) {
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(r.ok(), await r.text()).toBe(true)
  return ctx.newPage()
}
/** With SEPARE_E2E_SHOTS=<folder>: a screenshot at 375 px (mobile) or 1280 px (desktop). */
async function shot(page: Page, name: string) {
  if (!SHOTS) return
  const mobile = test.info().project.name === 'mobile'
  if (!mobile) await page.setViewportSize({ width: 1280, height: 860 })
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOTS}/${name}-${mobile ? 375 : 1280}.png` })
}

test('@ lists the people who may read the page; the chip shows the name, the id is stored; the person finds it under the bell', async ({ page, browser }) => {
  const title = uid('Launch plan ')
  const id = await create({ title, icon: '🚀', body: [{ _type: 'block', _key: 'intro', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 'i1', text: 'Kick-off on Monday.', marks: [] }] }] })
  await open(page, id)
  await bodyEditor(page).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Ask @Nor')
  const menu = page.getByTestId('pt-mention-menu')
  await expect(menu).toBeVisible()
  await expect(menu).toHaveAttribute('aria-label', 'Mention a person')
  const option = menu.getByTestId('pt-mention-person').filter({ hasText: nora.name })
  await expect(option).toBeVisible()
  await expect(option).toContainText(nora.email)
  await noSideScroll(page)
  await shot(page, 'mention-menu')
  // Keyboard only: the match is selected, Enter inserts it.
  await expect(option).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(menu).toBeHidden()
  const chip = page.getByTestId('pt-person-mention')
  await expect(chip).toHaveCount(1)
  await expect(chip).toHaveAttribute('data-user', nora.id)
  await expect(chip).toContainText(`@${nora.name}`)
  await expect(bodyEditor(page)).not.toContainText('Ask @Nor') // the typed text is replaced by the chip
  await page.keyboard.type('about the venue.')
  await saved(page)
  await expect.poll(async () => people(await draft(id)).length, { timeout: 15_000 }).toBe(1)
  const stored = people(await draft(id))[0]
  expect(Object.keys(stored).sort()).toEqual(['_key', '_type', 'user'])
  expect(stored.user).toBe(nora.id)
  await noSideScroll(page)
  await shot(page, 'mention-chip')

  // Nora: the page mention asks her (TES-879: it waits in Needs you until she opens it, and the bell counts it); a
  // click opens the page at the block.
  const hers = await signIn(browser, nora.email)
  await hers.goto(`/admin/p/${PID}/${DS}/content`)
  const bell = hers.getByTestId('inbox-button')
  await expect(bell).toBeVisible()
  await expect(hers.getByTestId('inbox-button-count')).toHaveText(/^[1-9]/, { timeout: 15_000 })
  await bell.click()
  const item = hers.getByTestId('inbox-list-needs').getByTestId('inbox-item').filter({ hasText: title })
  await expect(item).toHaveAttribute('data-kind', 'content.mention')
  await expect(item).toHaveAttribute('data-read', 'false')
  await expect(item).toContainText('mentioned you in')
  await noSideScroll(hers)
  await shot(hers, 'mention-bell')
  await item.getByTestId('inbox-item-link').click()
  await expect(hers).toHaveURL(new RegExp(`/content/wiki/${id}\\?block=intro`))
  await expect(hers.getByTestId('page-title')).toHaveValue(title)
  // No comment UI while the comments part is off: no comments button, no comment items in the bell.
  await expect(hers.getByTestId('open-comments')).toHaveCount(0)
  await expect(hers.getByTestId('field-comment')).toHaveCount(0)
  await hers.context().close()
})

test('a mention of someone no longer in the project shows "Former member"; Escape keeps what was typed', async ({ page }) => {
  const id = await create({ title: uid('Archive '), body: [{ _type: 'block', _key: 'b1', style: 'normal', markDefs: [], children: [
    { _type: 'span', _key: 's1', text: 'Written by ', marks: [] }, { _type: 'mention', _key: 'gone', user: 'usr_nobody0000000000000' }, { _type: 'span', _key: 's2', text: '.', marks: [] },
  ] }] })
  await open(page, id)
  const chip = page.getByTestId('pt-person-mention')
  await expect(chip).toContainText('Former member')
  await expect(chip).toHaveAttribute('data-former', '')
  await bodyEditor(page).click()
  await page.keyboard.press('End')
  // TES-724: a query no person can match: other specs add people whose random emails held "zz" (nora-…7zzkej@…).
  await page.keyboard.type(' @zzqxzqv')
  const menu = page.getByTestId('pt-mention-menu')
  await expect(menu).toContainText('No people match “zzqxzqv”')
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(bodyEditor(page)).toContainText('@zzqxzqv')
})

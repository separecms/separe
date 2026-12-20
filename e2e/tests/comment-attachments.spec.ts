// feat/comment-attachments (TES-521): attachments, formatting, reactions, "Waiting for me", comments shown in the
// editor (highlights and markers), comments on object blocks and sections, and the side panel as the one place of a
// document's comments (TES-623). At desktop width and at 375 px (the mobile project). Each run creates its own project.
import { test, expect, uid, adminApi, seeded, type APIRequestContext } from '../support/fixtures.ts'
import type { Browser, Page } from '@playwright/test'
import { png } from '../support/png.ts'

const DS = 'production'
const PASSWORD = 'comment-files-e2e-password-1'
const SHOTS = process.env.SEPARE_E2E_SHOTS

const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: key + 's', text, marks: [] }] })
const schema = { types: [
  { name: 'wiki', type: 'document', title: 'Wiki page', editor: { mode: 'document' }, fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }, { type: 'object', name: 'callout', title: 'Callout', fields: [{ name: 'text', type: 'string', title: 'Text' }] }] },
  ] },
  { name: 'landing', type: 'document', title: 'Landing page', fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'sections', type: 'array', title: 'Sections', of: [{ type: 'object', name: 'hero', title: 'Hero', fields: [{ name: 'heading', type: 'string', title: 'Heading' }] }] },
  ] },
] }

let PID = ''
let api: APIRequestContext
let colleague = { email: '', id: '', name: '' }

test.beforeAll(async () => {
  api = await adminApi()
  const created = await api.post('/v1/projects', { data: { name: uid('Comment files ') } })
  expect(created.status(), await created.text()).toBe(201)
  PID = (await created.json()).project.id
  expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  const s = await api.put(`/v1/projects/${PID}/schema`, { data: schema })
  expect(s.status(), await s.text()).toBe(200)
  const email = `${uid('cora-')}@example.com`
  const u = await api.post('/v1/instance/users', { data: { email, name: 'Cora Colleague', password: PASSWORD } })
  expect(u.status(), await u.text()).toBe(201)
  colleague = { email, name: 'Cora Colleague', id: (await u.json()).user.id }
  const m = await api.post(`/v1/projects/${PID}/members`, { data: { email, role: 'editor' } })
  expect(m.status(), await m.text()).toBeLessThan(300)
})
test.afterAll(async () => {
  await api.delete(`/v1/projects/${PID}?confirm=${PID}`)
  await api.dispose()
})

async function create(type: string, attributes: Record<string, unknown>) {
  const id = uid(type + '-')
  const r = await api.post(`/p/${PID}/v1/data/actions/${DS}`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } }] } })
  expect(r.ok(), await r.text()).toBe(true)
  return id
}
async function open(page: Page, type: string, id: string, query = '') {
  await page.goto(`/admin/p/${PID}/${DS}/content/${type}/${id}${query}`)
  await expect(page.getByTestId('editor-footer')).toBeVisible()
}
const comment = async (data: Record<string, unknown>) => {
  const r = await api.post(`/p/${PID}/v1/comments/${DS}`, { data })
  expect(r.status(), await r.text()).toBe(201)
  return (await r.json()).comment.id as string
}
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
const panel = (page: Page) => page.getByTestId('comments-panel')
const mobile = () => test.info().project.name === 'mobile'
async function shot(page: Page, name: string) {
  if (!SHOTS) return
  if (!mobile()) await page.setViewportSize({ width: 1280, height: 860 })
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOTS}/${name}-${mobile() ? 375 : 1280}.png` })
}
async function signIn(browser: Browser, email: string) {
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(r.ok(), await r.text()).toBe(true)
  return { page: await ctx.newPage(), csrf: (await r.json()).csrfToken as string }
}
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')

test('attachments: pick, paste a screenshot, remove one, send; thumbnails, the lightbox, a PDF card; formatting and preview', async ({ page }) => {
  const id = await create('wiki', { title: 'Release notes', body: [block('n1', 'The new header ships on Monday.')] })
  await open(page, 'wiki', id, '?comments')
  await expect(panel(page)).toBeVisible()
  const box = page.getByTestId('comment-new')
  // The paperclip's file input: two images and a PDF.
  await box.getByTestId('comment-file-input').setInputFiles([
    { name: 'header-a.png', mimeType: 'image/png', buffer: png(64, 40) },
    { name: 'header-b.png', mimeType: 'image/png', buffer: png(64, 40) },
    { name: 'brief.pdf', mimeType: 'application/pdf', buffer: PDF },
  ])
  const items = box.getByTestId('comment-pending-item')
  await expect(items).toHaveCount(3)
  await expect(box.locator('[data-testid="comment-pending-item"][data-state="done"]')).toHaveCount(3)
  // Remove one before sending (keyboard: its Remove button).
  await items.filter({ hasText: 'header-b.png' }).getByTestId('comment-pending-remove').focus()
  await page.keyboard.press('Enter')
  await expect(items).toHaveCount(2)
  // Paste a screenshot from the clipboard; pasting text stays text.
  const input = box.getByTestId('comment-input')
  await input.click()
  await input.evaluate((el, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const dt = new DataTransfer()
    dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, png(30, 30).toString('base64'))
  await expect(items).toHaveCount(3)
  await expect(box.locator('[data-testid="comment-pending-item"][data-state="done"]')).toHaveCount(3)
  // Formatting: ⌘B around a word, a list; the preview shows it.
  await input.fill('The header is cut off on')
  await input.press('End')
  await input.pressSequentially(' ')
  await input.press('ControlOrMeta+b')
  await expect(input).toHaveValue('The header is cut off on **text**') // the placeholder is selected
  await expect.poll(() => input.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('text')
  await input.pressSequentially('phones')
  await expect(input).toHaveValue('The header is cut off on **phones**')
  await box.getByTestId('comment-preview-toggle').click()
  await expect(box.getByTestId('comment-preview').locator('strong')).toHaveText('phones')
  await box.getByTestId('comment-preview-toggle').click()
  await shot(page, 'comment-composer-files')
  await box.getByTestId('comment-submit').click()
  const thread = panel(page).getByTestId('comment-thread').first()
  await expect(thread.locator('strong')).toHaveText('phones')
  await expect(thread.getByTestId('comment-attachment-image')).toHaveCount(2)
  await expect(thread.getByTestId('comment-attachment-file')).toContainText('brief.pdf')
  await expect(thread.getByTestId('comment-attachment-download')).toHaveAttribute('href', /attachments\/catt_.+dl=1/)
  // The lightbox: arrows move between the images, Escape closes.
  await thread.getByTestId('comment-attachment-image').first().click()
  const lightbox = page.getByTestId('comment-lightbox')
  await expect(lightbox).toBeVisible()
  await expect(lightbox).toContainText('1 / 2')
  await page.keyboard.press('ArrowRight')
  await expect(lightbox).toContainText('2 / 2')
  await expect(lightbox.locator('img')).toHaveJSProperty('complete', true)
  await shot(page, 'comment-lightbox')
  await page.keyboard.press('Escape')
  await expect(lightbox).toBeHidden()
  // The PDF opens in the viewer.
  await thread.getByTestId('comment-attachment-open').click()
  await expect(page.getByTestId('comment-pdf-viewer').locator('iframe')).toBeVisible()
  await page.keyboard.press('Escape')
  await noSideScroll(page)
  // Stored: the text as written and three files.
  const stored = await (await api.get(`/p/${PID}/v1/comments/${DS}?documentId=${id}`)).json()
  expect(stored.threads[0].comments[0].body).toBe('The header is cut off on **phones**')
  expect(stored.threads[0].comments[0].attachments).toHaveLength(3)
})

test('reactions: the picker with search and the keyboard, toggle a chip', async ({ page }) => {
  const id = await create('wiki', { title: 'Reactions', body: [block('r1', 'React to this.')] })
  await comment({ documentId: id, body: 'Ship it?' })
  await open(page, 'wiki', id, '?comments')
  const thread = panel(page).getByTestId('comment-thread').first()
  await thread.getByTestId('comment-react').click()
  const picker = page.getByTestId('emoji-picker')
  await expect(picker).toBeVisible()
  await picker.getByTestId('emoji-search').fill('party')
  await page.keyboard.press('Enter')
  await expect(picker).toBeHidden()
  const chip = thread.locator('[data-testid="comment-reaction"][data-emoji="🎉"]')
  await expect(chip).toHaveAttribute('aria-pressed', 'true')
  await expect(chip).toContainText('1')
  // Keyboard: arrows move in the grid, Enter picks.
  await thread.getByTestId('comment-react').click()
  await expect(page.getByTestId('emoji-search')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(thread.getByTestId('comment-reaction')).toHaveCount(2)
  // A click on the chip removes your reaction.
  await chip.click()
  await expect(chip).toBeHidden()
  await shot(page, 'comment-reactions')
})

test('in the editor: the quoted words are highlighted and open the thread; a block thread shows a marker; comment on a callout from its menu', async ({ page }) => {
  const id = await create('wiki', { title: 'Accounts', body: [block('a1', 'Asking for more access takes a day.'), { _type: 'callout', _key: 'c1', text: 'Two-factor is required.' }, block('a3', 'Ask in #editorial.')] })
  const t = await comment({ documentId: id, body: 'Is it really a day?', anchor: { field: 'body', block: 'a1', text: 'Asking for more' } })
  await comment({ documentId: id, body: 'Which app?', anchor: { field: 'body', block: 'a3' } })
  await open(page, 'wiki', id)
  const editor = page.getByTestId('pt-page-editor')
  // The highlight (CSS Custom Highlight API) and the markers with their count.
  await expect.poll(() => page.evaluate(() => (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('separe-comment')?.size ?? 0)).toBe(1)
  await expect(editor.locator('[data-block-key="a1"]').getByTestId('comment-marker')).toHaveAttribute('aria-label', '1 comment')
  await expect(editor.locator('[data-block-key="a3"]').getByTestId('comment-marker')).toBeVisible()
  await shot(page, 'comment-inline')
  // A click on the highlighted words opens the panel at the thread.
  await editor.getByText('Asking for more access').click({ position: { x: 20, y: 8 } })
  await expect(page).toHaveURL(new RegExp(`comment=${t}`))
  await expect(panel(page).locator(`[data-thread="${t}"]`)).toBeVisible()
  if (await panel(page).evaluate((el) => getComputedStyle(el).position === 'absolute')) await page.getByTestId('comments-close').click()
  // The callout's menu: Comment opens a new thread anchored to the block.
  const callout = editor.locator('[data-testid="pt-block"][data-pt-key="c1"]')
  await callout.hover()
  await callout.getByRole('button', { name: 'Callout actions' }).click()
  await page.getByRole('menuitem', { name: 'Comment' }).click()
  const draft = page.getByTestId('comment-draft')
  await expect(draft).toBeVisible()
  await draft.getByTestId('comment-input').fill('Link the setup guide.')
  await draft.getByTestId('comment-submit').click()
  await expect(draft).toBeHidden()
  const stored = await (await api.get(`/p/${PID}/v1/comments/${DS}?documentId=${id}`)).json()
  expect(stored.threads.map((x: { anchor: unknown }) => x.anchor)).toContainEqual({ field: 'body', block: 'c1' })
  if (await panel(page).evaluate((el) => getComputedStyle(el).position === 'absolute').catch(() => false)) await page.getByTestId('comments-close').click()
  await expect(callout.getByTestId('comment-marker')).toHaveAttribute('aria-label', '1 comment')
  await noSideScroll(page)
})

test('a page-builder section: Comment in its menu; the marker on the section', async ({ page }) => {
  const id = await create('landing', { title: 'Spring', sections: [{ _type: 'hero', _key: 'h1', heading: 'Spring is here' }] })
  await open(page, 'landing', id)
  const item = page.locator('[data-item-key="h1"]')
  await item.getByRole('button', { name: /^Actions for Hero/ }).click()
  await page.getByRole('menuitem', { name: 'Comment' }).click()
  const draft = page.getByTestId('comment-draft')
  await draft.getByTestId('comment-input').fill('The heading needs a verb.')
  await draft.getByTestId('comment-submit').click()
  await expect(draft).toBeHidden()
  if (await panel(page).evaluate((el) => getComputedStyle(el).position === 'absolute').catch(() => false)) await page.getByTestId('comments-close').click()
  await expect(item.getByTestId('comment-marker')).toHaveAttribute('aria-label', '1 comment')
  const stored = await (await api.get(`/p/${PID}/v1/comments/${DS}?documentId=${id}`)).json()
  expect(stored.threads[0].anchor).toEqual({ field: 'sections', block: 'h1' })
})

test('one comments surface (TES-623): the side panel holds every thread; no Discussion tab and no section below the content', async ({ page }) => {
  const id = await create('wiki', { title: 'Style guide', body: [block('s1', 'Numbers under ten are words.'), block('s2', 'Dates are written out.')] })
  await comment({ documentId: id, body: 'Can we agree on this guide by Friday?' })
  await comment({ documentId: id, body: 'What about 9?', anchor: { field: 'body', block: 's1', text: 'Numbers under ten' } })
  await open(page, 'wiki', id)
  await expect(page.getByTestId('open-comments-count')).toHaveText('2')
  await expect(page.getByTestId('discussion-tab-trigger')).toHaveCount(0)
  await expect(page.getByTestId('discussion-section')).toHaveCount(0)
  await page.getByTestId('open-comments').click()
  await expect(panel(page).getByTestId('comment-thread')).toHaveCount(2)
  // A new document-level thread, then reply and resolve it, all in the panel.
  await panel(page).getByTestId('comment-new').getByTestId('comment-input').fill('Added the table of units.')
  await panel(page).getByTestId('comment-new').getByTestId('comment-submit').click()
  await expect(page.getByTestId('open-comments-count')).toHaveText('3')
  const first = panel(page).getByTestId('comment-thread').filter({ hasText: 'by Friday' })
  await first.getByTestId('comment-reply').click()
  await first.getByTestId('comment-reply-composer').getByTestId('comment-input').fill('Yes, Friday works.')
  await first.getByTestId('comment-reply-composer').getByTestId('comment-submit').click()
  await expect(first.getByTestId('comment')).toHaveCount(2)
  await first.getByTestId('comment-resolve').click()
  await expect(page.getByTestId('open-comments-count')).toHaveText('2')
  await shot(page, 'comments-panel-only')
  await noSideScroll(page)
})

test('waiting for me: a colleague mentions you; the Inbox\'s Needs you lists it and opens the document', async ({ page, browser }) => {
  const id = await create('wiki', { title: 'Budget', body: [block('b1', 'Q3 budget.')] })
  const me = (await (await api.get('/v1/auth/me')).json()).user as { id: string }
  const cora = await signIn(browser, colleague.email)
  const r = await cora.page.request.post(`/p/${PID}/v1/comments/${DS}`, { headers: { 'x-csrf-token': cora.csrf }, data: { documentId: id, body: `Can you approve this, <@${me.id}>?` } })
  expect(r.status(), await r.text()).toBe(201)
  await cora.page.context().close()
  await page.goto(`/admin/p/${PID}/${DS}/content/wiki`)
  await page.getByTestId('inbox-button').click() // TES-879: the bell opens the Inbox at Needs you
  const item = page.getByTestId('inbox-list-needs').getByTestId('inbox-item').filter({ hasText: 'Budget' })
  await expect(item).toContainText('Cora Colleague')
  await expect(item).toHaveAttribute('data-kind', 'thread.mention')
  await shot(page, 'waiting-for-me')
  await item.getByTestId('inbox-item-link').click()
  await expect(page).toHaveURL(new RegExp(`/wiki/${id}\\?comment=`))
  // TES-623: it opens in the side panel.
  await expect(panel(page).locator('[data-highlight], [data-thread]').first()).toBeVisible()
  await noSideScroll(page)
})

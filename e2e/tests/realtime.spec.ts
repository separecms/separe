// TES-434: real-time collaboration (docs/guides/collaboration.md). Two people in two browser contexts: they see each
// other (header and field presence), edit different fields at the same time and both edits survive; a same-field edit
// that crossed someone else's is merged (text) or kept with "Use theirs" (a real conflict); an agent's edit shows live
// with its name at the field; Portable Text paragraphs edited by two writers merge; offline edits are kept and saved
// when the connection is back. TES-434 leftovers: the other person's caret and selection in Portable Text, a long body
// saved as a block patch, avatars in the document list, presence at a Notion-style page's title and body. TES-592:
// avatars in the full-width table, board and gallery (none for a document the viewer may not read), who is in a block
// of rich text, the caret in a toggle's content, and who is in a plain field inside a block.
import { test, expect, uid, openDoc, createDoc, groq, PID, seeded, adminApi, studio } from '../support/fixtures.ts'
import type { Browser, Page, Route } from '@playwright/test'

const PASSWORD = 'realtime-e2e-password-1'
let editor = { email: '', name: '' }

test.beforeAll(async () => {
  const api = await adminApi()
  const name = uid('Erin Editor ')
  const email = `${uid('erin-')}@example.com`
  const u = await api.post('/v1/instance/users', { data: { email, name, password: PASSWORD } })
  expect(u.status(), await u.text()).toBe(201)
  const m = await api.post(`/v1/projects/${PID}/members`, { data: { email, role: 'editor' } })
  expect(m.status(), await m.text()).toBeLessThan(300)
  editor = { email, name }
  await api.dispose()
})

async function signIn(browser: Browser, email: string): Promise<Page> {
  const { viewport, isMobile, hasTouch, deviceScaleFactor } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport, isMobile, hasTouch, deviceScaleFactor })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })
  expect(r.ok(), await r.text()).toBe(true)
  return ctx.newPage()
}
const saved = (page: Page) => expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
/** With SEPARE_E2E_SHOTS=<folder>: a screenshot at 375 px (mobile) or 1280 px (desktop). */
const SHOTS = process.env.SEPARE_E2E_SHOTS
async function shot(page: Page, name: string) {
  if (!SHOTS) return
  const mobile = test.info().project.name === 'mobile'
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOTS}/${name}-${mobile ? 375 : 1280}.png` })
}
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)

/** Hold this page's next save (an edit action) until `release` is called, so another change can land first. */
async function holdNextSave(page: Page) {
  let release = () => {}
  const gate = new Promise<void>((r) => { release = r })
  let held = 0
  const handler = async (route: Route) => {
    const body = route.request().postData() ?? ''
    if (route.request().method() === 'POST' && body.includes('sanity.action.document.edit') && held === 0) { held++; await gate }
    await route.continue()
  }
  await page.route('**/data/actions/production', handler)
  return { release: () => release(), held: () => held, done: () => page.unroute('**/data/actions/production', handler) }
}

test('two people: presence in the header and at the field; edits of different fields both survive', async ({ page, browser, api }) => {
  const id = await createDoc(api, 'author', { name: uid('Together '), role: 'Writer' })
  await openDoc(page, 'author', id)
  const other = await signIn(browser, editor.email)
  await openDoc(other, 'author', id)

  // Each sees the other in the header.
  await expect(page.getByTestId('presence-avatars')).toHaveAttribute('data-count', '1', { timeout: 20_000 })
  await expect(other.getByTestId('presence-avatars')).toHaveAttribute('data-count', '1', { timeout: 20_000 })
  await page.getByTestId('presence-avatars').click()
  await expect(page.getByTestId('presence-list')).toContainText(editor.name)
  await page.keyboard.press('Escape')
  await noSideScroll(page)

  // The other person goes into Role: the first one sees them at that field.
  const otherRole = other.getByRole('textbox', { name: 'Role', exact: true })
  await otherRole.click()
  await expect(page.getByTestId('field-presence-role')).toBeVisible({ timeout: 10_000 })
  await shot(page, 'realtime-presence')

  // Both type at once, in different fields.
  const name = uid('Name by admin ')
  const role = uid('Role by editor ')
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
  await otherRole.fill(role)
  await saved(page)
  await saved(other)
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0]{name, role}`, 'raw'), { timeout: 15_000 }).toEqual({ name, role })
  // Each screen shows the other's edit, and who made it.
  await expect(page.getByRole('textbox', { name: 'Role', exact: true })).toHaveValue(role)
  await expect(other.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(name)

  // Leaving the document ends the presence.
  await other.close()
  await expect(page.getByTestId('presence-avatars')).toHaveCount(0, { timeout: 20_000 })
})

test('the same text field edited by two: both edits are merged', async ({ page, api }) => {
  const id = await createDoc(api, 'author', { name: uid('Merge '), role: 'Alpha beta gamma' })
  await openDoc(page, 'author', id)
  const role = page.getByRole('textbox', { name: 'Role', exact: true })
  await expect(role).toHaveValue('Alpha beta gamma')
  const hold = await holdNextSave(page)
  await role.fill('Zero Alpha beta gamma')
  await expect.poll(hold.held, { timeout: 10_000 }).toBe(1)
  // Someone else appends to the same field while this save waits.
  const r = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { role: 'Alpha beta gamma delta' } } }] } })
  expect(r.ok()).toBeTruthy()
  hold.release()
  await saved(page)
  await expect(role).toHaveValue('Zero Alpha beta gamma delta')
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].role`, 'raw')).toBe('Zero Alpha beta gamma delta')
  await expect(page.getByTestId('merge-conflict')).toHaveCount(0)
  await hold.done()
})

test('a real conflict: the later edit wins, the person is told and can take the other version', async ({ page, api }) => {
  const id = await createDoc(api, 'author', { name: uid('Clash '), role: 'Alpha' })
  await openDoc(page, 'author', id)
  const role = page.getByRole('textbox', { name: 'Role', exact: true })
  await expect(role).toHaveValue('Alpha')
  const hold = await holdNextSave(page)
  await role.fill('Beta')
  await expect.poll(hold.held, { timeout: 10_000 }).toBe(1)
  expect((await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { role: 'Gamma' } } }] } })).ok()).toBeTruthy()
  hold.release()
  const notice = page.getByTestId('merge-conflict')
  await expect(notice).toContainText('Role')
  await expect(notice).toContainText('Your version was kept')
  await shot(page, 'realtime-conflict')
  await saved(page)
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].role`, 'raw')).toBe('Beta')
  await notice.getByTestId('merge-conflict-theirs').click()
  await expect(role).toHaveValue('Gamma')
  await saved(page)
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].role`, 'raw')).toBe('Gamma')
  await hold.done()
})

test('an agent\'s edit shows live, at the field, with its name', async ({ page, api }) => {
  const id = await createDoc(api, 'author', { name: uid('Agent edit '), role: 'Before' })
  const label = uid('Docs bot ')
  const tok = await (await api.post(`/v1/projects/${PID}/tokens`, { data: { label, permissions: ['content:read', 'content:write'] } })).json()
  expect(tok.secret).toBeTruthy()
  await openDoc(page, 'author', id)
  const r = await page.request.post(`/p/${PID}/v1/data/actions/production`, { headers: { authorization: `Bearer ${tok.secret}` },
    data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { role: 'Written by the agent' } } }] } })
  expect(r.ok(), await r.text()).toBeTruthy()
  await expect(page.getByRole('textbox', { name: 'Role', exact: true })).toHaveValue('Written by the agent')
  await expect(page.getByTestId('field-changed-role')).toContainText(label)
  await expect(page.getByTestId('remote-change')).toContainText(label)
  await shot(page, 'realtime-agent')
  // The agent is present for a few seconds after its write.
  await expect(page.getByTestId('presence-avatars')).toBeVisible({ timeout: 20_000 })
  await api.delete(`/v1/projects/${PID}/tokens/${tok.id}`)
})

const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })

test('Portable Text: two writers in different paragraphs of one body both keep their text', async ({ page, api }) => {
  const id = await createDoc(api, 'snippet', { title: uid('Shared body '), body: [block('p1', 'First paragraph.'), block('p2', 'Second paragraph.')] })
  await openDoc(page, 'snippet', id)
  const editable = page.locator('[data-slate-editor="true"]').first()
  await expect(editable).toContainText('Second paragraph.')
  const hold = await holdNextSave(page)
  const first = editable.getByText('First paragraph.')
  const box = (await first.boundingBox())!
  await first.click({ position: { x: box.width - 1, y: box.height / 2 } }) // the caret at the end of the paragraph
  await page.keyboard.type(' Mine.')
  await expect.poll(hold.held, { timeout: 10_000 }).toBe(1)
  // Someone else rewrites the second paragraph meanwhile.
  expect((await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id,
    patch: { set: { 'body[_key=="p2"].children[_key=="p2s"].text': 'Second paragraph, theirs.' } } }] } })).ok()).toBeTruthy()
  hold.release()
  await saved(page)
  await expect(editable).toContainText('Second paragraph, theirs.')
  await expect(editable).toContainText('First paragraph. Mine.')
  const texts = async () => ((await groq(api, `*[_id == "drafts.${id}"][0].body`, 'raw')) as any[]).map((b) => b.children.map((c: any) => c.text).join(''))
  await expect.poll(texts).toEqual(['First paragraph. Mine.', 'Second paragraph, theirs.'])
  await hold.done()
})

test('offline: edits are kept and saved when the connection is back', async ({ page, context, api }) => {
  const id = await createDoc(api, 'author', { name: uid('Offline '), role: 'Online' })
  await openDoc(page, 'author', id)
  const role = page.getByRole('textbox', { name: 'Role', exact: true })
  await expect(role).toHaveValue('Online')
  await context.setOffline(true)
  await role.fill('Typed offline')
  await expect(page.getByTestId('save-indicator')).toHaveAttribute('data-state', 'offline', { timeout: 15_000 })
  await context.setOffline(false)
  await saved(page)
  await expect.poll(() => groq(api, `*[_id == "drafts.${id}"][0].role`, 'raw')).toBe('Typed offline')
})

// ------------------------------------------------------------------ TES-434 leftovers
test('carets: the other person\'s caret and selection show in the Portable Text editor, with their name', async ({ page, browser, api }) => {
  const id = await createDoc(api, 'snippet', { title: uid('Carets '), body: [block('c1', 'The quick brown fox jumps.'), block('c2', 'A second paragraph.')] })
  await openDoc(page, 'snippet', id)
  const other = await signIn(browser, editor.email)
  await openDoc(other, 'snippet', id)
  const theirs = other.locator('[data-slate-editor="true"]').first()
  await expect(theirs).toContainText('A second paragraph.')
  const first = theirs.getByText('The quick brown fox jumps.')
  const box = (await first.boundingBox())!
  await first.click({ position: { x: box.width - 1, y: box.height / 2 } }) // the caret at the end of the first paragraph

  const caret = page.locator('[data-slate-editor="true"]').first().locator('[data-remote-caret]')
  await expect(caret).toHaveAttribute('data-remote-caret', editor.name, { timeout: 15_000 })
  await expect(caret).toContainText(editor.name)
  // They type there: the text arrives and the caret is still in that paragraph.
  await other.keyboard.type(' Over the dog.')
  await saved(other)
  const mine = page.locator('[data-slate-editor="true"]').first()
  await expect(mine.locator('[data-block-key="c1"]')).toContainText('The quick brown fox jumps. Over the dog.', { timeout: 15_000 })
  await expect(mine.locator('[data-block-key="c1"] [data-remote-caret-line]')).toBeVisible()
  // A selection: a few characters, tinted in their colour.
  for (let i = 0; i < 4; i++) await other.keyboard.press('Shift+ArrowLeft')
  await expect(page.locator('[data-remote-selection]').first()).toBeVisible({ timeout: 10_000 })
  await shot(page, 'realtime-carets')
  await noSideScroll(page)
  // They leave the body: the caret goes.
  await other.getByRole('textbox', { name: 'Title', exact: true }).click()
  await expect(caret).toHaveCount(0, { timeout: 15_000 })
  await other.close()
})

test('a long body saves only the changed paragraph (block patches)', async ({ page, api }) => {
  const paragraphs = Array.from({ length: 40 }, (_, i) => block(`L${i}`, `Paragraph ${i} of a long body, with enough words in it to make the field large.`))
  const id = await createDoc(api, 'snippet', { title: uid('Long body '), body: paragraphs })
  await openDoc(page, 'snippet', id)
  const editable = page.locator('[data-slate-editor="true"]').first()
  const target = editable.getByText('Paragraph 20 of a long body', { exact: false })
  await target.scrollIntoViewIfNeeded()
  const sent: string[] = []
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/data/actions/production')) sent.push(r.postData() ?? '') })
  await target.click({ position: { x: 1, y: 4 } }) // the start of the paragraph's first line
  await page.keyboard.type('Edited. ')
  await saved(page)
  await expect.poll(async () => ((await groq(api, `*[_id == "drafts.${id}"][0].body`, 'raw')) as any[])[20].children[0].text).toBe('Edited. Paragraph 20 of a long body, with enough words in it to make the field large.')
  const save = JSON.parse(sent.find((b) => b.includes('sanity.action.document.edit'))!)
  const patch = save.actions[0].patch
  expect(Object.keys(patch.set)).toEqual(['body[_key=="L20"]'])
  expect(Object.keys(patch.ifMatch)).toEqual(['body[_key=="L20"]'])
  expect(sent.find((b) => b.includes('sanity.action.document.edit'))!.length).toBeLessThan(1500)
})

test('document lists: avatars show who is in a document', async ({ page, browser, api }) => {
  const id = await createDoc(api, 'author', { name: uid('Listed '), role: 'Writer' })
  const other = await signIn(browser, editor.email)
  await openDoc(other, 'author', id)
  await page.goto(studio('/content/author/ada-lovelace')) // TES-822: the list in its pane beside a document
  const row = page.getByTestId('desk-list').getByTestId('doc-list').locator(`li[data-id$="${id}"]`)
  await expect(row).toBeVisible()
  const avatars = row.getByTestId('row-presence')
  await expect(avatars).toHaveAttribute('aria-label', new RegExp(`${editor.name} is in this document`), { timeout: 20_000 })
  await expect(avatars).toHaveAttribute('data-count', '1')
  await shot(page, 'realtime-list-presence')
  await noSideScroll(page)
  // They close the document: the avatar goes.
  await other.close()
  await expect(avatars).toHaveCount(0, { timeout: 30_000 })
})

test('Notion-style page: who is in the title and in the body, with their caret', async ({ page, browser, api }) => {
  const id = await createDoc(api, 'handbook', { title: uid('Page presence '), body: [block('h1', 'A page body paragraph.')] })
  await openDoc(page, 'handbook', id)
  await expect(page.getByTestId('document-page')).toBeVisible()
  const other = await signIn(browser, editor.email)
  await openDoc(other, 'handbook', id)
  await other.getByTestId('page-title').click()
  await expect(page.getByTestId('page-title-presence').getByTestId('field-presence-title')).toBeVisible({ timeout: 15_000 })
  await other.locator('[data-testid=pt-page-editor] [data-slate-editor="true"]').getByText('A page body paragraph.').click()
  await expect(page.getByTestId('page-body-presence').getByTestId('field-presence-body')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('page-title-presence').getByTestId('field-presence-title')).toHaveCount(0)
  await expect(page.locator('[data-testid=pt-page-editor] [data-remote-caret]')).toHaveAttribute('data-remote-caret', editor.name, { timeout: 15_000 })
  await shot(page, 'realtime-page-presence')
  await noSideScroll(page)
  await other.close()
})

// ------------------------------------------------------------------ TES-592
test('full-width views: the table, the board and the gallery show who is in a document; never a document the viewer may not read', async ({ page, browser, api }) => {
  const title = uid('View presence ')
  const id = await createDoc(api, 'handbook', { title, body: [block('v1', 'A page someone has open.')] })
  const other = await signIn(browser, editor.email)
  await openDoc(other, 'handbook', id)
  // The table (the handbook's "All pages", searched for this page).
  await page.goto(studio('/content/handbook'))
  await page.getByTestId('content-list-toolbar').getByRole('textbox', { name: 'Search documents' }).fill(title)
  const row = page.getByTestId('view-table').locator(`[data-testid=view-row][data-id$="${id}"]`)
  await expect(row.getByTestId('row-presence')).toHaveAttribute('aria-label', new RegExp(`${editor.name} is in this document`), { timeout: 20_000 })
  await shot(page, 'realtime-table-presence')
  await noSideScroll(page)
  // The board.
  await page.goto(studio('/content/handbook?view=by-state'))
  await page.getByTestId('content-list-toolbar').getByRole('textbox', { name: 'Search documents' }).fill(title)
  const card = page.getByTestId('view-board').locator(`[data-testid=board-card][data-id$="${id}"]`)
  await expect(card.getByTestId('row-presence')).toHaveAttribute('data-count', '1', { timeout: 20_000 })
  await noSideScroll(page)
  // They move to a post: the board's avatar goes, and the posts' gallery shows them there.
  await openDoc(other, 'post', 'connect-an-agent')
  await expect(card.getByTestId('row-presence')).toHaveCount(0, { timeout: 30_000 })
  await page.goto(studio('/content/post?view=post-covers'))
  const cover = page.getByTestId('view-gallery').locator('[data-testid=gallery-card][data-id$="connect-an-agent"]')
  await expect(cover.getByTestId('row-presence')).toHaveAttribute('aria-label', new RegExp(`${editor.name} is in this document`), { timeout: 20_000 })
  await noSideScroll(page)

  // The denial: someone who may read posts only. The editor goes back into the handbook page, the admin into the post.
  const admin = await adminApi()
  const role = await (await admin.post(`/v1/projects/${PID}/roles`, { data: { name: uid('Posts only '), permissions: ['content:read'], types: { read: ['post'], write: [] } } })).json()
  const email = `${uid('pat-')}@example.com`
  try {
    expect((await admin.post('/v1/instance/users', { data: { email, name: uid('Pat Posts '), password: PASSWORD } })).status()).toBe(201)
    expect((await admin.post(`/v1/projects/${PID}/members`, { data: { email, role: role.role.id } })).status()).toBeLessThan(300)
    await openDoc(other, 'handbook', id)
    await openDoc(page, 'post', 'connect-an-agent')
    const pat = await signIn(browser, email)
    await pat.goto(studio('/content/post?view=post-covers'))
    const patCover = pat.getByTestId('view-gallery').locator('[data-testid=gallery-card][data-id$="connect-an-agent"]')
    await expect(patCover.getByTestId('row-presence')).toBeVisible({ timeout: 20_000 }) // the admin, in a post Pat may read
    const listed = await pat.evaluate(async (pid) => ((await (await fetch(`/p/${pid}/v1/data/presence/production`)).json()).documents as { documentId: string }[]).map((d) => d.documentId), PID)
    expect(listed).not.toContain(id)
    expect(await pat.getByTestId('row-presence').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''))).not.toContainEqual(expect.stringContaining(editor.name))
    await pat.close()
  } finally {
    await admin.delete(`/v1/projects/${PID}/roles/${role.role.id}`)
    await admin.dispose()
  }
  await other.close()
})

test('nested rich text: who is in a block, their caret in a toggle\'s content, and who is in a plain field of a block', async ({ page, browser, api }) => {
  const id = await createDoc(api, 'handbook', { title: uid('Nested presence '), body: [
    block('p1', 'A paragraph before the blocks.'),
    { _type: 'toggle', _key: 'tg', title: 'More details', body: [block('n1', 'Inside the toggle, a sentence.')] },
    { _type: 'callout', _key: 'co', tone: 'info', text: 'A callout with plain text.' },
  ] })
  await openDoc(page, 'handbook', id)
  const other = await signIn(browser, editor.email)
  await openDoc(other, 'handbook', id)
  const edit = async (p: Page, key: string) => {
    await p.locator(`[data-testid=pt-block][data-pt-key="${key}"]`).getByTestId('pt-block-toolbar').getByRole('button', { name: /^Edit/ }).click({ force: true })
    const sheet = p.getByTestId('pt-block-sheet')
    await expect(sheet).toBeVisible()
    return sheet
  }
  // They write in the toggle's content (its side panel): the block shows them on its edge.
  const theirs = await edit(other, 'tg')
  await theirs.locator('[data-slate-editor="true"]').getByText('Inside the toggle, a sentence.').click()
  const marker = page.locator('[data-testid=pt-block][data-pt-key="tg"]').getByTestId('block-presence')
  await expect(marker).toHaveAttribute('aria-label', new RegExp(`${editor.name} is in this block`), { timeout: 15_000 })
  // The admin opens the same panel: their caret is in the toggle's content, and stays there while they type.
  const mine = await edit(page, 'tg')
  const caret = mine.locator('[data-remote-caret]')
  await expect(caret).toHaveAttribute('data-remote-caret', editor.name, { timeout: 15_000 })
  await other.keyboard.type(' Typed inside.')
  await expect(mine.locator('[data-slate-editor="true"]')).toContainText('Typed inside.', { timeout: 15_000 })
  await expect(caret).toHaveCount(1)
  await shot(page, 'realtime-nested-caret')
  await noSideScroll(page)
  // They go to the toggle's title (a plain input of the same block): the caret goes, the block still shows them.
  await theirs.getByLabel('Title').click()
  await expect(caret).toHaveCount(0, { timeout: 15_000 })
  await page.keyboard.press('Escape')
  await expect(marker).toBeVisible()
  await other.keyboard.press('Escape')
  // A plain text field inside a block: the callout's text shows them at that field only.
  const theirCallout = await edit(other, 'co')
  await theirCallout.getByRole('textbox', { name: 'Text' }).click()
  const myCallout = await edit(page, 'co')
  await expect(myCallout.locator('[data-testid=field-presence-text][data-nested]')).toHaveAttribute('aria-label', new RegExp(`${editor.name} is in this field`), { timeout: 15_000 })
  await expect(myCallout.getByTestId('field-presence-tone')).toHaveCount(0)
  await other.close()
})

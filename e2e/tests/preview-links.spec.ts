// TES-561: preview links (core since TES-888), at the desktop and phone widths. A project of its own with a small
// schema: Share in a document's menu opens the one Share dialog on its Preview link part (label, expiry, the link with
// its QR code), the public page in a browser without a session (banner, fields, headers, no way into the Studio, no
// horizontal scroll), the Links tab, Settings › Preview links (the list, revoke, the settings form), the pages of a
// revoked and an unknown link, a release shared from its menu, and Who can share set to Nobody and back.
import { type APIRequestContext, type Browser, type Page } from '@playwright/test'
import { test, expect, uid, seeded } from '../support/fixtures.ts'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}

async function project(api: APIRequestContext) {
  const created = await api.post('/v1/projects', { data: { name: uid('Preview links ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${PID}/schema/deploy`, { data: { schema: { types: [
    { name: 'post', type: 'document', title: 'Post', fields: [
      { name: 'title', type: 'string', title: 'Title' }, { name: 'excerpt', type: 'text', title: 'Excerpt' }] },
  ] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const actions = `/p/${PID}/v1/data/actions/production`
  const act = async (list: unknown[]) => { const r = await api.post(actions, { data: { actions: list } }); expect(r.ok(), await r.text()).toBeTruthy(); return r.json() }
  const links = `/v1/projects/${PID}/preview-links`
  return {
    PID, links, act,
    draft: async (title: string, excerpt: string) => {
      const id = uid('post-')
      await act([{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'post', title, excerpt } }])
      return id
    },
    studio: (path = '') => `/admin/p/${PID}/production${path}`,
    cleanup: () => api.delete(`/v1/projects/${PID}?confirm=${PID}`),
  }
}

/** A browser without the Studio session, at the width of the test: the person the link was sent to. */
async function visitor(browser: Browser, page: Page) {
  const viewport = page.viewportSize() ?? { width: 1440, height: 900 }
  const context = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport })
  return { context, page: await context.newPage() }
}

/** Fills the Preview link part of the Share dialog that is open and returns the new link. */
async function createLink(page: Page, label: string) {
  const dialog = page.getByTestId('share-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveAttribute('data-part', 'preview')
  await dialog.getByTestId('preview-label').fill(label)
  await expect(dialog.getByTestId('preview-expiry')).toContainText('7 days')
  await noOverflow(page)
  await dialog.getByTestId('preview-create').click()
  const field = dialog.getByTestId('preview-link-url')
  await expect(field).toHaveValue(/\/preview\/[A-Za-z0-9_-]{43}$/)
  await expect(dialog.getByTestId('preview-link-result').locator('svg[role="img"]')).toBeVisible() // the QR code
  await expect(dialog.getByRole('button', { name: 'Copy link' })).toBeVisible()
  return new URL(await field.inputValue()).pathname
}

test('preview links: share a draft, open it without a session, manage and revoke it', async ({ page, api, browser }) => {
  const p = await project(api)
  const guest = await visitor(browser, page)
  try {
    const title = uid('Draft for review ')
    const id = await p.draft(title, 'One pass for the argument, one for the sentences.')

    // The document menu has Share; on a document open to the project the dialog opens on its Preview link part and
    // makes a link with a label and the default expiry.
    await page.goto(p.studio(`/content/post/${id}`))
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await page.getByRole('button', { name: 'Document panels and actions' }).click()
    await page.getByTestId('menu-share').click()
    const path = await createLink(page, 'Jana, legal')
    const dialog = page.getByTestId('share-dialog')
    await noOverflow(page)

    // The Links tab lists it as active, never opened.
    await dialog.getByTestId('preview-tab-links').click()
    const row = dialog.getByTestId('preview-link-row')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('Jana, legal')
    await expect(row).toContainText('Active')
    await expect(row).toContainText('never opened')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    // The visitor: no session, the draft as a read-only page, nothing that leads into the Studio.
    const res = await guest.page.goto(path)
    expect(res!.status()).toBe(200)
    const headers = res!.headers()
    expect(headers['cache-control']).toBe('no-store')
    expect(headers['referrer-policy']).toBe('no-referrer')
    expect(headers['x-robots-tag']).toContain('noindex')
    expect(headers['content-security-policy']).toContain("default-src 'none'")
    await expect(guest.page.getByText('Draft preview')).toBeVisible()
    await expect(guest.page.getByText(/Read-only\. This link is valid until/)).toBeVisible()
    await expect(guest.page.getByRole('heading', { level: 1, name: title })).toBeVisible()
    await expect(guest.page.getByText('Draft, not published yet')).toBeVisible()
    await expect(guest.page.getByText('One pass for the argument, one for the sentences.')).toBeVisible()
    await expect(guest.page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)
    expect(await guest.page.locator('a[href*="/admin"], form, script, input, button').count()).toBe(0)
    await noOverflow(guest.page)
    // The link opens nothing else: another document's id in the path is not this link's.
    expect((await guest.page.request.get(`${path}/some-other-document`)).status()).toBe(404)

    // Settings › Preview links: the link with its open count; revoke it from its menu.
    await page.goto(p.studio('/settings/preview-links'))
    const all = page.getByTestId('preview-links-all')
    const listed = all.getByTestId('preview-link-row').filter({ hasText: 'Jana, legal' })
    await expect(listed).toContainText(title)
    await expect(listed).toContainText('opened once')
    await noOverflow(page)
    await listed.getByTestId('preview-link-menu').click()
    await page.getByTestId('preview-link-revoke').click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText('Revoke this preview link?')
    await confirm.getByRole('button', { name: 'Revoke link' }).click()
    await expect(all.getByTestId('preview-links-empty')).toBeVisible()

    // Revoked: the visitor is told so; an address that never existed is a different, plain page.
    const gone = await guest.page.goto(path)
    expect(gone!.status()).toBe(410)
    await expect(guest.page.getByRole('heading', { name: 'This preview is no longer available' })).toBeVisible()
    await expect(guest.page.getByText(title)).toHaveCount(0)
    await noOverflow(guest.page)
    const unknown = await guest.page.goto(`/preview/${'A'.repeat(43)}`)
    expect(unknown!.status()).toBe(404)
    await expect(guest.page.getByRole('heading', { name: 'This link does not work' })).toBeVisible()
    await noOverflow(guest.page)
  } finally { await guest.context.close(); await p.cleanup() }
})

test('preview links: share a release, the settings, and Who can share set to Nobody and back', async ({ page, api, browser }) => {
  const p = await project(api)
  const guest = await visitor(browser, page)
  try {
    const id = await p.draft('Web design', 'The current copy.')
    await p.act([{ actionType: 'sanity.action.document.publish', publishedId: id }])
    const releaseTitle = uid('Services rewrite ')
    const release = (await p.act([{ actionType: 'sanity.action.release.create', metadata: { title: releaseTitle } }])).releases[0]
    await p.act([{ actionType: 'sanity.action.document.edit', publishedId: id, versionId: `versions.${release.id}.${id}`, patch: { set: { excerpt: 'The new copy, for review.' } } }])

    // Share the release from its menu.
    await page.goto(p.studio(`/releases/${release.id}`))
    await page.getByRole('button', { name: 'More release actions' }).click()
    await page.getByTestId('menu-share').click()
    await expect(page.getByTestId('share-tab-people')).toHaveCount(0) // a release has the Preview link part alone
    const path = await createLink(page, 'Client review')
    await page.keyboard.press('Escape')

    // The visitor sees the release's documents and opens one as it will be once published.
    expect((await guest.page.goto(path))!.status()).toBe(200)
    await expect(guest.page.getByText('Release preview')).toBeVisible()
    await expect(guest.page.getByRole('heading', { level: 1, name: releaseTitle })).toBeVisible()
    await noOverflow(guest.page)
    await guest.page.getByRole('link', { name: 'Web design' }).click()
    await expect(guest.page).toHaveURL(new RegExp(`${path}/${id}$`))
    await expect(guest.page.getByText('The new copy, for review.')).toBeVisible()
    await expect(guest.page.getByText('The current copy.')).toHaveCount(0)
    await noOverflow(guest.page)

    // The settings: a shorter default expiry is saved and read back.
    await page.goto(p.studio('/settings/preview-links/settings'))
    const form = page.getByTestId('preview-links-settings')
    await expect(form).toBeVisible()
    await noOverflow(page)
    await form.getByTestId('pl-default').fill('3')
    await form.getByTestId('preview-links-settings-save').click()
    await expect.poll(async () => (await (await api.get(`${p.links}/settings`)).json()).effective.defaultExpiryDays).toBe(3)

    // Releases off: the release link stops opening; on again, it opens.
    expect((await api.patch(`${p.links}/settings`, { data: { releases: false } })).status()).toBe(200)
    expect((await guest.page.request.get(path)).status()).toBe(410)
    expect((await api.patch(`${p.links}/settings`, { data: { releases: null } })).status()).toBe(200)
    expect((await guest.page.request.get(path)).status()).toBe(200)

    // TES-888: Who can share set to Nobody in the settings form: no link is made, the release's link is as if it never
    // existed, the menu's Share says why; the list is still there to revoke links. Editors again: the link opens.
    await page.goto(p.studio('/settings/preview-links/settings'))
    await form.getByTestId('pl-share').click()
    await page.getByRole('option', { name: /^Nobody/ }).click()
    await expect(form.getByTestId('pl-share-hint')).toBeVisible()
    await form.getByTestId('preview-links-settings-save').click()
    await expect.poll(async () => (await (await api.get(`${p.links}/settings`)).json()).effective.share).toBe('nobody')
    const refused = await api.post(p.links, { data: { release: release.id } })
    expect([refused.status(), (await refused.json()).error.code]).toEqual([403, 'preview_sharing_not_allowed'])
    const closed = await guest.page.goto(path)
    expect(closed!.status()).toBe(404)
    await expect(guest.page.getByRole('heading', { name: 'This link does not work' })).toBeVisible()
    expect((await api.get(p.links)).status()).toBe(200)
    await page.goto(p.studio(`/releases/${release.id}`))
    await page.getByRole('button', { name: 'More release actions' }).click()
    await expect(page.getByRole('menuitem', { name: 'Edit details' })).toBeVisible()
    await expect(page.getByTestId('menu-share')).toHaveCount(0)
    await page.keyboard.press('Escape')

    expect((await api.patch(`${p.links}/settings`, { data: { share: null } })).status()).toBe(200)
    expect((await guest.page.goto(path))!.status()).toBe(200)
    await expect(guest.page.getByRole('heading', { level: 1, name: releaseTitle })).toBeVisible()
    await page.goto(p.studio('/settings/preview-links'))
    await expect(page.getByTestId('preview-links-all').getByTestId('preview-link-row')).toContainText('Client review')
  } finally { await guest.context.close(); await p.cleanup() }
})

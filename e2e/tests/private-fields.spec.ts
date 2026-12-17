// TES-858: private fields (the demo's client projects keep a private Internal tab) and TES-859: a field on several
// tabs (a blog post's Excerpt is on Content and SEO, with one value). Desktop.
import { test, expect, uid, seeded, createDoc, openDoc, studio } from '../support/fixtures.ts'

const PROJECT = 'project-harbour-lab' // src/cli/seed/projects.ts DEMO_PROJECTS[0]
const VIEWER = 'ines@example.com' // a viewer (src/cli/seed/people.ts): no content:private-fields

test('a field on two tabs: the Excerpt shows on Content and on SEO, and an edit on one shows on the other', async ({ page, api }) => {
  const title = uid('Two tabs ')
  const id = await createDoc(api, 'post', { title, slug: { current: title.toLowerCase().replace(/\s+/g, '-') }, publishedAt: '2026-11-02T09:00:00Z', _lang: 'en', excerpt: 'First words.' })
  await openDoc(page, 'post', id)
  const excerpt = page.getByRole('textbox', { name: 'Excerpt', exact: true })
  await page.getByRole('tab', { name: 'Content', exact: true }).click()
  await expect(excerpt).toHaveValue('First words.')
  await excerpt.fill('Written on the Content tab.')
  await page.getByRole('tab', { name: 'SEO', exact: true }).click()
  await expect(excerpt).toHaveValue('Written on the Content tab.')
  await excerpt.fill('Written on the SEO tab.')
  await page.getByRole('tab', { name: 'Content', exact: true }).click()
  await expect(excerpt).toHaveValue('Written on the SEO tab.')
  // One field on All fields, not two.
  await page.getByRole('tab', { name: 'All fields' }).click()
  await expect(excerpt).toHaveCount(1)
})

test('private fields: the Internal tab and its fields are marked for the admin, and say Hidden to a viewer', async ({ page, browser }) => {
  await openDoc(page, 'project', PROJECT)
  const internal = page.getByRole('tab', { name: /^Internal/ })
  await expect(internal.getByTestId('private-icon')).toHaveAttribute('data-kind', 'field')
  await internal.click()
  const budget = page.getByRole('spinbutton', { name: /Budget/ })
  await expect(budget).toHaveValue('184000')
  await expect(page.getByTestId('private-badge').first()).toContainText('Private')
  await expect(page.getByTestId('private-hidden')).toHaveCount(0)
  // The type builder (read-only: the demo's schema is managed in code) lists the tab as private, and the field rows.
  await page.goto(studio('/schema/project?edit=1'))
  const b = page.getByTestId('type-builder')
  await expect(b.getByText('Also on Internal')).toBeVisible() // internalNotes, listed under Case study
  // TES-860: the Internal tab lists it too, instead of reading empty.
  const internalTab = b.locator('[data-testid="builder-tab"][data-tab="internal"]')
  await expect(internalTab.getByTestId('shared-field').filter({ hasText: 'Listed under Case study' })).toBeVisible()
  await b.getByRole('tab', { name: 'Settings' }).click()
  await expect(page.getByTestId('type-settings').getByTestId('type-groups')).toContainText('private')

  // A viewer reads the case study, and Hidden instead of each private value.
  const { viewport } = test.info().project.use
  const context = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport })
  try {
    const login = await context.request.post('/v1/auth/login', { data: { email: VIEWER, password: seeded.admin!.password } })
    expect(login.ok(), await login.text()).toBe(true)
    const viewer = await context.newPage()
    await viewer.goto(studio(`/content/project/${PROJECT}`))
    await expect(viewer.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(/Harbour/)
    await viewer.getByRole('tab', { name: /^Internal/ }).click()
    await expect(viewer.getByTestId('private-hidden').first()).toBeVisible()
    await expect(viewer.getByRole('spinbutton', { name: /Budget/ })).toHaveCount(0)
    expect(await viewer.content()).not.toContain('184000')
  } finally {
    await context.close()
  }
})

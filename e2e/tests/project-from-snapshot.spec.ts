// TES-925: a new project from a snapshot, on the three screens that offer it: the snapshot's page, Organization
// settings › Backups (the project is chosen there) and Deleted projects (one that was deleted for good). Before, the
// dialog says what stays off and behind; after, it links there. A project admin who does not administer the
// organization is not offered it.
import { test, expect, seeded, uid } from '../support/fixtures.ts'

const PASSWORD = 'from-snapshot-e2e-password-1'

test('a new project from a snapshot of a live project and of one deleted for good', async ({ page, browser, api }, info) => {
  test.skip(info.project.name !== 'desktop', 'the Studio is desktop first')
  test.setTimeout(120_000)
  const org = await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name: uid('Snapshots Org '), slug: uid('snapnew-') } })
  expect(org.status(), await org.text()).toBe(201)
  const oid = (await org.json()).organization.id as string
  const project = async (name: string) => {
    const pid = (await (await api.post(`/v1/organizations/${oid}/projects`, { data: { name } })).json()).project.id as string
    expect((await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })).ok()).toBe(true)
    expect((await api.post(`/p/${pid}/v1/data/mutate/production`, { data: { mutations: [{ create: { _id: 'p1', _type: 'post', title: `Hello from ${name}` } }] } })).ok()).toBe(true)
    expect((await api.post(`/v1/projects/${pid}/hooks`, { data: { name: 'Site', url: 'https://example.com/hook', dataset: 'production', on: ['create'] } })).ok()).toBe(true)
    const snapshot = (await (await api.post(`/v1/projects/${pid}/snapshots`, { data: { label: `${name} as it was` } })).json()).snapshot.id as string
    return { pid, snapshot }
  }
  const shop = await project('Shop'), old = await project('Old campaign')
  const dialog = page.getByTestId('new-project-from-snapshot')

  // The snapshot's page: the project and the snapshot are given.
  await page.goto(`/admin/p/${shop.pid}/production/settings/data/backups/${shop.snapshot}?target=local`)
  await expect(page.getByTestId('snapshot-page')).toBeVisible()
  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByTestId('snapshot-new-project').click()
  await expect(dialog.getByTestId('nps-name')).toHaveValue('Shop (restored)')
  await expect(dialog.getByTestId('nps-preview')).toContainText('1 document in production')
  await expect(dialog.getByTestId('nps-off').locator('[data-key="webhooks"]')).toContainText('1 in the original')
  await expect(dialog.getByTestId('nps-not-brought')).toContainText('API tokens')
  await dialog.getByTestId('nps-name').fill('Shop, spring')
  await page.keyboard.press('Enter')
  await expect(dialog.getByTestId('nps-result')).toBeVisible()
  await expect(dialog).toContainText('“Shop, spring” is ready')
  const made = (await dialog.getByTestId('nps-result').getAttribute('data-project'))!
  const doc = await (await api.get(`/p/${made}/v1/data/query/production?perspective=raw&query=${encodeURIComponent('*[_id=="p1"][0].title')}`)).json()
  expect(doc.result).toBe('Hello from Shop')
  expect((await (await api.get(`/v1/projects/${made}/hooks`)).json()).hooks).toEqual([])
  await dialog.locator('[data-key="automations"] a').click()
  await expect(page).toHaveURL(new RegExp(`/p/${made}/production/settings/plugins$`))
  await expect(page.getByRole('heading', { name: 'Modules & plugins' })).toBeVisible()

  // Deleted for good: the snapshot is still there, on both organization screens.
  expect((await api.delete(`/v1/projects/${old.pid}?confirm=${old.pid}`)).ok()).toBe(true)
  await page.goto(`/admin/organizations/${oid}/settings/deleted-projects`)
  await expect(page.getByTestId(`deleted-project-${old.pid}`)).toBeVisible()
  await expect(page.getByTestId('gone-projects')).toHaveCount(0)
  expect((await api.delete(`/v1/organizations/${oid}/deleted-projects/${old.pid}?confirm=${encodeURIComponent('Old campaign')}`)).ok()).toBe(true)
  await page.reload()
  await page.getByTestId(`gone-project-${old.pid}`).getByTestId('gone-project-new').click()
  await expect(dialog.getByTestId('nps-snapshot')).toContainText('Old campaign as it was')
  await expect(dialog.getByTestId('nps-preview')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await page.goto(`/admin/organizations/${oid}/settings/backups`)
  await page.getByTestId('org-backups-new-project').click()
  await expect(dialog.getByTestId('nps-submit')).toBeDisabled()
  await dialog.getByTestId('nps-project').click()
  await page.getByRole('option', { name: 'Old campaign' }).click()
  await expect(dialog.getByTestId('nps-preview')).toContainText('1 document in production')
  await dialog.getByTestId('nps-submit').click()
  await expect(dialog).toContainText('“Old campaign (restored)” is ready')
  await dialog.getByTestId('nps-open').click()
  await expect(page).toHaveURL(/\/admin\/p\/[a-z0-9]+\/production/)

  // A project admin sees the snapshot, not this action.
  const email = `${uid('snapnew-')}@example.com`
  expect((await api.post('/v1/instance/users', { data: { email, name: 'Shop Admin', password: PASSWORD } })).status()).toBe(201)
  expect((await api.post(`/v1/projects/${shop.pid}/members`, { data: { email, role: 'admin', currentPassword: seeded.admin!.password } })).ok()).toBe(true)
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport: info.project.use.viewport })
  expect((await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })).ok()).toBe(true)
  const theirs = await ctx.newPage()
  await theirs.goto(`/admin/p/${shop.pid}/production/settings/data/backups/${shop.snapshot}?target=local`)
  await expect(theirs.getByTestId('snapshot-page')).toBeVisible()
  await theirs.keyboard.press('Escape') // the welcome of a first visit
  await theirs.getByRole('button', { name: 'More actions' }).click()
  await expect(theirs.getByRole('menuitem', { name: /Download/ })).toBeVisible()
  await expect(theirs.getByTestId('snapshot-new-project')).toHaveCount(0)
  await ctx.close()
})

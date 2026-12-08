// Settings › Data › Datasets: the row menu (wide enough, one line per item, the default dataset's blocked items explained)
// and the dataset detail page (stats, documents per type, API URLs, operations: set as default, public/private), opened
// from the list by the dataset's name and by its shareable URL; at 375 px without horizontal scroll. Own project per test.
import { test, expect, uid, type APIRequestContext } from '../support/fixtures.ts'

async function newProject(api: APIRequestContext) {
  const res = await api.post('/v1/projects', { data: { name: uid('Datasets ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [
    { name: 'post', type: 'document', title: 'Blog post', fields: [{ name: 'title', type: 'string' }] },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  ] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  expect((await api.post(`/v1/projects/${pid}/datasets`, { data: { name: 'staging', visibility: 'private' } })).status()).toBe(201)
  const m = await api.post(`/p/${pid}/v1/data/mutate/staging`, { data: { mutations: [
    { createOrReplace: { _id: 'p1', _type: 'post', title: 'One' } }, { createOrReplace: { _id: 'p2', _type: 'post', title: 'Two' } },
    { createOrReplace: { _id: 'drafts.p3', _type: 'post', title: 'Draft' } }, { createOrReplace: { _id: 'g1', _type: 'page', title: 'Page' } },
  ] } })
  expect(m.ok(), await m.text()).toBeTruthy()
  return pid
}
const noHorizontalScroll = (page: import('@playwright/test').Page) => page.evaluate(() =>
  document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll('main, [data-testid="dataset-detail"]')].every((el) => el.scrollWidth <= el.clientWidth + 1))

test('row menu: every item on one line, the default dataset says why it cannot be deleted', async ({ page, api }) => {
  const pid = await newProject(api)
  await page.goto(`/admin/p/${pid}/production/settings/data`)
  await page.getByRole('button', { name: 'Actions for production' }).click()
  const menu = page.getByTestId('dataset-menu')
  await expect(menu).toBeVisible()
  for (const label of ['Details and stats', 'Open content', 'Export…', 'Set as default', 'Copy to new dataset…', 'Back up now', 'Delete dataset…']) {
    await expect(menu.getByRole('menuitem', { name: new RegExp(`^${label.replace('…', '.')}`) })).toBeVisible()
  }
  // One line each: a label is no taller than one line of text, and the menu stays inside the window.
  const heights = await menu.locator('[role="menuitem"] span.truncate').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))
  expect(heights.length).toBeGreaterThanOrEqual(7)
  for (const h of heights) expect(h).toBeLessThanOrEqual(24)
  const box = (await menu.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await expect(menu.getByRole('menuitem', { name: /^Delete dataset/ })).toHaveAttribute('data-disabled', '')
  await expect(menu).toContainText('The default dataset can’t be deleted')
  await expect(menu.getByRole('menuitem', { name: /^Set as default/ })).toContainText('This is the default dataset')
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  // The staging row's menu: both available.
  await page.getByRole('button', { name: 'Actions for staging' }).click()
  await expect(page.getByTestId('dataset-menu').getByRole('menuitem', { name: /^Delete dataset/ })).not.toHaveAttribute('data-disabled', '')
  await page.keyboard.press('Escape')
})

test('detail page: open from the list, stats, types, URLs; set as default and make public', async ({ page, api }) => {
  const pid = await newProject(api)
  await page.goto(`/admin/p/${pid}/production/settings/data`)
  await page.getByTestId('dataset-link-staging').click()
  await expect(page).toHaveURL(new RegExp(`/settings/data/datasets/staging$`))
  const detail = page.getByTestId('dataset-detail')
  await expect(detail.getByRole('heading', { level: 1 })).toContainText('staging')
  await expect(page.getByTestId('stat-documents-value')).toHaveText('3')
  await expect(page.getByTestId('stat-documents')).toContainText('1 draft')
  await expect(page.getByTestId('dataset-types')).toContainText('Blog post')
  await expect(page.getByTestId('dataset-types').getByRole('row')).toHaveCount(3) // header, post, page
  await expect(page.getByTestId('dataset-urls')).toContainText(`/p/${pid}/v1/data/query/staging`)
  await expect(detail).toContainText('SEPARE_READ_TOKEN')
  await expect(page.getByTestId('dataset-access')).toContainText('Nothing is readable without a token')
  expect(await noHorizontalScroll(page)).toBe(true)

  // Make it public: the switch and the badge follow.
  const sw = page.getByTestId('dataset-visibility')
  await expect(sw).toHaveAttribute('aria-checked', 'false')
  await sw.click()
  await expect(sw).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('dataset-access')).toContainText('Anyone can query')

  // Set as default: the button turns into the reason, delete becomes unavailable.
  await page.getByTestId('dataset-set-default').click()
  await expect(page.getByTestId('op-setDefault-reason')).toContainText('default dataset already')
  await expect(page.getByTestId('op-delete-reason')).toContainText('cannot be deleted')
  await expect(page.getByTestId('dataset-delete')).toBeDisabled()
  const project = await (await api.get(`/v1/projects/${pid}`)).json()
  expect(project.project.settings.defaultDataset).toBe('staging')
  expect(project.datasets.find((d: { name: string }) => d.name === 'staging').visibility).toBe('public')

  // The back link goes back to the list.
  await page.getByTestId('detail-back').click()
  await expect(page).toHaveURL(/\/settings\/data$/)
  await expect(page.getByTestId('dataset-row-staging')).toContainText('default')
})

test('detail page: a shareable URL, and an unknown dataset says so', async ({ page, api }) => {
  const pid = await newProject(api)
  await page.goto(`/admin/p/${pid}/production/settings/data/datasets/production`)
  await expect(page.getByTestId('stat-documents-value')).toHaveText('0')
  await expect(page.getByTestId('dataset-detail')).toContainText('No documents yet')
  expect(await noHorizontalScroll(page)).toBe(true)
  await page.goto(`/admin/p/${pid}/production/settings/data/datasets/nope`)
  await expect(page.getByTestId('dataset-detail')).toContainText('No dataset named “nope”')
})

test('TES-536 freeze: read-only with a note, writes refused with the hint, the list shows it, Unfreeze', async ({ page, api }) => {
  const pid = await newProject(api)
  await page.goto(`/admin/p/${pid}/production/settings/data/datasets/staging`)
  await expect(page.getByTestId('dataset-frozen')).toHaveCount(0)
  await page.getByTestId('dataset-freeze').click()
  await page.getByLabel('Why (optional)').fill('Launch week')
  await page.getByTestId('dataset-freeze-confirm').click()
  const banner = page.getByTestId('dataset-frozen')
  await expect(banner).toContainText('This dataset is read-only')
  await expect(banner).toContainText('Launch week')
  await expect(page.getByTestId('dataset-frozen-badge')).toBeVisible()
  expect(await noHorizontalScroll(page)).toBe(true)
  // A write is refused with the code and the way out.
  const w = await api.post(`/p/${pid}/v1/data/mutate/staging`, { data: { mutations: [{ createOrReplace: { _id: 'p9', _type: 'post', title: 'Nine' } }] } })
  expect(w.status()).toBe(409)
  const err = (await w.json()).error
  expect(err.code).toBe('dataset_frozen')
  expect(err.hint).toContain('Unfreeze')
  // The list marks it.
  await page.goto(`/admin/p/${pid}/production/settings/data`)
  await expect(page.getByTestId('dataset-frozen-staging')).toBeVisible()
  await expect(page.getByTestId('dataset-frozen-production')).toHaveCount(0)
  // Unfreeze from the banner.
  await page.getByTestId('dataset-link-staging').click()
  await page.getByTestId('dataset-unfreeze').click()
  await expect(page.getByTestId('dataset-frozen')).toHaveCount(0)
  await expect(page.getByTestId('dataset-freeze')).toBeVisible()
  const ok = await api.post(`/p/${pid}/v1/data/mutate/staging`, { data: { mutations: [{ createOrReplace: { _id: 'p9', _type: 'post', title: 'Nine' } }] } })
  expect(ok.ok(), await ok.text()).toBeTruthy()
})

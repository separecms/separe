// 0.100 (TES-656): Settings › Feeds › Custom feeds of a new project, at desktop width and at 375 px. A feed of the
// schema (options.customFeeds) shows "Set in code" with its fields read-only; a new feed is built in the dialog (name,
// type with locked and private types disabled, fields from the path picker, reordered), previewed live, saved, served
// as CSV on Separe's route, switched off from the keyboard and deleted through the confirm dialog. No horizontal scroll.
import type { Page } from '@playwright/test'
import { test, expect, uid, isPhoneWidth } from '../support/fixtures.ts'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}

test('Settings › Feeds › Custom feeds: the schema\'s feed set in code, a new feed with a live preview, served as CSV, switched off and deleted', async ({ page, api }) => {
  const created = await api.post('/v1/projects', { data: { name: uid('Custom feeds ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  const V = `/v1/projects/${PID}`
  try {
    const s = await api.put(`${V}/schema`, { data: { schema: { types: [
      { name: 'item', type: 'document', title: 'Item', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'sku', type: 'string' }, { name: 'price', type: 'number' }, { name: 'tags', type: 'array', of: [{ type: 'string' }] }] },
      { name: 'post', type: 'document', title: 'Post', options: { customFeeds: [{ name: 'posts-export', title: 'Posts export', formats: ['json'], fields: [{ name: 'id', path: '_id' }, { name: 'title', path: 'title' }] }] }, fields: [{ name: 'title', type: 'string' }] },
      { name: 'memo', type: 'document', title: 'Memo', options: { feed: false }, fields: [{ name: 'title', type: 'string' }] },
      { name: 'handbook', type: 'document', title: 'Handbook page', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
    ] } } })
    expect(s.status(), await s.text()).toBe(200)
    expect((await api.patch(`${V}/i18n`, { data: { i18n: { permalinks: { item: { pattern: '/items/{slug}' } } } } })).status()).toBe(200)
    expect((await api.put(`${V}/sites`, { data: { sites: [{ id: 'main', name: 'Main', url: 'https://www.example.com' }] } })).status()).toBe(200)
    const pub = (id: string, attributes: Record<string, unknown>) => [{ actionType: 'sanity.action.document.create', publishedId: id, attributes }, { actionType: 'sanity.action.document.publish', publishedId: id }]
    const acts = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [
      ...pub('i1', { _type: 'item', title: 'Hammer', slug: { current: 'hammer' }, sku: 'H-1', price: 12.5, tags: ['tools'] }),
      ...pub('i2', { _type: 'item', title: '=SUM(A1)', slug: { current: 'sum' }, sku: 'S-2', price: 3 }),
    ] } })
    expect(acts.status(), await acts.text()).toBe(200)

    await page.goto(`/admin/p/${PID}/production/settings`)
    if (isPhoneWidth(page)) {
      await page.getByTestId('settings-section-picker').click()
      await page.getByRole('option', { name: 'Feeds' }).click()
    } else await page.getByTestId('settings-nav-feeds').click()
    await page.getByTestId('settings-tab-custom').click()
    const section = page.locator('#feed-custom')
    await expect(section.getByRole('heading', { name: 'Custom feeds' })).toBeVisible()
    await noOverflow(page)

    // The schema's feed: on by default, set in code, its fields read-only.
    const schemaRow = section.locator('[data-feed="posts-export"]')
    await expect(schemaRow.getByText('Set in code')).toBeVisible()
    await expect(page.getByTestId('custom-feed-switch-posts-export')).toHaveAttribute('data-state', 'checked')
    await page.getByTestId('custom-feed-edit-posts-export').click()
    const dialog = page.getByTestId('custom-feed-dialog')
    await expect(dialog.getByTestId('custom-feed-fields-readonly')).toContainText('_id')
    await expect(dialog.getByTestId('custom-feed-name')).toBeDisabled()
    await dialog.getByTestId('custom-feed-title').fill('All posts')
    await dialog.getByTestId('custom-feed-save').click()
    await expect(page.getByText('All posts saved')).toBeVisible()
    await expect(dialog).toHaveCount(0)

    // A new feed: locked and private types cannot be picked.
    await page.getByTestId('custom-feed-new').click()
    await expect(dialog).toBeVisible()
    await dialog.getByTestId('custom-feed-name').fill('Items Export')
    await expect(dialog.getByText('Lowercase letters, digits and hyphens')).toBeVisible()
    await dialog.getByTestId('custom-feed-name').fill('items-export')
    await dialog.getByTestId('custom-feed-type').click()
    await expect(page.getByRole('option', { name: /Memo/ })).toHaveAttribute('aria-disabled', 'true')
    await expect(page.getByRole('option', { name: /Handbook page/ })).toHaveAttribute('aria-disabled', 'true')
    await page.getByRole('option', { name: 'Item', exact: true }).click()
    // The second field's path from the picker (searchable), then a new field for the price, moved up.
    await dialog.getByTestId('custom-field-path-1').click()
    await page.getByPlaceholder('Search or type a path…').fill('title')
    await page.getByRole('option', { name: /^Title/ }).click()
    await expect(dialog.getByTestId('custom-field-path-1')).toHaveText(/title/)
    await expect(page.getByPlaceholder('Search or type a path…')).toHaveCount(0)
    await dialog.getByTestId('custom-field-add').click()
    await dialog.getByTestId('custom-field-path-3').click()
    await page.getByPlaceholder('Search or type a path…').fill('price')
    await page.getByRole('option', { name: /^Price/ }).click()
    await expect(dialog.getByTestId('custom-field-name-3')).toHaveValue('price')
    await dialog.getByRole('button', { name: 'Move field 4 up' }).click()
    await expect(dialog.getByTestId('custom-field-name-2')).toHaveValue('price')
    // The live preview: the first items, in each format.
    await expect(dialog.getByTestId('custom-feed-preview-count')).toHaveText('The first 2 of 2 items')
    await expect(dialog.getByTestId('custom-feed-preview-xml')).toContainText('<title>Hammer</title>')
    await dialog.getByRole('tab', { name: 'CSV' }).click()
    await expect(dialog.getByTestId('custom-feed-preview-csv')).toContainText('id,title,price,url')
    await expect(dialog.getByTestId('custom-feed-preview-csv')).toContainText(`'=SUM(A1)`)
    await noOverflow(page)
    await dialog.getByTestId('custom-feed-save').click()
    await expect(page.getByText('items-export created')).toBeVisible()
    const row = section.locator('[data-feed="items-export"]')
    await expect(row.getByTestId('custom-feed-url').filter({ hasText: 'https://www.example.com/feeds/items-export.csv' })).toHaveCount(1)
    await expect(row.getByRole('button', { name: /Copy the CSV URL of items-export/ })).toBeVisible()
    await noOverflow(page)

    // Served on Separe's route.
    const csv = await api.get(`/p/${PID}/v1/feeds/production/custom/items-export.csv?site=main`)
    expect(csv.status()).toBe(200)
    expect(csv.headers()['content-type']).toBe('text/csv; charset=utf-8')
    expect(await csv.text()).toContain('i1,Hammer,12.5,https://www.example.com/items/hammer')

    // Off from the keyboard, then deleted through the confirm dialog.
    const sw = page.getByTestId('custom-feed-switch-items-export')
    await sw.focus()
    await page.keyboard.press('Space')
    await expect(page.getByText('items-export is off')).toBeVisible()
    await expect(sw).toHaveAttribute('data-state', 'unchecked')
    expect((await api.get(`/p/${PID}/v1/feeds/production/custom/items-export.csv?site=main`)).status()).toBe(404)
    await page.getByTestId('custom-feed-delete-items-export').click()
    await page.getByRole('button', { name: 'Delete feed' }).click()
    await expect(page.getByText('items-export deleted')).toBeVisible()
    await expect(row).toHaveCount(0)
    await expect.poll(async () => (await (await api.get(`${V}/feeds`)).json()).settings.custom).toEqual({ 'posts-export': { title: 'All posts' } })
    await noOverflow(page)
  } finally {
    await api.delete(`${V}?confirm=${PID}`)
  }
})

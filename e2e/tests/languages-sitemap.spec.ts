// TES-964: Settings › Languages & URLs has the one switch that keeps a type out of the sitemap. A rule stored by the SEO
// settings (sitemap.types[].exclude) shows in the type's row with a button that moves it here; stored values without a
// control (a direction that differs from the tag, x-default "none") stay visible with a way back. A project of its own.
import { test, expect, uid } from '../support/fixtures.ts'

test('Languages & URLs: the sitemap switch, a moved SEO rule, a stored direction and x-default', async ({ page, api }) => {
  const created = await api.post('/v1/projects', { data: { name: uid('Languages sitemap ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  const V = `/v1/projects/${PID}`
  try {
    const type = (name: string, title: string) => ({ name, type: 'document', title, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] })
    expect((await api.put(`${V}/schema`, { data: { schema: { types: [type('post', 'Post'), type('tag', 'Tag')] } } })).status()).toBe(200)
    const lang = (id: string, tag: string, title: string, more = {}) => ({ id, tag, title, nativeName: title, enabled: true, ...more })
    const i18n = await api.patch(`${V}/i18n`, { data: { i18n: {
      languages: [lang('en', 'en-US', 'English'), lang('ar', 'ar', 'Arabic'), lang('de', 'de-DE', 'German', { dir: 'rtl' })], defaultLanguage: 'en',
      routing: { strategy: 'prefix-except-default', trailingSlash: 'never', xDefault: 'none' },
      permalinks: { post: { pattern: '/blog/{slug}' }, tag: { pattern: '/tags/{slug}', sitemap: { priority: 0.2 } } },
    } } })
    expect(i18n.status(), await i18n.text()).toBe(200)
    const rule = await api.put(`${V}/plugins/seo/settings/crawling`, { data: { values: { sitemap: { images: false, types: [{ type: 'tag', exclude: true, changefreq: 'weekly' }] } } } })
    expect(rule.status(), await rule.text()).toBe(200)

    await page.goto(`/admin/p/${PID}/production/settings/languages`)
    await expect(page.getByRole('heading', { name: 'Languages & URLs', level: 1 })).toBeVisible()
    // The direction comes from the tag; the stored one that differs says so.
    await expect(page.getByText('· right to left')).toHaveCount(1)
    await page.getByTestId('lang-dir-de').getByRole('button', { name: "Use the tag's" }).click()
    await expect(page.getByTestId('lang-dir-de')).toHaveCount(0)
    await page.getByTestId('x-default-reset').click()
    await expect(page.getByTestId('x-default-reset')).toHaveCount(0)
    // Only with "Prefix every language"; the trailing slash is folded.
    await expect(page.getByRole('switch', { name: 'Detect language on the root URL' })).toHaveCount(0)
    await expect(page.getByTestId('url-advanced')).not.toHaveAttribute('data-open', 'true')

    // The SEO rule is visible in the row, and moves here on Save.
    const note = page.getByTestId('permalink-sitemap-note-tag')
    await expect(note).toContainText('left out by the SEO settings')
    await page.getByTestId('permalink-sitemap-move-tag').click()
    await expect(note).toHaveText('Not in the sitemap.')
    await page.getByRole('button', { name: /^Save/ }).click()
    await expect(page.getByText('Languages & URLs saved')).toBeVisible()
    const stored = async () => (await (await api.get(`${V}/i18n`)).json()).i18n
    await expect.poll(async () => (await stored()).permalinks.tag.sitemap).toEqual({ priority: 0.2, include: false })
    const after = await stored()
    expect(after.routing.xDefault).toBe('default-language')
    expect(after.languages.find((l: { id: string }) => l.id === 'de').dir ?? 'ltr').toBe('ltr')
    await expect.poll(async () => (await (await api.get(`${V}/plugins/seo`)).json()).plugin.options.sitemap).toEqual({ images: false, types: [{ type: 'tag', changefreq: 'weekly' }] })

    // The switch itself, and the result on the SEO settings page.
    await page.goto(`/admin/p/${PID}/production/settings/plugin-settings/seo/crawling`)
    await expect(page.getByTestId('seo-sitemap-tag')).toContainText('Left out in Languages & URLs')
    await expect(page.getByTestId('seo-sitemap-tag').getByRole('switch')).toHaveCount(0)
    await page.getByTestId('seo-sm-types-link').click()
    await page.getByRole('button', { name: 'Options', exact: true }).nth(1).click()
    await page.getByTestId('permalink-sitemap-tag').click()
    await expect(note).toHaveCount(0)
    await page.getByRole('button', { name: /^Save/ }).click()
    await expect.poll(async () => (await stored()).permalinks.tag.sitemap).toEqual({ priority: 0.2 })
  } finally {
    await api.delete(`${V}?confirm=${PID}`)
  }
})

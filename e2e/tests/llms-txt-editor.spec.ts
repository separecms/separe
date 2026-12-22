// AI visibility › llms.txt: the editor with its live preview. Edit the header, add a custom links block and see it
// in the preview, save after reviewing the diff, leave a document out from the preview and include it again, switch
// to fully custom with a placeholder, the llms-full.txt tab, the "Serve on your site" panel with the project id, and
// 375 px without horizontal overflow. The interactive tests change the demo's AI visibility options and restore them (desktop
// only); the mobile project only reads.
import { test, expect, uid, PID, adminApi, createDoc, studio } from '../support/fixtures.ts'

const tool = (tab = 'llms') => studio(`/plugins/seo/ai#${tab}`)
const noOverflow = async (page: import('@playwright/test').Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const previewText = (page: import('@playwright/test').Page) => page.getByTestId('llms-preview').locator('pre')

// The settings pages the tool writes, read and restored through the plugin options route
// (GET and PUT /v1/projects/:pid/plugins/seo/settings/:page).
const PAGES = ['llms', 'full']
type PageView = { values: Record<string, unknown>; overridden: string[] }
const settingsUrl = (pageId: string) => `/v1/projects/${PID}/plugins/seo/settings/${pageId}`

test.describe('llms.txt editor', () => {
  let saved: Record<string, PageView> | null = null
  test.beforeEach(async ({ api }, info) => {
    test.skip(info.project.name === 'mobile' && !info.title.includes('375'), 'interactive edits run on desktop; the mobile project checks the layout')
    if (saved !== null || info.project.name !== 'desktop') return
    const views: Record<string, PageView> = {}
    for (const id of PAGES) {
      const r = await api.get(settingsUrl(id))
      expect(r.ok(), `GET ${settingsUrl(id)}`).toBe(true)
      views[id] = await r.json()
    }
    saved = views
  })
  test.afterAll(async ({}, info) => {
    if (info.project.name !== 'desktop' || !saved) return
    const api = await adminApi()
    for (const id of PAGES) {
      // What the project set before comes back; what the tests set on top goes back to the inherited value (null).
      const before = saved[id]
      const now = (await (await api.get(settingsUrl(id))).json()) as PageView
      const values = Object.fromEntries([...now.overridden.filter((k) => !before.overridden.includes(k)).map((k) => [k, null]), ...before.overridden.map((k) => [k, before.values[k]])])
      if (Object.keys(values).length) {
        const r = await api.put(settingsUrl(id), { data: { values } })
        expect(r.ok(), `PUT ${settingsUrl(id)}: ${await r.text()}`).toBe(true)
      }
      const after = (await (await api.get(settingsUrl(id))).json()) as PageView
      expect({ overridden: [...after.overridden].sort(), values: after.values }, `the ${id} page is as before`).toEqual({ overridden: [...before.overridden].sort(), values: before.values })
    }
    await api.dispose()
  })

  test('edit the header, add custom links, see them in the preview, review the diff and save', async ({ page, api }) => {
    await page.goto(tool())
    await expect(previewText(page)).toContainText('# ')
    // Generated mode shows the default sections; "Generated + custom blocks" turns them into editable blocks.
    await expect(page.getByTestId('llms-defaults')).toBeVisible()
    await page.getByTestId('llms-mode').getByRole('radio', { name: 'Generated + custom blocks' }).click()
    await expect(page.getByTestId('llms-blocks').locator('[data-kind="geoSection"]').first()).toBeVisible()

    // Summary and Notes are multi-line fields: at least 2 and 3 lines tall, not one-line inputs.
    const lines = (id: string) => page.getByTestId(id).evaluate((el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))
    expect(await lines('llms-summary')).toBeGreaterThanOrEqual(2)
    expect(await lines('llms-notes')).toBeGreaterThanOrEqual(3)

    const summary = uid('Clear answers for every site ')
    await page.getByTestId('llms-summary').fill(summary)
    await expect(previewText(page)).toContainText(`> ${summary}`)

    await page.getByTestId('llms-add-block').click()
    await page.getByRole('menuitem', { name: /Custom links/ }).click()
    const block = page.getByTestId('llms-blocks').locator('[data-kind="geoLinks"]').last()
    await block.getByLabel('Title', { exact: true }).fill('Developer docs')
    await block.getByRole('button', { name: 'Add link' }).click()
    await block.getByLabel('Title 1').fill('API reference')
    await block.getByLabel('URL 1').fill('https://docs.example.com/api')
    await expect(previewText(page)).toContainText('## Developer docs')
    await expect(previewText(page)).toContainText('- [API reference](https://docs.example.com/api)')
    await expect(page.getByTestId('llms-savebar')).toContainText('Unsaved changes')

    // Reorder with the keyboard: Alt+↑ on the handle moves the block up.
    const handle = block.getByRole('button', { name: /^Move Custom links/ })
    await handle.focus()
    await page.keyboard.press('Alt+ArrowUp')
    await expect(page.getByTestId('llms-blocks').locator('li[data-block]').nth(-1)).not.toHaveAttribute('data-kind', 'geoLinks')

    await page.getByTestId('llms-save').click()
    const dialog = page.getByTestId('llms-save-dialog')
    await expect(dialog.getByTestId('llms-diff')).toContainText(`+> ${summary}`)
    await dialog.getByTestId('llms-save-confirm').click()
    await expect(dialog).toBeHidden()
    await expect(page.getByTestId('llms-savebar')).toContainText('Saved')
    const served = await (await api.get(`/plugins/seo/${PID}/llms.txt?site=main`)).text()
    expect(served).toContain(`> ${summary}`)
    expect(served).toContain('- [API reference](https://docs.example.com/api)')
    // The history lists the save.
    await page.getByTestId('llms-history-open').click()
    await expect(page.getByTestId('llms-history').locator('[data-history]').first()).toContainText('Latest')
  })

  test('leave a document out from the preview and include it again', async ({ page, api }) => {
    const title = uid('Llms exclude ')
    const id = await createDoc(api, 'post', { title, slug: { _type: 'slug', current: title.toLowerCase().replace(/[^a-z0-9]+/g, '-') }, author: 'ada-lovelace', _lang: 'en', _sites: ['main'], publishedAt: '2026-11-01T09:00:00Z' }, { publish: true })
    await page.goto(tool())
    await expect(previewText(page)).toContainText(title)
    await page.getByRole('tab', { name: 'Entries' }).click()
    const row = page.getByTestId('llms-entries').locator(`[data-entry="${id}"]`).first()
    await row.getByRole('button', { name: `Actions for ${title}` }).click()
    await page.getByRole('menuitem', { name: 'Leave out of llms.txt' }).click()
    const left = page.getByTestId('llms-left-out').locator(`[data-left-out="${id}"]`)
    await expect(left).toContainText('Excluded')
    await page.getByRole('tab', { name: 'Text' }).click()
    await expect(previewText(page)).not.toContainText(title)
    expect(await (await api.get(`/plugins/seo/${PID}/llms.txt?site=main`)).text()).not.toContain(title) // published at once
    await left.getByRole('button', { name: 'Include' }).click()
    await expect(previewText(page)).toContainText(title)
    await expect(page.getByTestId('llms-left-out').locator(`[data-left-out="${id}"]`)).toHaveCount(0)
  })

  test('fully custom with placeholders: the preview expands them and reports unknown ones', async ({ page }) => {
    await page.goto(tool())
    await page.getByTestId('llms-mode').getByRole('radio', { name: 'Fully custom' }).click()
    const text = page.getByTestId('llms-custom-markdown')
    await expect(text).toHaveValue('{{header}}\n\n{{sections}}\n')
    await text.fill('{{header}}\n\nThis file is for AI assistants.\n\n{{sections}}\n\n{{nope}}')
    await expect(previewText(page)).toContainText('This file is for AI assistants.')
    await expect(previewText(page)).toContainText('## Posts')
    await page.getByTestId('llms-issues-tab').click()
    await expect(page.getByTestId('llms-issues')).toContainText('Unknown placeholder {{nope}}')
    await page.getByRole('button', { name: 'Discard' }).click()
    await expect(page.getByTestId('llms-savebar')).not.toContainText('Unsaved changes')
  })

  test('llms-full.txt tab: turn it on, size and pages; Serve on your site shows the project id; Check my site answers', async ({ page }) => {
    await page.goto(tool('full'))
    await page.getByTestId('full-on').click()
    await expect(page.getByTestId('full-preview')).toContainText('What the website serves at /llms-full.txt')
    await expect(page.getByTestId('full-size')).toContainText('KB of 1024 KB')
    await expect(page.getByTestId('full-preview').locator('[data-status="included"]').first()).toBeVisible()
    await page.getByRole('button', { name: 'Discard' }).click()
    await page.getByRole('tab', { name: 'Serve on your site' }).click()
    await expect(page.getByTestId('serve-urls')).toContainText(`/plugins/seo/${PID}/llms.txt`)
    await expect(page.getByTestId('serve-next')).toContainText(`SEPARE_PROJECT_ID=${PID}`)
    await page.getByTestId('site-check').locator('[data-site="main"]').getByTestId('check-llms').click()
    await expect(page.getByTestId('site-check').getByTestId('site-check-result').first()).toBeVisible({ timeout: 15_000 })
    // TES-517 (C1): llms.txt is edited here only. Settings › Plugin settings › AI visibility › llms.txt links to this tab,
    // which is a tab of the SEO page.
    await page.goto(studio('/settings/plugin-settings/seo/llms'))
    await expect(page.getByTestId('plugin-settings-form')).toHaveCount(0)
    await page.getByTestId('plugin-settings-open-tool').click()
    await expect(page).toHaveURL(/\/plugins\/seo\/ai#llms$/)
    await expect(page.getByTestId('tool-tabs').getByRole('link', { name: 'AI visibility' })).toHaveAttribute('aria-current', 'page')
  })

  test('375 px: the llms.txt, llms-full.txt and serve tabs have no horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    for (const tab of ['llms', 'full', 'serve']) {
      await page.goto(tool(tab))
      await expect(page.getByRole('tab', { selected: true })).toBeVisible()
      await expect(page.locator(tab === 'serve' ? '[data-testid="serve-tab"]' : tab === 'full' ? '[data-testid="full-tab"]' : '[data-testid="llms-editor"]')).toBeVisible()
      await noOverflow(page)
    }
  })
})

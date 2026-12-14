// TES-455: visibility per document. The demo's posts have per-document visibility: the document menu makes a post
// private or public (with a confirmation dialog, never window.confirm), the editor header shows the Private badge, the
// list shows a lock on the row and filters by visibility, and the website (an anonymous query) stops seeing it at once.
// Runs on desktop and at 375 px.
import { request } from '@playwright/test'
import { test, expect, studio, uid, openDoc, createDoc, seeded, PID } from '../support/fixtures.ts'

const anonymousCount = async (id: string) => {
  // An explicitly empty storage state: no session cookie, like a website visitor.
  const anon = await request.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] } })
  const r = await (await anon.get(`/p/${PID}/v1/data/query/production`, { params: { query: `count(*[_id == "${id}"])` } })).json()
  await anon.dispose()
  return r.result as number
}

test('private documents: the menu changes visibility, the badge, the list lock and the filter follow', async ({ page, api }) => {
  const tag = uid('vis')
  const id = await createDoc(api, 'post', { title: `${tag} team notes`, author: 'ada-lovelace', _sites: ['main'] }, { publish: true })
  expect(await anonymousCount(id)).toBe(1)

  // Make it private from the document menu: a dialog says what happens, then the badge shows.
  await openDoc(page, 'post', id)
  await expect(page.getByTestId('private-badge')).toHaveCount(0)
  await page.getByTestId('editor-panels-menu').click()
  await page.getByTestId('make-private').click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('Make this document private?')
  await dialog.getByRole('button', { name: 'Make private' }).click()
  await expect(page.getByTestId('private-badge')).toHaveAttribute('data-kind', 'document')
  expect(await anonymousCount(id)).toBe(0)

  // The list beside the document (TES-822): a lock on the row; the Visibility filter keeps or drops it.
  await page.reload()
  const desk = page.getByTestId('desk-list')
  const list = desk.getByTestId('doc-list')
  const search = desk.getByRole('textbox', { name: 'Search documents' })
  await search.fill(tag)
  const row = list.locator('[data-desk-item]').filter({ hasText: tag })
  await expect(row).toHaveCount(1)
  await expect(row.getByTestId('row-private')).toBeVisible()
  /** Pick a value in the Visibility filter: a dimension of the list's Filter; the active value is a chip under the toolbar. */
  const chip = desk.getByTestId('filter-chip-visibility')
  const pick = async (v: 'all' | 'public' | 'private') => {
    if (v === 'all') {
      await chip.getByRole('button', { name: 'Remove filter Visibility' }).click()
      await expect(chip).toHaveCount(0)
      await expect(page).not.toHaveURL(/[?&]visibility=/)
      return
    }
    if (await chip.count()) await chip.getByRole('button', { name: /^Edit filter/ }).click()
    else {
      await desk.getByTestId('add-filter').click()
      await page.getByRole('option', { name: /^Visibility/ }).click()
    }
    const label = v === 'private' ? 'Private' : 'Public'
    await page.getByRole('option', { name: new RegExp(`^${label}`) }).click()
    await expect(chip).toContainText(label)
    await expect(page).toHaveURL(new RegExp(`[?&]visibility=${v}\\b`))
    await expect(desk.getByTestId('add-filter')).toHaveAttribute('data-filters', '1')
  }
  await pick('private')
  await expect(row).toHaveCount(1)
  // Without the search: the demo's private post is there too, and a public one is not.
  await search.fill('')
  await expect(list.locator('[data-desk-item]').filter({ hasText: 'Internal roadmap' })).toHaveCount(1)
  await expect(list.locator('[data-desk-item]').filter({ hasText: 'Hello world' })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true) // no horizontal scroll
  // Public only: the private post is left out.
  await pick('public')
  await search.fill('Hello world')
  await expect(list.locator('[data-desk-item]').filter({ hasText: 'Hello world' }).first()).toBeVisible()
  await search.fill('Internal roadmap')
  await expect(desk.getByTestId('no-matches')).toBeVisible()
  await pick('all')

  // Make it public again: the badge goes and the website sees it.
  await openDoc(page, 'post', id)
  await page.getByTestId('editor-panels-menu').click()
  await page.getByTestId('make-public').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Make public' }).click()
  await expect(page.getByTestId('private-badge')).toHaveCount(0)
  expect(await anonymousCount(id)).toBe(1)
})

test('the demo private post: the Private badge in the editor, keyboard reachable', async ({ page }) => {
  await openDoc(page, 'post', 'internal-roadmap')
  const badge = page.getByTestId('private-badge')
  await expect(badge).toHaveAttribute('data-kind', 'document')
  await expect(badge).toHaveAttribute('tabindex', '0')
  await expect(badge).toHaveAttribute('aria-label', /Private document/)
  expect(await anonymousCount('internal-roadmap')).toBe(0)
})

test('page trees: a page inherits its parent\'s visibility; the menu says where it comes from and resets to it', async ({ page, api }) => {
  const tag = uid('inh')
  const section = await createDoc(api, 'guide', { title: `${tag} section`, slug: `${tag}-section`, _lang: 'en' }, { publish: true })
  const child = await createDoc(api, 'guide', { title: `${tag} child`, slug: `${tag}-child`, _lang: 'en', parent: { _type: 'reference', _ref: section } }, { publish: true })
  expect(await anonymousCount(child)).toBe(1)
  const source = page.getByTestId('visibility-source')
  const openMenu = async () => { await page.getByTestId('editor-panels-menu').click(); await expect(source).toBeVisible() }

  // The section becomes private: the dialog says the child follows, and the website loses both at once.
  await openDoc(page, 'guide', section)
  await openMenu()
  await expect(source).toHaveText('Default of Guide page (public)')
  await page.getByTestId('make-private').click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog.getByTestId('visibility-confirm')).toContainText('1 child page without its own setting follows.')
  await dialog.getByRole('button', { name: 'Make private' }).click()
  await expect(page.getByTestId('private-badge')).toHaveAttribute('data-kind', 'document')
  expect(await anonymousCount(child)).toBe(0)
  await openMenu()
  await expect(source).toHaveText('Set on this page (private)')
  await page.keyboard.press('Escape')

  // The child: private, inherited from the section by name. Nothing to reset.
  await openDoc(page, 'guide', child)
  await expect(page.getByTestId('private-badge')).toBeVisible()
  await openMenu()
  await expect(source).toHaveText(`Inherited from “${tag} section” (private)`)
  await expect(page.getByTestId('reset-visibility')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true) // no horizontal scroll

  // Its own setting wins over the parent's.
  await page.getByTestId('make-public').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Make public' }).click()
  await expect(page.getByTestId('private-badge')).toHaveCount(0)
  expect(await anonymousCount(child)).toBe(1)
  expect(await anonymousCount(section)).toBe(0)
  await openMenu()
  await expect(source).toHaveText('Set on this page (public)')

  // Reset to inherited: the page follows its parent again.
  await page.getByTestId('reset-visibility').click()
  await expect(page.getByRole('alertdialog')).toContainText('Reset to inherited?')
  await expect(page.getByRole('alertdialog').getByTestId('visibility-confirm')).toContainText('becomes private')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reset to inherited' }).click()
  await expect(page.getByTestId('private-badge')).toBeVisible()
  expect(await anonymousCount(child)).toBe(0)
  await openMenu()
  await expect(source).toHaveText(`Inherited from “${tag} section” (private)`)
  await page.keyboard.press('Escape')
})

test('the demo guide: "Launch checklist" inherits from the private section "Internal notes"', async ({ page }) => {
  await openDoc(page, 'guide', 'guide-launch-checklist')
  await expect(page.getByTestId('private-badge')).toBeVisible()
  await page.getByTestId('editor-panels-menu').click()
  await expect(page.getByTestId('visibility-source')).toHaveText('Inherited from “Internal notes” (private)')
  await page.keyboard.press('Escape')
  expect(await anonymousCount('guide-launch-checklist')).toBe(0)
})

// TES-748: the document menu next to Publish. It is the Studio's overflow button (⋯, "More document actions"), its
// items come in labelled groups (on a phone the header's views first, then Publishing, then Document) with Delete last
// on its own, it stays on screen at 375 px, and a toast after restoring a revision does not cover the footer.
// Runs on desktop and at 375 px.
import { test, expect, createDoc, openDoc, isPhoneWidth, uid, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}

test('document menu: a ⋯ button with grouped items, Delete last, on screen', async ({ page, api }) => {
  const id = await createDoc(api, 'post', { title: 'Menu groups' })
  await openDoc(page, 'post', id)
  // TES-792, TES-822: the footer's ⋯ holds the publishing actions; the header's Document panels menu the panels, then the
  // document's own actions, Delete last.
  const publishing = page.getByTestId('publish-menu')
  await expect(publishing).toHaveAccessibleName('More document actions')
  await expect(publishing.locator('svg.lucide-ellipsis')).toHaveCount(1)
  await publishing.click()
  await expect(page.getByRole('menu').locator('[data-slot="dropdown-menu-label"]')).toHaveText(['Publishing'])
  await page.keyboard.press('Escape')
  const trigger = page.getByTestId('editor-panels-menu')
  await expect(trigger).toHaveAccessibleName('Document panels and actions')
  await trigger.click()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  const labels = await menu.locator('[data-slot="dropdown-menu-label"]').allInnerTexts()
  expect(labels.slice(0, 2)).toEqual(['Panels', 'Document'])
  const items = await menu.getByRole('menuitem').allInnerTexts()
  // TES-884: the post has no byline, an error from the start, so Validation is the header's button, not a menu item.
  expect(items.slice(0, 3).map((t) => t.split('\n')[0])).toEqual(['History', 'Referenced by', 'Release'])
  await expect(menu.getByRole('menuitem').last()).toHaveText('Delete')
  const box = (await menu.boundingBox())!
  const width = page.viewportSize()!.width
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(width)
  await noOverflow(page)
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
})

test('document menu: the toast after restoring a revision stays clear of the footer', async ({ page, api }) => {
  // Published, then edited: the published revision is not the current one, so it can be restored.
  const name = uid('Restore toast ')
  const id = await createDoc(api, 'author', { name }, { publish: true })
  await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { name: `${name} (edited)` } } }] } })
  const revisions = (await (await api.get(`/p/${PID}/v1/data/history/production/documents/${id}`)).json()).revisions as { rev: string; kind: string; deleted: boolean }[]
  const first = revisions.find((r) => r.kind === 'publish' && !r.deleted)!.rev
  await openDoc(page, 'author', id)
  const url = new URL(page.url())
  url.searchParams.set('history', first)
  await page.goto(url.toString())
  await expect(page.getByTestId('history-compare')).toHaveAttribute('data-state', 'ready')
  await page.getByTestId('history-restore').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Restore' }).click()
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Revision restored as a draft' })
  await expect(toast).toBeVisible()
  const footer = (await page.getByTestId('editor-footer').boundingBox())!
  // Once it has slid in.
  await expect.poll(async () => { const b = (await toast.boundingBox())!; return b.y + b.height <= footer.y + 1 }, { message: 'the toast ends above the footer' }).toBe(true)
  const t = (await toast.boundingBox())!
  expect(t.x).toBeGreaterThanOrEqual(0)
  expect(t.x + t.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await noOverflow(page)
})

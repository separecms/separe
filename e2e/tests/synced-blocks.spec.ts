// TES-482 (N4): synced blocks in the page editor. The demo's *Support contacts* shows inline in *Your first week* with
// "Synced in 2 pages"; an edit of an original shows in the page that holds it; Edit original opens the original; (0.93)
// Unsync copies the original's text into the page.
// Desktop and 375 px (each run edits an original of its own).
import { test, expect, openDoc, uid, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}

test('synced block: the original inline, its use count, Edit original', async ({ page, api }) => {
  await openDoc(page, 'handbook', 'handbook-first-week')
  const demo = page.locator('[data-testid="synced-block"][data-ref="snippet-support-contacts"]')
  await demo.scrollIntoViewIfNeeded()
  await expect(demo).toHaveAttribute('data-state', 'ready')
  await expect(demo).toContainText('Who to ask')
  await expect(demo.getByTestId('synced-block-count')).toHaveText('Synced in 2 pages')
  await noOverflow(page)

  const original = uid('snippet-e2e-')
  const pageId = uid('handbook-e2e-')
  const write = (actions: unknown[]) => api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions } })
  const made = await write([
    { actionType: 'sanity.action.document.create', publishedId: original, attributes: { _type: 'snippet', title: 'E2E contacts', body: 'Ask in **#editorial**.' } },
    { actionType: 'sanity.action.document.create', publishedId: pageId, attributes: { _type: 'handbook', title: 'E2E synced page', body: `Intro.\n\n[syncedBlock: doc:${original}]` } },
  ])
  expect(made.ok(), await made.text()).toBe(true)
  try {
    await openDoc(page, 'handbook', pageId)
    const block = page.locator(`[data-testid="synced-block"][data-ref="${original}"]`)
    await expect(block).toContainText('Ask in #editorial.')
    await expect(block.getByTestId('synced-block-count')).toHaveText('Synced in 1 page')
    const edit = await write([{ actionType: 'sanity.action.document.edit', publishedId: original, patch: { set: { body: 'Ask in **#help** first.' } } }])
    expect(edit.ok(), await edit.text()).toBe(true)
    await page.reload()
    await expect(page.locator(`[data-testid="synced-block"][data-ref="${original}"]`)).toContainText('Ask in #help first.')
    await page.locator(`[data-testid="synced-block"][data-ref="${original}"]`).getByTestId('synced-block-edit-original').click()
    await expect(page).toHaveURL(new RegExp(original))
    await expect(page.getByTestId('editor-footer')).toBeVisible()
  } finally {
    await write([{ actionType: 'sanity.action.document.delete', publishedId: pageId }, { actionType: 'sanity.action.document.delete', publishedId: original }])
  }
})

test('0.93: Unsync copies the original\'s text into the page; the original stays synced elsewhere', async ({ page, api }) => {
  const original = uid('snippet-e2e-')
  const pageId = uid('handbook-e2e-')
  const write = (actions: unknown[]) => api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions } })
  const made = await write([
    { actionType: 'sanity.action.document.create', publishedId: original, attributes: { _type: 'snippet', title: 'E2E unsync', body: 'Call **#desk** first.' } },
    { actionType: 'sanity.action.document.create', publishedId: pageId, attributes: { _type: 'handbook', title: 'E2E unsync page', body: `Intro.\n\n[syncedBlock: doc:${original}]` } },
  ])
  expect(made.ok(), await made.text()).toBe(true)
  try {
    await openDoc(page, 'handbook', pageId)
    const block = page.locator(`[data-testid="synced-block"][data-ref="${original}"]`)
    await expect(block).toHaveAttribute('data-state', 'ready')
    await noOverflow(page)
    await block.hover()
    await block.getByTestId('synced-block-unsync').click()
    await expect(page.getByText('Unsynced: the text is this page\'s own now')).toBeVisible()
    await expect(page.locator(`[data-testid="synced-block"][data-ref="${original}"]`)).toHaveCount(0)
    await expect(page.locator('[contenteditable="true"]').getByText('Call #desk first.')).toBeVisible()
    await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
    // The draft holds the copy (a new key), the original is unchanged.
    await expect.poll(async () => {
      const r = await api.get(`/p/${PID}/v1/data/doc/production/drafts.${pageId}`)
      const body = ((await r.json()).documents?.[0]?.body ?? []) as { _type: string }[]
      return body.map((b) => b._type).join(',')
    }).toBe('block,block')
    const o = await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${original}`)).json() // created as a draft
    expect(o.documents[0].body[0].children[1].text).toBe('#desk')
  } finally {
    await write([{ actionType: 'sanity.action.document.delete', publishedId: pageId }, { actionType: 'sanity.action.document.delete', publishedId: original }])
  }
})

// L2 field specs: a fresh "Field showcase" document per test (so parallel workers never share one), opened on a tab.
import type { APIRequestContext, Page } from '@playwright/test'
import { createDoc, expect, groq, openDoc, uid } from './fixtures.ts'

export async function openShowcase(page: Page, api: APIRequestContext, tab: string, attributes: Record<string, unknown> = {}) {
  const id = await createDoc(api, 'fieldShowcase', { title: uid('Showcase '), ...attributes })
  await openDoc(page, 'fieldShowcase', id)
  // The desk may still settle its URL right after opening; click until the tab sticks.
  const t = page.getByRole('tab', { name: tab, exact: true })
  await expect(async () => { await t.click(); await expect(t).toHaveAttribute('aria-selected', 'true', { timeout: 1000 }) }).toPass({ timeout: 10_000 })
  await expect(page.getByTestId('save-indicator')).toBeVisible()
  return id
}

/** Reads a projection of the draft (use with expect.poll: autosave runs 800 ms after the last edit). */
export const draft = (api: APIRequestContext, id: string, projection: string) => () => groq(api, `*[_id == "drafts.${id}"][0]${projection}`, 'raw')
export const poll = <T>(fn: () => Promise<T>) => expect.poll(fn, { timeout: 15_000 })

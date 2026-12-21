// TES-920: many Studio tabs in one browser. A browser opens at most six connections to a server over HTTP/1.1, shared by
// all its tabs, and every live stream holds one, so a tab behind another closes its streams (admin/src/lib/tab-visible.ts):
// with seven tabs open, switching projects still loads, and a tab that comes back shows what changed meanwhile.
import { test, expect, uid, createDoc, openDoc, PID, seeded } from '../support/fixtures.ts'
import type { BrowserContext, Page } from '@playwright/test'

/** Playwright keeps every page visible; these pages are hidden and shown by the test, as tabs of one window are. */
async function tabs(context: BrowserContext) {
  await context.addInitScript(() => {
    let state = 'visible'
    Object.defineProperty(document, 'visibilityState', { get: () => state })
    Object.defineProperty(document, 'hidden', { get: () => state === 'hidden' })
    Object.assign(window, { setTab: (s: string) => { state = s; document.dispatchEvent(new Event('visibilitychange')) } })
  })
}
const setTab = (page: Page, state: 'visible' | 'hidden') => page.evaluate((s) => (window as unknown as { setTab: (s: string) => void }).setTab(s), state)

/** The open live streams of a browser context, by page. */
function streams(context: BrowserContext) {
  const open = new Map<object, Page>()
  context.on('request', (r) => { if (/\/data\/live\/|\/inbox\/events/.test(r.url())) open.set(r, r.frame().page()) })
  for (const e of ['requestfinished', 'requestfailed'] as const) context.on(e, (r) => { open.delete(r) })
  return { total: () => open.size, of: (page: Page) => [...open.values()].filter((p) => p === page).length }
}

test('seven tabs: only the tab in front holds live streams, and switching projects loads', async ({ context, api }) => {
  await tabs(context)
  const live = streams(context)
  const { projects } = await (await api.get('/v1/projects')).json() as { projects: { id: string }[] }
  const others = projects.map((p) => p.id).filter((id) => id !== PID).slice(0, 3)
  expect(others.length).toBe(3)

  let front: Page | null = null
  for (let i = 0; i < 7; i++) {
    if (front) await setTab(front, 'hidden')
    front = await context.newPage()
    await front.goto(`${seeded.url}/admin/p/${PID}/production/content`)
    await expect(front.getByTestId('project-switcher').first()).toBeVisible()
    const here = front
    await expect.poll(() => live.of(here)).toBe(2) // the dataset's stream and the Inbox's
    await expect.poll(() => live.total()).toBe(2)
  }

  // Switch projects in the front tab (none of them loaded before, so nothing comes from its cache): each project's requests are answered, and its streams replace the last ones.
  for (const pid of others) {
    const answered = front!.waitForResponse((r) => r.url().includes(`/p/${pid}/v1/structure/production/resolve`) && r.ok())
    await front!.evaluate((path) => { history.pushState({}, '', path); dispatchEvent(new PopStateEvent('popstate', { state: {} })) }, `/admin/p/${pid}/production/content`)
    await answered
    await expect.poll(() => live.total()).toBe(2)
  }
})

test('a tab that comes back shows what changed while it was hidden', async ({ context, api }) => {
  await tabs(context)
  const live = streams(context)
  const id = await createDoc(api, 'author', { name: uid('Before '), role: 'Writer' })
  const page = await context.newPage()
  await openDoc(page, 'author', id)
  await expect.poll(() => live.of(page)).toBe(2)

  await setTab(page, 'hidden')
  await expect.poll(() => live.of(page)).toBe(0)
  const name = uid('After ')
  const r = await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [{ patch: { id: `drafts.${id}`, set: { name } } }] } })
  expect(r.ok(), await r.text()).toBe(true)
  await page.waitForTimeout(1000)
  await expect(page.getByLabel('Name', { exact: true }).first()).not.toHaveValue(name)

  await setTab(page, 'visible')
  await expect.poll(() => live.of(page)).toBe(2)
  await expect(page.getByLabel('Name', { exact: true }).first()).toHaveValue(name)
})

test('a tab opened in the background connects when it comes to the front, and catches up', async ({ context, api }) => {
  await tabs(context)
  const live = streams(context)
  const id = await createDoc(api, 'author', { name: uid('Before '), role: 'Writer' })
  const page = await context.newPage()
  await page.addInitScript(() => (window as unknown as { setTab: (s: string) => void }).setTab('hidden'))
  await openDoc(page, 'author', id)
  const field = page.getByLabel('Name', { exact: true }).first()
  await expect(field).toHaveValue(/^Before /)
  const name = uid('After ')
  const r = await api.post(`/p/${PID}/v1/data/mutate/production`, { data: { mutations: [{ patch: { id: `drafts.${id}`, set: { name } } }] } })
  expect(r.ok(), await r.text()).toBe(true)
  await page.waitForTimeout(1000)
  expect(live.of(page)).toBe(0)

  await setTab(page, 'visible')
  await expect.poll(() => live.of(page)).toBe(2)
  await expect(field).toHaveValue(name)
})

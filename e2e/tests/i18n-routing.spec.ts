// WS-K 0.5 (TES-247, TES-248): the UI dictionary, the redirect manager, translation sync badges and "copy from
// another language". Runs on desktop and at 375 px (mobile project).
import type { Page } from '@playwright/test'
import { test, expect, uid, createDoc, openDoc, studio, PID } from '../support/fixtures.ts'

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

test('Dictionary: add a key with a text per language; the delivery API serves it', async ({ page, api }) => {
  const key = `e2e.${uid('k')}`
  await page.goto(studio('/translations/dictionary'))
  await expect(page.getByRole('heading', { name: 'Dictionary', level: 1 })).toBeVisible()
  await expect(page.getByText('nav.contact').filter({ visible: true }).first()).toBeVisible()
  await noHorizontalScroll(page)

  // 0.55: Add key opens a page of its own (it was a side sheet).
  await page.getByRole('link', { name: 'Add key' }).click()
  const form = page.getByTestId('dictionary-key-page')
  await expect(page.getByRole('heading', { level: 1, name: 'New key' })).toBeVisible()
  await form.getByLabel('Key').fill(key)
  await form.getByRole('textbox', { name: /^en English/ }).fill('Read the {name} guide')
  await form.getByRole('textbox', { name: /^de Deutsch/ }).fill('Lesen Sie die Anleitung')
  // The German text lacks {name}: the editor warns before saving.
  await expect(form.getByText(/Uses no placeholders/)).toBeVisible()
  await form.getByRole('textbox', { name: /^de Deutsch/ }).fill('Lesen Sie die Anleitung zu {name}')
  await noHorizontalScroll(page)
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByTestId('dictionary-page')).toBeVisible()
  await page.getByLabel('Search the dictionary').fill(key)
  await expect(page.getByText(key).filter({ visible: true }).first()).toBeVisible()

  const res = await api.get(`/p/${PID}/v1/i18n/dictionary?locale=de&prefix=${encodeURIComponent(key)}`)
  expect((await res.json()).messages[key]).toBe('Lesen Sie die Anleitung zu {name}')
  await api.put(`/v1/projects/${PID}/i18n/dictionary`, { data: { entries: { [key]: null } } })
})

test('Redirects: add one in Settings; the resolver answers with it', async ({ page, api }) => {
  const from = `/${uid('e2e-old-')}`
  await page.goto(studio('/settings/languages/redirects'))
  await expect(page.getByRole('heading', { name: 'Redirects', level: 1 })).toBeVisible()
  await expect(page.getByText('/news').filter({ visible: true }).first()).toBeVisible() // the seed's managed redirect
  await noHorizontalScroll(page)

  await page.getByRole('button', { name: 'Add redirect' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('From', { exact: true }).fill(from)
  await dialog.getByLabel('To', { exact: true }).fill('/blog')
  await dialog.getByRole('button', { name: 'Add redirect' }).click()
  await expect(dialog).toBeHidden()
  await page.getByLabel('Search redirects').fill(from)
  await expect(page.getByText(from).filter({ visible: true }).first()).toBeVisible()

  const r = await (await api.get(`/p/${PID}/v1/routes/production/resolve?path=${encodeURIComponent(from)}`)).json()
  expect(r).toMatchObject({ status: 308, redirect: '/blog', reason: 'redirect' })

  // A loop is refused with a readable error.
  await page.getByRole('button', { name: 'Add redirect' }).click()
  await dialog.getByLabel('From', { exact: true }).fill('/blog')
  await dialog.getByLabel('To', { exact: true }).fill(from)
  await dialog.getByRole('button', { name: 'Add redirect' }).click()
  await expect(page.getByText(/Redirect loop/).first()).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  const list = await (await api.get(`/v1/projects/${PID}/redirects/production`)).json()
  const id = list.redirects.find((x: { from: string }) => x.from === from).id
  await api.delete(`/v1/projects/${PID}/redirects/production/${id}`)
})

test('Translation sync: copy fields of a translation show “Synced” and can be unlinked', async ({ page, api }) => {
  const slug = uid('sync-')
  const src = await createDoc(api, 'post', { title: 'Sync source', slug: { _type: 'slug', current: slug }, publishedAt: '2026-11-03T09:00:00Z', author: { _type: 'reference', _ref: 'ada-lovelace' }, _lang: 'en', _sites: ['main'] }, { publish: true })
  const res = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'separe.action.document.translate', publishedId: src, lang: 'de', attributes: { title: 'Synchronisierung', slug: { _type: 'slug', current: `${slug}-de` } } }] } })
  expect(res.ok()).toBe(true)
  await openDoc(page, 'post', `${src}--de`)
  const field = page.locator('[data-path="publishedAt"]')
  await expect(field.getByTestId('sync-badge')).toContainText('Synced')
  await noHorizontalScroll(page)
  await field.getByRole('button', { name: /^Unlink/ }).click()
  await expect(field.getByTestId('sync-badge')).toContainText('Unlinked')
  await expect.poll(async () => (await (await api.get(`/p/${PID}/v1/data/doc/production/drafts.${src}--de`)).json()).documents?.[0]?._syncUnlinked).toEqual(['publishedAt'])
})

test('Field-level i18n: “Copy from another language” fills the current language', async ({ page, api }) => {
  const id = await createDoc(api, 'page', { title: { en: 'Copy me' }, slug: { _type: 'slug', current: uid('copy-') }, _sites: ['main'] })
  await page.addInitScript((pid) => localStorage.setItem(`separe.locale.${pid}`, JSON.stringify('de')), PID)
  await openDoc(page, 'page', id)
  const title = page.locator('[data-path="title"]')
  await title.getByRole('button', { name: /Copy Title from another language/ }).click()
  await page.getByRole('menuitem', { name: /English/ }).click()
  await expect(title.getByRole('textbox')).toHaveValue('Copy me')
})

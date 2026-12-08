// 0.43 (workstream C): page trees beyond the basics. TES-410: a reference (and an array of references) to a tree type
// picks from a searchable tree whose results and chips show each page's path, with the field's filter applied.
// TES-411: a tree of 1,200 pages loads level by level, searches on the server and still moves pages (Move to…, keyboard).
// TES-412: a translatable tree type shows one language at a time, creates a translation under the translated parent
// (asking first when the parent is not translated) and syncs the structure from the default language. Desktop and
// 375 px without horizontal scroll. TES-427: an array of pages with options.primary stars its primary chip. The spec starts its own throwaway server (the seeded demo stays untouched).
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { request, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let server: ChildProcess | null = null
let url = ''
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const ref = (id: string) => ({ _type: 'reference', _ref: id })
const slug = (current: string) => ({ _type: 'slug', current })
const DS = 'production'
const BIG_SECTIONS = 12, BIG_PER = 99 // 12 + 12 × 99 = 1,200 pages

test.beforeAll(async () => {
  const name = uid('trees-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the page trees server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@trees.test', password: 'owner-password-1', projectName: 'Trees' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await apiCtx()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.patch(`/v1/projects/${PID}/i18n`, { data: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'de', title: 'Deutsch' }], defaultLanguage: 'en' } } }))
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [
    { name: 'guide', type: 'document', title: 'Guides', tree: {}, fields: [
      { name: 'title', type: 'string', validation: { required: true } },
      { name: 'audience', type: 'string', options: { list: ['staff', 'public'] } },
    ] },
    { name: 'manual', type: 'document', title: 'Manual', tree: {}, fields: [{ name: 'title', type: 'string', validation: { required: true } }] },
    { name: 'site', type: 'document', title: 'Site pages', i18n: 'document', tree: {}, fields: [
      { name: 'title', type: 'string', validation: { required: true } }, { name: 'slug', type: 'slug', options: { source: 'title' } },
    ] },
    { name: 'article', type: 'document', title: 'Articles', fields: [
      { name: 'title', type: 'string' },
      { name: 'guide', type: 'reference', title: 'Guide', to: [{ type: 'guide' }], options: { filter: 'audience == "public"' } },
      { name: 'related', type: 'array', title: 'Related guides', of: [{ type: 'reference', to: [{ type: 'guide' }] }], options: { primary: true } },
      { name: 'mixed', type: 'reference', title: 'Guide or manual', to: [{ type: 'guide' }, { type: 'manual' }] },
    ] },
  ] } }))
  // Guides: two "Overview" pages that only their path tells apart; Billing is staff-only (outside the field's filter).
  await ok(api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: [
    { createOrReplace: { _id: 'start', _type: 'guide', title: 'Getting started', audience: 'public', order: 10 } },
    { createOrReplace: { _id: 'start-overview', _type: 'guide', title: 'Overview', audience: 'public', parent: ref('start'), order: 10 } },
    { createOrReplace: { _id: 'admin', _type: 'guide', title: 'Administration', audience: 'public', order: 20 } },
    { createOrReplace: { _id: 'admin-overview', _type: 'guide', title: 'Overview', audience: 'public', parent: ref('admin'), order: 10 } },
    { createOrReplace: { _id: 'billing', _type: 'guide', title: 'Billing', audience: 'staff', parent: ref('admin'), order: 20 } },
    { createOrReplace: { _id: 'a1', _type: 'article', title: 'Release notes' } },
    // Site pages (en): About › Team › People; Contact. de: About only.
    { createOrReplace: { _id: 'about', _type: 'site', _lang: 'en', title: 'About', slug: slug('about'), order: 10 } },
    { createOrReplace: { _id: 'team', _type: 'site', _lang: 'en', title: 'Team', slug: slug('team'), parent: ref('about'), order: 10 } },
    { createOrReplace: { _id: 'people', _type: 'site', _lang: 'en', title: 'People', slug: slug('people'), parent: ref('team'), order: 10 } },
    { createOrReplace: { _id: 'contact', _type: 'site', _lang: 'en', title: 'Contact', slug: slug('contact'), order: 20 } },
    { createOrReplace: { _id: 'about--de', _type: 'site', _lang: 'de', _translationOf: 'about', title: 'Über uns', slug: slug('ueber-uns'), order: 10 } },
  ] } }))
  // Manual: 1,200 pages (over the 1,000-page threshold, so the tree view loads level by level).
  const docs: Record<string, unknown>[] = []
  for (let s = 0; s < BIG_SECTIONS; s++) {
    docs.push({ _id: `m${s}`, _type: 'manual', title: `Section ${String(s).padStart(2, '0')}`, order: (s + 1) * 10 })
    for (let i = 0; i < BIG_PER; i++) docs.push({ _id: `m${s}-${i}`, _type: 'manual', title: s === 7 && i === 42 ? 'Needle in the manual' : `Page ${s}.${i}`, parent: ref(`m${s}`), order: (i + 1) * 10 })
  }
  for (let i = 0; i < docs.length; i += 600) await ok(api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: docs.slice(i, i + 600).map((d) => ({ createOrReplace: d })) } }))
  await api.dispose()
  await ctx.dispose()
})
test.afterAll(() => { if (server && server.exitCode === null) server.kill('SIGTERM') })

const apiCtx = () => request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
async function signedIn(browser: Browser, mobile: boolean): Promise<{ context: BrowserContext; page: Page }> {
  const [name, value] = auth.cookie.split('=')
  const context = await browser.newContext({ baseURL: url, viewport: mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile })
  await context.addCookies([{ name, value, url }])
  return { context, page: await context.newPage() }
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const getDoc = async (api: APIRequestContext, id: string) => {
  const r = await api.get(`/p/${PID}/v1/data/query/${DS}?query=${encodeURIComponent('*[_id == $id][0]')}&$id=${encodeURIComponent(JSON.stringify(id))}&perspective=drafts`)
  return (await r.json()).result
}
const serverTree = async (api: APIRequestContext, type: string, qs = '') => {
  const r = await api.get(`/p/${PID}/v1/tree/${DS}/${type}${qs}`)
  expect(r.ok()).toBe(true)
  return (await r.json()).nodes.map((n: any) => `${'-'.repeat(n.depth)}${n.id}`)
}

test('tree picker: browse, search with paths, filter, single and multiple references', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiCtx()
  try {
    await page.goto(`/admin/p/${PID}/${DS}/content/article/a1`)
    const single = page.locator('[data-path="guide"]')
    await expect(single.getByTestId('pages-input')).toBeVisible()
    // Mixed targets keep the flat picker.
    await expect(page.locator('[data-path="mixed"]').getByTestId('pages-input')).toHaveCount(0)
    await single.getByRole('combobox').click()
    const picker = page.getByTestId('pages-picker')
    await expect(picker.getByRole('option', { name: /Getting started/ })).toBeVisible()
    // Browse: a small tree opens fully; Billing is outside the field's filter (shown for structure, not pickable).
    await expect(picker.getByRole('option', { name: /Billing/ })).toContainText('not allowed')
    // Fold a branch from the keyboard (← on Administration), unfold with →.
    await expect(picker.locator('[cmdk-item][data-selected=true]')).toHaveAttribute('data-page-id', 'start')
    await picker.getByRole('combobox').press('ArrowDown')
    await picker.getByRole('combobox').press('ArrowDown')
    await expect(picker.locator('[cmdk-item][data-selected=true]')).toHaveAttribute('data-page-id', 'admin')
    await picker.getByRole('combobox').press('ArrowLeft')
    await expect(picker.getByRole('option', { name: /Billing/ })).toHaveCount(0)
    await picker.getByRole('combobox').press('ArrowRight')
    await expect(picker.getByRole('option', { name: /Billing/ })).toBeVisible()
    // Search: two "Overview" pages, told apart by their path.
    await picker.getByRole('combobox').fill('overview')
    await expect(picker.getByTestId('page-option-path')).toHaveText(['Getting started', 'Administration'])
    if (mobile) await noOverflow(page)
    await picker.locator('[data-page-id="admin-overview"]').click()
    await expect(single.getByTestId('page-chip')).toContainText('Overview')
    await expect(single.getByTestId('page-chip-path')).toHaveText('Administration')
    await expect.poll(async () => (await getDoc(api, 'a1'))?.guide?._ref, { timeout: 10_000 }).toBe('admin-overview')

    // Array of references: chips with paths, toggled from the list.
    const multi = page.locator('[data-path="related"]')
    await multi.getByRole('combobox').click()
    await picker.getByRole('combobox').fill('overview')
    await picker.getByRole('option', { name: /Getting started/ }).click()
    await picker.getByRole('combobox').fill('billing')
    await picker.getByRole('option', { name: /Billing/ }).click()
    await page.keyboard.press('Escape')
    await expect(multi.getByTestId('page-chip')).toHaveCount(2)
    await expect(multi.getByTestId('page-chip-path')).toHaveText(['Getting started', 'Administration'])
    await expect.poll(async () => ((await getDoc(api, 'a1'))?.related ?? []).map((r: any) => r._ref), { timeout: 10_000 }).toEqual(['start-overview', 'billing'])
    // TES-427: options.primary in the tree picker: the first page is primary until another chip is starred.
    await expect(multi.getByRole('button', { name: 'Primary related: Overview' })).toHaveAttribute('aria-pressed', 'true')
    await multi.getByRole('button', { name: 'Make Billing the primary related' }).click()
    await expect(multi.getByRole('button', { name: 'Primary related: Billing' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('pages-picker')).toHaveCount(0) // starring does not open the picker
    await expect.poll(async () => (await getDoc(api, 'a1'))?.primaryRelated?._ref, { timeout: 10_000 }).toBe('billing')
    // Removing the primary page moves it to the remaining one.
    await multi.getByRole('button', { name: 'Remove Billing' }).click()
    await expect(multi.getByTestId('page-chip')).toHaveCount(1)
    await expect.poll(async () => (await getDoc(api, 'a1'))?.primaryRelated?._ref, { timeout: 10_000 }).toBe('start-overview')
    if (mobile) await noOverflow(page)
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('large tree: levels load on demand, server search, Move to… and keyboard moves', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiCtx()
  try {
    await page.goto(`/admin/p/${PID}/${DS}/content/manual`)
    const tree = page.getByTestId('page-tree')
    await expect(tree.getByTestId('doc-count')).toHaveText('1,200')
    const row = (id: string) => tree.locator(`[data-page-id="${id}"]`)
    await expect(tree.getByTestId('page-tree-row')).toHaveCount(BIG_SECTIONS)
    if (!mobile) await expect(tree.getByTestId('page-tree-lazy-note')).toBeVisible()
    // Expanding a section loads its level.
    await row('m3').getByRole('button', { name: 'Expand Section 03' }).click()
    await expect(row('m3-98')).toBeVisible()
    await expect(row('m3')).toHaveAttribute('aria-expanded', 'true')
    // The filter searches all pages on the server (the page sits in a level that is not loaded).
    await tree.getByLabel('Filter pages').fill('needle')
    await expect(row('m7-42')).toBeVisible()
    await expect(row('m7')).toBeVisible()
    await tree.getByLabel('Filter pages').fill('')
    // Keyboard: Alt+↓ moves a page down among its loaded siblings.
    await row('m3-0').focus()
    await page.keyboard.press('Alt+ArrowDown')
    await expect.poll(async () => (await serverTree(api, 'manual', '?parent=m3&limit=2')).join(',')).toBe('-m3-1,-m3-0')
    // Move to… searches on the server: move a page of section 3 under the needle's section 7 page.
    await row('m3-5').getByRole('button', { name: /Actions for/ }).click()
    await page.getByRole('menuitem', { name: /Move to/ }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByPlaceholder(/under/).fill('needle')
    await dialog.getByRole('option', { name: /Needle in the manual/ }).click()
    await expect.poll(async () => (await serverTree(api, 'manual', '?parent=m7-42')).join(',')).toBe('--m3-5')
    if (mobile) await noOverflow(page)
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('translatable tree: language switcher, translation under the translated parent, structure sync', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiCtx()
  try {
    await page.goto(`/admin/p/${PID}/${DS}/content/site`)
    const tree = page.getByTestId('page-tree')
    const row = (id: string) => tree.locator(`[data-page-id="${id}"]`)
    await expect(row('people')).toBeVisible()
    await expect(row('about').getByTestId('page-translations')).toContainText('2/2')
    await expect(row('team').getByTestId('page-translations')).toContainText('1/2')
    if (mobile) await noOverflow(page)
    // The language switcher shows the German tree (URL state).
    await tree.getByTestId('page-tree-lang').click()
    await page.getByRole('option', { name: /Deutsch/ }).click()
    await expect(page).toHaveURL(/lang=de/)
    await expect(row('about--de')).toBeVisible()
    await expect(row('about')).toHaveCount(0)
    await expect(tree.getByTestId('doc-count')).toHaveText('1')

    // Translate People into German: Team has no German version yet, so the Studio asks; translate Team first.
    await page.goto(`/admin/p/${PID}/${DS}/content/site/people`)
    await page.getByRole('button', { name: /Language en\. Translations/ }).click()
    await page.getByRole('menuitem', { name: /Deutsch/ }).click()
    const ask = page.getByRole('alertdialog')
    await expect(ask).toContainText('“Team” has no Deutsch version yet')
    await ask.getByRole('button', { name: 'Translate “Team” first' }).click()
    await expect(page.getByTestId('editor-title-block')).toContainText('team--de') // the parent's German draft has no title yet
    expect(await serverTree(api, 'site', '?lang=de')).toEqual(['about--de', '-team--de', '--people--de'])

    // Move Contact under About in English, then sync the German structure (dry run first).
    expect((await api.post(`/p/${PID}/v1/data/actions/${DS}`, { data: { actions: [{ actionType: 'separe.action.document.translate', publishedId: 'contact', lang: 'de', attributes: { title: 'Kontakt' } }] } })).ok()).toBe(true)
    expect((await api.post(`/p/${PID}/v1/tree/${DS}/site/move`, { data: { id: 'contact', parent: 'about' } })).ok()).toBe(true)
    await page.goto(`/admin/p/${PID}/${DS}/content/site?lang=de`)
    await tree.getByRole('button', { name: 'More page tree actions' }).click()
    await page.getByTestId('page-tree-sync').click()
    const sync = page.getByTestId('sync-structure-dialog')
    await expect(sync.getByTestId('sync-summary')).toHaveText('1 page will move or reorder')
    await expect(sync.getByRole('list', { name: 'Changes' })).toContainText('Kontakt')
    if (mobile) await noOverflow(page)
    await sync.getByTestId('sync-apply').click()
    await expect.poll(() => serverTree(api, 'site', '?lang=de')).toEqual(['about--de', '-team--de', '--people--de', '-contact--de'])
    await expect(row('contact--de')).toHaveAttribute('aria-level', '2')
  } finally {
    await api.dispose()
    await context.close()
  }
})

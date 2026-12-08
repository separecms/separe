// 0.43 follow-ups of the page trees: "Create …" in the tree picker (at the top level, in the highlighted page, next to
// the referencing page; in the document's language; within maxDepth), the picker of a site-scoped tree shows the
// selected site's pages, and a level of more than 5,000 pages loads in parts ("Load more") in the tree view and the
// picker. Rows and chips show the page's featured image (TES-413) as a thumbnail, the type icon when it has none.
// Desktop and 375 px without horizontal scroll. The spec starts its own throwaway server.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { request, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'
import { png } from '../support/png.ts'

let server: ChildProcess | null = null
let url = ''
let PID = ''
let auth: { cookie: string; csrf: string } = { cookie: '', csrf: '' }
const ref = (id: string) => ({ _type: 'reference', _ref: id })
const DS = 'production'
const FLAT = 5100

test.beforeAll(async () => {
  test.setTimeout(120_000)
  const name = uid('tree2-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the tree follow-ups server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const info = JSON.parse(readFileSync(out, 'utf8'))
  url = info.url
  const ctx = await request.newContext({ baseURL: url })
  const setup = await ctx.post('/v1/auth/setup', { data: { setupToken: info.setupToken, email: 'owner@tree2.test', password: 'owner-password-1', projectName: 'Trees 2' } })
  expect(setup.status(), await setup.text()).toBe(201)
  const sj = await setup.json()
  PID = sj.project.id
  auth = { cookie: (setup.headers()['set-cookie'] ?? '').split(';')[0], csrf: sj.csrfToken }
  const api = await apiCtx()
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
  await ok(api.patch(`/v1/projects/${PID}/i18n`, { data: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'de', title: 'Deutsch' }], defaultLanguage: 'en' } } }))
  await ok(api.put(`/v1/projects/${PID}/sites`, { data: { sites: [{ id: 'main', name: 'Main', url: 'https://main.example' }, { id: 'blog', name: 'Blog', url: 'https://blog.example' }] } }))
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [
    { name: 'guide', type: 'document', title: 'Guides', tree: { maxDepth: 2 }, featuredImage: true, fields: [{ name: 'title', type: 'string', validation: { required: true } }] },
    { name: 'site', type: 'document', title: 'Site pages', i18n: 'document', tree: {}, fields: [
      { name: 'title', type: 'string', validation: { required: true } },
      { name: 'seeAlso', type: 'array', title: 'See also', of: [{ type: 'reference', to: [{ type: 'site' }] }] },
    ] },
    { name: 'place', type: 'document', title: 'Places', siteScoped: true, tree: {}, fields: [{ name: 'title', type: 'string', validation: { required: true } }] },
    { name: 'glossary', type: 'document', title: 'Glossary', tree: {}, fields: [{ name: 'title', type: 'string', validation: { required: true } }] },
    { name: 'article', type: 'document', title: 'Articles', fields: [
      { name: 'title', type: 'string' },
      { name: 'related', type: 'array', title: 'Related guides', of: [{ type: 'reference', to: [{ type: 'guide' }] }] },
      { name: 'place', type: 'reference', title: 'Place', to: [{ type: 'place' }] },
      { name: 'term', type: 'reference', title: 'Term', to: [{ type: 'glossary' }] },
    ] },
  ] } }))
  const up = await ok(api.post(`/p/${PID}/v1/assets/images/${DS}?filename=start.png`, { data: png(64, 40), headers: { 'content-type': 'image/png' } }))
  const asset = (await up.json()).document._id as string
  await ok(api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: [
    { createOrReplace: { _id: 'start', _type: 'guide', title: 'Getting started', order: 10, featuredImage: { _type: 'image', asset: ref(asset) } } },
    { createOrReplace: { _id: 'start-overview', _type: 'guide', title: 'Overview', parent: ref('start'), order: 10 } },
    { createOrReplace: { _id: 'admin', _type: 'guide', title: 'Administration', order: 20 } },
    { createOrReplace: { _id: 'a1', _type: 'article', title: 'Release notes' } },
    { createOrReplace: { _id: 'about', _type: 'site', _lang: 'en', title: 'About', order: 10 } },
    { createOrReplace: { _id: 'team', _type: 'site', _lang: 'en', title: 'Team', parent: ref('about'), order: 10 } },
    { createOrReplace: { _id: 'about--de', _type: 'site', _lang: 'de', _translationOf: 'about', title: 'Über uns', order: 10 } },
    { createOrReplace: { _id: 'team--de', _type: 'site', _lang: 'de', _translationOf: 'team', title: 'Team DE', parent: ref('about--de'), order: 10 } },
    { createOrReplace: { _id: 'p-main', _type: 'place', _sites: ['main'], title: 'Main office', order: 10 } },
    { createOrReplace: { _id: 'p-main-desk', _type: 'place', _sites: ['main'], title: 'Front desk', parent: ref('p-main'), order: 10 } },
    { createOrReplace: { _id: 'p-blog', _type: 'place', _sites: ['blog'], title: 'Blog studio', order: 20 } },
    { createOrReplace: { _id: 'p-blog-under-main', _type: 'place', _sites: ['blog'], title: 'Blog corner', parent: ref('p-main'), order: 30 } },
  ] } }))
  // Glossary: one level of 5,100 terms (over the 5,000 pages one request returns).
  const docs: Record<string, unknown>[] = [{ _id: 'terms', _type: 'glossary', title: 'All terms', order: 10 }]
  for (let i = 0; i < FLAT; i++) docs.push({ _id: `t${i}`, _type: 'glossary', title: `Term ${String(i).padStart(4, '0')}`, parent: ref('terms'), order: (i + 1) * 10 })
  for (let i = 0; i < docs.length; i += 1000) await ok(api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: docs.slice(i, i + 1000).map((d) => ({ createOrReplace: d })) } }))
  await api.dispose()
  await ctx.dispose()
})
test.afterAll(() => { if (server && server.exitCode === null) server.kill('SIGTERM') })

const apiCtx = () => request.newContext({ baseURL: url, extraHTTPHeaders: { cookie: auth.cookie, 'x-csrf-token': auth.csrf } })
async function signedIn(browser: Browser, mobile: boolean, site?: string): Promise<{ context: BrowserContext; page: Page }> {
  const [name, value] = auth.cookie.split('=')
  const context = await browser.newContext({ baseURL: url, viewport: mobile ? { width: 375, height: 812 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile })
  await context.addCookies([{ name, value, url }])
  if (site) await context.addInitScript(([pid, s]) => localStorage.setItem(`separe.site.${pid}`, JSON.stringify(s)), [PID, site])
  return { context, page: await context.newPage() }
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const getDoc = async (api: APIRequestContext, id: string) => {
  const r = await api.get(`/p/${PID}/v1/data/query/${DS}?query=${encodeURIComponent('*[_id == $id][0]')}&$id=${encodeURIComponent(JSON.stringify(id))}&perspective=drafts`)
  return (await r.json()).result
}

test('tree picker: create a page in place (top level, highlighted page, next to this page; language; maxDepth)', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  const api = await apiCtx()
  try {
    await page.goto(`/admin/p/${PID}/${DS}/content/article/a1`)
    const field = page.locator('[data-path="related"]')
    await field.getByRole('combobox').click()
    const picker = page.getByTestId('pages-picker')
    const input = picker.getByRole('combobox')
    // Highlight Administration in the tree, then type a title: create it there or at the top level.
    await expect(picker.locator('[cmdk-item][data-selected=true]')).toHaveAttribute('data-page-id', 'start')
    await input.press('ArrowDown')
    await input.press('ArrowDown')
    await expect(picker.locator('[cmdk-item][data-selected=true]')).toHaveAttribute('data-page-id', 'admin')
    await input.fill('Billing')
    await expect(picker.getByTestId('pages-create')).toHaveText([/Create “Billing” at the top level/, /Create “Billing” in Administration/])
    if (mobile) await noOverflow(page)
    await picker.getByTestId('pages-create').filter({ hasText: 'in Administration' }).click()
    await expect(field.getByTestId('page-chip')).toContainText('Billing')
    await expect(field.getByTestId('page-chip-path')).toHaveText('Administration')
    await expect.poll(async () => ((await getDoc(api, 'a1'))?.related ?? []).length, { timeout: 10_000 }).toBe(1)
    const doc = await getDoc(api, (await getDoc(api, 'a1')).related[0]._ref)
    expect([doc.title, doc.parent?._ref, doc._originalId?.startsWith('drafts.')]).toEqual(['Billing', 'admin', true])
    // maxDepth 2: nothing can go under Overview (already on the second level), so only the top level is offered.
    await input.fill('')
    await expect(picker.locator('[cmdk-item][data-selected=true]')).toHaveAttribute('data-page-id', 'start')
    await input.press('ArrowDown')
    await expect(picker.locator('[cmdk-item][data-selected=true]')).toHaveAttribute('data-page-id', 'start-overview')
    await input.fill('Tips')
    await expect(picker.getByTestId('pages-create')).toHaveCount(1)
    await page.keyboard.press('Escape')

    // A translatable tree: the German page's "See also" offers the German tree, and "next to this page" (Über uns).
    await page.goto(`/admin/p/${PID}/${DS}/content/site/team--de`)
    const seeAlso = page.locator('[data-path="seeAlso"]')
    await seeAlso.getByRole('combobox').click()
    await expect(picker.getByRole('option', { name: /Über uns/ })).toBeVisible()
    await expect(picker.getByRole('option', { name: /^About/ })).toHaveCount(0)
    await picker.getByRole('combobox').fill('Kontakt')
    await picker.getByTestId('pages-create').filter({ hasText: 'in Über uns' }).click()
    await expect(seeAlso.getByTestId('page-chip')).toContainText('Kontakt')
    await expect.poll(async () => ((await getDoc(api, 'team--de'))?.seeAlso ?? []).length, { timeout: 10_000 }).toBe(1)
    const kontakt = await getDoc(api, (await getDoc(api, 'team--de')).seeAlso[0]._ref)
    expect([kontakt._lang, kontakt.parent?._ref]).toEqual(['de', 'about--de'])
    if (mobile) await noOverflow(page)
  } finally {
    await api.dispose()
    await context.close()
  }
})

test('tree picker: a site-scoped tree shows the selected site\'s pages', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile, 'blog')
  try {
    await page.goto(`/admin/p/${PID}/${DS}/content/article/a1`)
    await page.locator('[data-path="place"]').getByRole('combobox').click()
    const picker = page.getByTestId('pages-picker')
    // Blog: its own page, and the blog page whose parent is on the main site at the top level.
    await expect(picker.getByRole('option')).toHaveText([/Blog studio/, /Blog corner/])
    await expect(picker.getByRole('option', { name: /Main office/ })).toHaveCount(0)
    if (mobile) await noOverflow(page)
  } finally {
    await context.close()
  }
})

test('long levels: the tree view and the picker load more than 5,000 pages in parts', async ({ browser }, info) => {
  test.setTimeout(90_000)
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  try {
    await page.goto(`/admin/p/${PID}/${DS}/content/glossary`)
    const tree = page.getByTestId('page-tree')
    await tree.locator('[data-page-id="terms"]').getByRole('button', { name: 'Expand All terms' }).click()
    const more = tree.getByTestId('page-tree-more')
    await expect(more).toContainText('5,000 of 5,100 pages in “All terms”', { timeout: 20_000 })
    await expect(tree.locator('[data-page-id="t5099"]')).toHaveCount(0)
    await more.getByTestId('page-tree-load-more').click()
    await expect(tree.locator('[data-page-id="t5099"]')).toBeAttached({ timeout: 20_000 })
    await expect(more).toHaveCount(0)
    if (mobile) await noOverflow(page)

    // The picker of a reference to the glossary: "Show 100 more" at the end of the level.
    await page.goto(`/admin/p/${PID}/${DS}/content/article/a1`)
    await page.locator('[data-path="term"]').getByRole('combobox').click()
    const picker = page.getByTestId('pages-picker')
    await picker.getByRole('button', { name: 'Expand All terms' }).click()
    const showMore = picker.getByTestId('pages-load-more')
    await expect(showMore).toContainText('Show 100 more (5,000 of 5,100)', { timeout: 20_000 })
    await showMore.click()
    await expect(picker.locator('[data-page-id="t5099"]')).toBeAttached({ timeout: 20_000 })
  } finally {
    await context.close()
  }
})

test('thumbnails: the featured image in tree rows, picker rows and chips; the type icon without one', async ({ browser }, info) => {
  const mobile = info.project.name === 'mobile'
  const { context, page } = await signedIn(browser, mobile)
  try {
    await page.goto(`/admin/p/${PID}/${DS}/content/guide`)
    const tree = page.getByTestId('page-tree')
    await expect(tree.locator('[data-page-id="start"] img')).toHaveAttribute('src', /\/images\//)
    await expect(tree.locator('[data-page-id="admin"] img')).toHaveCount(0)
    await expect(tree.locator('[data-page-id="admin"] svg').first()).toBeVisible()
    if (mobile) await noOverflow(page)
    await page.goto(`/admin/p/${PID}/${DS}/content/article/a1`)
    const field = page.locator('[data-path="related"]')
    await field.getByRole('combobox').click()
    const picker = page.getByTestId('pages-picker')
    await expect(picker.locator('[data-page-id="start"] img')).toHaveAttribute('src', /\/images\//)
    await picker.locator('[data-page-id="start"]').click()
    await page.keyboard.press('Escape')
    await expect(field.getByTestId('page-chip').filter({ hasText: 'Getting started' }).locator('img')).toHaveAttribute('src', /\/images\//)
    if (mobile) await noOverflow(page)
  } finally {
    await context.close()
  }
})

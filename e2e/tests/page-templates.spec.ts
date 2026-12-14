// TES-482 (N1, 0.84): page templates in the Studio. A project of its own with a Notion-style page tree: New ▾ in the
// page sidebar and the database lists the templates with a preview, a page made from one opens with its placeholders
// filled in (today, the person creating it) and its child pages; a template opens marked "Template" with its
// placeholders as chips and Use template / Make default; Save as template copies a page; the Templates dialog browses,
// sets the default and deletes; templates are in no tree, view or search. Desktop and 375 px (no horizontal scroll).
import { test, expect, uid, adminApi, type APIRequestContext } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const DS = 'production'
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 640
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'horizontal overflow').toBeLessThanOrEqual(1)
const block = (key: string, text: string, style = 'normal') => ({ _type: 'block', _key: key, style, markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })
const TODAY = new Date().toISOString().slice(0, 10)

let PID = ''
let api: APIRequestContext
const studio = (path = '') => `/admin/p/${PID}/${DS}${path}`
const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x }
const templates = async () => (await (await ok(api.get(`/v1/projects/${PID}/datasets/${DS}/templates?type=wiki`))).json()) as { templates: { id: string; title: string; default: boolean }[]; defaults: Record<string, string | null> }

test.beforeAll(async () => {
  api = await adminApi()
  PID = (await (await ok(api.post('/v1/projects', { data: { name: uid('Templates ') } }))).json()).project.id
  await ok(api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } }))
  await ok(api.put(`/v1/projects/${PID}/schema`, { data: { types: [
    { name: 'wiki', type: 'document', title: 'Wiki', tree: {}, editor: { mode: 'document', icon: true, properties: ['owner', 'due'] }, fields: [
      { name: 'title', type: 'string', title: 'Title' }, { name: 'owner', type: 'user', title: 'Owner' }, { name: 'due', type: 'date', title: 'Due' },
      { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block' }] },
    ] },
  ] } }))
  await ok(api.post(`/p/${PID}/v1/data/mutate/${DS}`, { data: { mutations: [
    { createOrReplace: { _id: 'home', _type: 'wiki', title: 'Home', icon: '🏠', order: 10, body: [block('a', 'Welcome')] } },
    { createOrReplace: { _id: 'tpl-notes', _type: 'wiki', _template: true, _templateDescription: 'Agenda, decisions and action items', title: 'Meeting notes', icon: '🗒️', owner: '@me', due: '@today',
      body: [block('h', 'Agenda', 'h2'), block('n', 'Decisions', 'h2')] } },
    { createOrReplace: { _id: 'tpl-brief', _type: 'wiki', _template: true, _templateDescription: 'The goal and a plan', title: 'Project brief', icon: '🧭', owner: '@me', due: '@today+7d', body: [block('g', 'The goal')] } },
    { createOrReplace: { _id: 'tpl-brief-plan', _type: 'wiki', _template: true, title: 'Plan', parent: { _type: 'reference', _ref: 'tpl-brief' }, order: 10 } },
  ] } }))
})

test('New ▾ lists the templates with a preview; a page made from one opens filled in, child pages included', async ({ page }) => {
  await page.goto(studio('/content/wiki'))
  await expect(page.getByTestId('pages-database')).toBeVisible()
  // Templates are in no view, tree or count.
  await expect(page.getByTestId('pages-database').getByTestId('list-count')).toHaveText('1 page')
  if (isPhone(page)) {
    // On a phone the sidebar is a sheet; its New page has the same menu.
    await page.getByTestId('pages-sidebar-open').click()
    await expect(page.locator('[data-testid=pages-sheet][data-state=open]')).toBeVisible()
  }
  const scope = isPhone(page) ? page.locator('[data-testid=pages-sheet][data-state=open]') : page.getByTestId('pages-sidebar')
  await expect(scope.getByRole('treeitem', { name: 'Meeting notes' })).toHaveCount(0)
  await scope.getByTestId('page-tree-new-menu').click()
  const menu = page.getByRole('menu')
  await expect(menu.getByTestId('new-from-template')).toHaveCount(2)
  await expect(menu.getByRole('menuitem', { name: /Meeting notes/ })).toContainText('Agenda, decisions and action items')
  if (!isPhone(page)) {
    await menu.getByRole('menuitem', { name: /Project brief/ }).hover()
    const preview = page.getByTestId('new-menu-preview')
    await expect(preview).toContainText('Project brief')
    await expect(preview).toContainText('Today + 7 days')
    await expect(preview).toContainText('1 child page come along')
  }
  if (isPhone(page)) await noSideScroll(page)
  // Keyboard: the menu is a menu; Enter on Project brief creates the page.
  await menu.getByRole('menuitem', { name: /Project brief/ }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('editor-title')).toHaveText('Project brief')
  const id = decodeURIComponent(page.url().split('/').pop()!.split('?')[0])
  // @me is the person creating it; @today+7d a date a week from today; the child page came along.
  await expect(page.getByTestId('page-properties')).toContainText('Owner')
  await expect(page.getByTestId('template-badge')).toHaveCount(0)
  await expect.poll(async () => {
    const r = await (await api.get(`/p/${PID}/v1/data/query/${DS}?perspective=drafts&query=${encodeURIComponent(`*[_id == "${id}"][0]{ "owner": owner.id, due, "kids": count(*[_type == "wiki" && parent._ref == "${id}"]) }`)}`)).json()
    return r.result
  }).toMatchObject({ kids: 1 })
  const r = await (await api.get(`/p/${PID}/v1/data/query/${DS}?perspective=drafts&query=${encodeURIComponent(`*[_id == "${id}"][0]{ "owner": owner.id, due }`)}`)).json()
  expect(r.result.owner).toMatch(/^usr_/)
  expect(r.result.due > TODAY).toBe(true)
  if (isPhone(page)) await noSideScroll(page)
})

test('a template opens marked Template, placeholders as chips; Make default; Save as template; the Templates dialog', async ({ page }) => {
  await page.goto(studio('/content/wiki/tpl-notes'))
  await expect(page.getByTestId('template-badge')).toBeVisible()
  const banner = page.getByTestId('template-banner')
  await expect(banner).toContainText('Template')
  await expect(page.locator('[data-testid=placeholder-chip][data-token="@me"]')).toContainText('You')
  await expect(page.locator('[data-testid=placeholder-chip][data-token="@today"]')).toContainText('Today')
  if (isPhone(page)) await noSideScroll(page)
  // Make it the default: the sidebar's New page starts from it.
  await banner.getByTestId('template-banner-default').click()
  await expect.poll(async () => (await templates()).defaults.wiki).toBe('tpl-notes')
  await expect(banner.getByTestId('template-banner-default')).toContainText('Remove default')

  // Save a page as a template from its menu.
  await page.goto(studio('/content/wiki/home'))
  await expect(page.getByTestId('editor-title')).toHaveText('Home')
  await page.getByTestId('editor-panels-menu').click()
  await page.getByTestId('save-as-template').click()
  const dialog = page.getByTestId('save-as-template-dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByTestId('save-template-name').fill('Landing page')
  await dialog.getByTestId('save-template-description').fill('A page like Home')
  if (isPhone(page)) await noSideScroll(page)
  await dialog.getByTestId('save-template-submit').click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await templates()).templates.map((t) => t.title).sort()).toEqual(['Landing page', 'Meeting notes', 'Project brief'])

  // The Templates dialog: the default first, ↓ moves, the preview follows; delete with the in-app confirmation.
  await page.goto(studio('/content/wiki'))
  await expect(page.getByTestId('pages-database')).toBeVisible()
  if (isPhone(page)) {
    await page.getByTestId('pages-sidebar-open').click()
  }
  const scope = isPhone(page) ? page.locator('[data-testid=pages-sheet][data-state=open]') : page.getByTestId('pages-sidebar')
  await scope.getByTestId('page-tree-new-menu').click()
  await page.getByTestId('manage-templates').click()
  const all = page.getByTestId('templates-dialog')
  await expect(all).toBeVisible()
  const list = all.getByTestId('templates-list')
  await expect(list.getByRole('option').first()).toContainText('Meeting notes')
  await list.focus()
  await page.keyboard.press('ArrowDown')
  await expect(all.getByTestId('template-preview')).toContainText(/Landing page|Project brief/)
  if (isPhone(page)) {
    await noSideScroll(page)
    // Nothing inside the dialog scrolls sideways either.
    expect(await all.getByTestId('templates-body').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  }
  await list.getByRole('option', { name: /Landing page/ }).click()
  await all.getByTestId('template-delete').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete template' }).click()
  await expect(list.getByRole('option', { name: /Landing page/ })).toHaveCount(0)
  await expect.poll(async () => (await templates()).templates.length).toBe(2)
  // Use from the dialog: the default template, a new page opens.
  await list.getByRole('option', { name: /Meeting notes/ }).click()
  await all.getByTestId('template-use').click()
  await expect(page.getByTestId('editor-title')).toHaveText('Meeting notes')
  await expect(page.getByTestId('template-badge')).toHaveCount(0)
})

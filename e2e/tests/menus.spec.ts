// TES-727: the Menus plugin's editor in the Studio (on for the Demo site). A new menu: items added with the item
// editor, nested by keyboard (Alt+→) and by drag (to the right), a location picked; autosave writes the nested items.
// A menu whose items link to a deleted page and to a draft-only page marks them. Desktop only.
import type { Page } from '@playwright/test'
import { test, expect, studio, uid, groq, createDoc, openDoc, PID } from '../support/fixtures.ts'

const levels = (page: Page) => page.getByTestId('menu-tree').getByRole('treeitem').evaluateAll((rows) => rows.map((r) => `${r.getAttribute('aria-level')}:${r.getAttribute('aria-label')}`))

test('menus: create a menu, nest items by keyboard and by drag, pick a location', async ({ page, api }) => {
  const title = uid('Menu ')
  await page.goto(studio('/content/menu'))
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await expect(page).toHaveURL(/\/content\/menu\/[^/]+$/)
  const id = decodeURIComponent(page.url().split('/').pop()!)
  try {
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await page.getByRole('textbox', { name: 'Title', exact: true }).fill(title)
    await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
    // A location.
    const header = page.getByTestId('menu-locations').getByRole('checkbox', { name: /Header/ })
    await header.click()
    await expect(header).toBeChecked()
    const tree = page.getByTestId('menu-tree')
    await expect(tree.getByText('No items yet')).toBeVisible()

    // Three items, each labelled in the item editor.
    for (const label of ['Alpha', 'Beta', 'Gamma']) {
      await tree.getByTestId('menu-add-item').click()
      const editor = page.getByTestId('menu-item-editor')
      await expect(editor).toBeVisible()
      await editor.getByRole('textbox').first().fill(label)
      await expect(tree.getByRole('treeitem', { name: label })).toBeVisible()
      await editor.getByRole('button', { name: 'Close the item' }).click()
    }
    expect(await levels(page)).toEqual(['1:Alpha', '1:Beta', '1:Gamma'])

    // Keyboard: Alt+→ puts Beta below Alpha; focus stays on the moved item.
    const beta = tree.getByRole('treeitem', { name: 'Beta' })
    await beta.focus()
    await page.keyboard.press('Alt+ArrowRight')
    await expect.poll(() => levels(page)).toEqual(['1:Alpha', '2:Beta', '1:Gamma'])
    await expect(beta).toBeFocused()
    // Alt+← takes it out again, Alt+→ back in.
    await page.keyboard.press('Alt+ArrowLeft')
    await expect.poll(() => levels(page)).toEqual(['1:Alpha', '1:Beta', '1:Gamma'])
    await page.keyboard.press('Alt+ArrowRight')
    await expect.poll(() => levels(page)).toEqual(['1:Alpha', '2:Beta', '1:Gamma'])

    // Drag: Gamma dragged to the right goes below Alpha, after Beta.
    const gamma = tree.getByRole('treeitem', { name: 'Gamma' })
    await gamma.hover()
    const grip = (await tree.getByRole('button', { name: 'Drag Gamma' }).boundingBox())!
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width / 2 + 10, grip.y + grip.height / 2, { steps: 4 })
    await page.mouse.move(grip.x + grip.width / 2 + 26, grip.y + grip.height / 2, { steps: 8 })
    await page.mouse.up()
    await expect.poll(() => levels(page)).toEqual(['1:Alpha', '2:Beta', '2:Gamma'])

    await expect(page.getByTestId('save-indicator')).toHaveText(/Saved/, { timeout: 15_000 })
    await expect.poll(async () => {
      const d = await groq(api, `*[_id == "drafts.${id}"][0]{title, locations, items}`, 'raw')
      const label = (i: any) => (typeof i?.label === 'string' ? i.label : Object.values(i?.label ?? {})[0])
      return d && { title: d.title, locations: d.locations, items: (d.items ?? []).map((i: any) => [label(i), (i.children ?? []).map(label)]) }
    }).toEqual({ title, locations: ['header'], items: [['Alpha', ['Beta', 'Gamma']]] })
  } finally {
    await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.delete', publishedId: id }] } })
  }
})

test('menus: items that link to a deleted page or a draft-only page are marked', async ({ page, api }) => {
  const draftPage = await createDoc(api, 'page', { title: uid('Draft page ') })
  const link = (ref: string) => ({ _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: ref } })
  const menu = await createDoc(api, 'menu', { title: uid('Broken menu '), items: [
    { _key: 'gone', _type: 'menuItem', label: { en: 'Gone' }, link: link(uid('missing-page-')) },
    { _key: 'draft', _type: 'menuItem', label: { en: 'Draft only' }, link: link(draftPage) },
    { _key: 'fine', _type: 'menuItem', label: { en: 'About' }, link: link('about') },
  ] })
  try {
    await openDoc(page, 'menu', menu)
    const tree = page.getByTestId('menu-tree')
    await expect(tree.getByRole('treeitem', { name: 'Gone' }).getByTestId('menu-item-broken')).toHaveText('Page not found')
    await expect(tree.getByRole('treeitem', { name: 'Draft only' }).getByTestId('menu-item-broken')).toHaveText('Not published')
    await expect(tree.getByRole('treeitem', { name: 'About' }).getByTestId('menu-item-broken')).toHaveCount(0)
  } finally {
    await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [menu, draftPage].map((id) => ({ actionType: 'sanity.action.document.delete', publishedId: id })) } })
  }
})

test('menus: the overview shows each place with its menu as a tree, and fills an empty place', async ({ page, api }) => {
  await page.goto(studio('/plugins/menus/menus'))
  const site = page.getByTestId('menus-site').filter({ has: page.getByRole('heading', { name: 'Separe Demo' }) })
  const header = site.locator('[data-location="header"]')
  await expect(header.getByRole('link', { name: 'Main menu', exact: true })).toBeVisible()
  // Team is an item below About.
  const about = header.getByRole('list', { name: 'Items of Main menu' }).locator('> li').filter({ hasText: 'About' })
  await expect(about.getByRole('list').getByRole('link', { name: 'Team' })).toBeVisible()
  await expect(about).toContainText('/about/team')
  // The Journal has no menu in its header: make one there. It opens as a draft with the place and the website set.
  const empty = page.getByTestId('menus-site').filter({ has: page.getByRole('heading', { name: 'Separe Journal' }) }).locator('[data-location="header"]')
  await expect(empty).toContainText('No menu here yet')
  // An existing menu can take the place too (its draft gets the location).
  const act = (action: object) => api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [action] } })
  await empty.getByRole('button', { name: 'Use an existing one' }).click()
  await page.getByRole('menuitem', { name: 'Journal footer' }).click()
  await expect(page).toHaveURL(/\/content\/menu\/[^/]+$/)
  const footer = decodeURIComponent(page.url().split('/').pop()!)
  expect(await groq(api, `*[_id == "drafts.${footer}"][0].locations`, 'raw')).toEqual(['footer', 'header'])
  expect((await act({ actionType: 'sanity.action.document.discard', draftId: `drafts.${footer}` })).ok()).toBe(true)
  await page.goto(studio('/plugins/menus/menus'))
  await empty.getByRole('button', { name: 'Create a menu' }).click()
  await expect(page).toHaveURL(/\/content\/menu\/[^/]+$/)
  const id = decodeURIComponent(page.url().split('/').pop()!)
  try {
    expect(await groq(api, `*[_id == "drafts.${id}"][0]{title, locations, _sites}`, 'raw')).toEqual({ title: 'Header, Separe Journal', locations: ['header'], _sites: ['blog'] })
    await page.goto(studio('/plugins/menus/menus'))
    await expect(empty).toContainText('Not published')
    await expect(empty.getByRole('link', { name: 'Edit Header, Separe Journal' })).toBeVisible()
  } finally {
    await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.delete', publishedId: id }] } })
  }
})

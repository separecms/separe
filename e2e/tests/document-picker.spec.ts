// TES-674: the document picker (Query builder, saved-view filters, automation tests) searches on the server, so it
// finds a document that is not among the most recently updated ones. Runs in the desktop and the 375 px project.
import { test, expect, studio, uid, PID } from '../support/fixtures.ts'

test('document picker: finds a document that is older than the 200 newest of its type', async ({ page, api }) => {
  const tag = uid('pick')
  const create = (id: string, title: string) => ({ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'category', title: { en: title } } })
  const target = `${tag}-target`
  const first = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [create(target, `Needle ${tag}`)] } })
  expect(first.ok(), await first.text()).toBeTruthy()
  // 205 newer categories push it far off the list of the newest. Other specs browse the categories by position (the
  // reference picker of reference-arrays, the category list of roles), so they are deleted again at the end.
  const ids = [target, ...Array.from({ length: 205 }, (_, i) => `${tag}-f${i}`)]
  try {
    const filler = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: ids.slice(1).map((id, i) => create(id, `Filler ${tag} ${i}`)) } })
    expect(filler.ok(), await filler.text()).toBeTruthy()

    await page.goto(studio('/query'))
    await page.getByRole('tab', { name: 'Builder' }).click()
    const builder = page.getByTestId('query-builder')
    await page.getByLabel('Type', { exact: true }).click()
    await page.getByRole('option', { name: /^Blog post/ }).click()
    await builder.getByRole('button', { name: 'Add filter' }).click()
    await page.getByLabel('Filter 1 field').click()
    await page.getByRole('option', { name: /^Categories/ }).click()

    const value = page.getByRole('combobox', { name: 'Filter 1 value' })
    await value.click()
    const list = page.getByTestId('document-picker-list')
    // Without text: the most recently updated documents, the target not among them.
    await expect(list.getByTestId('document-picker-option').first()).toBeVisible()
    await expect(list.locator(`[data-doc="${target}"]`)).toHaveCount(0)
    // No match: the empty state.
    const search = page.getByPlaceholder('Search documents…')
    await search.fill(`${tag}zzznothing`)
    await expect(list).toContainText('No document matches.')
    // The search finds it; the keyboard picks it.
    await search.fill(`Needle ${tag}`)
    await expect(list.locator(`[data-doc="${target}"]`)).toBeVisible()
    await expect(list.getByTestId('document-picker-option')).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(list).toHaveCount(0)
    await expect(value).toHaveText(`Needle ${tag}`)
    await expect(page).toHaveURL((u) => (u.searchParams.get('builder') ?? '').includes(target))
    // A reload keeps the picked document's title (it is looked up by id, not taken from the list).
    await page.reload()
    await expect(page.getByRole('combobox', { name: 'Filter 1 value' })).toHaveText(`Needle ${tag}`)
  } finally {
    const gone = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: ids.map((id) => ({ actionType: 'sanity.action.document.delete', publishedId: id })) } })
    expect(gone.ok(), await gone.text()).toBeTruthy()
  }
})

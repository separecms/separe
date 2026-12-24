// WS-A (TES-254): the query playground: run with Ctrl/⌘ + Enter, timing and cache status, tree / table / JSON views,
// URL state (a shared link runs on open), errors, and "Run against <dataset>" from the analytics query detail.
// VV: the visual builder writes GROQ (filter, order, limit, fields), keeps its state in the URL and steps aside when
// the query is edited by hand.
import { test, expect, studio } from '../support/fixtures.ts'

const noOverflow = async (page: import('@playwright/test').Page) => {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector('[data-testid="query-playground"]') as HTMLElement
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth)
  })
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}

test('playground: run, views, timing, shareable URL and errors', async ({ page }) => {
  await page.goto(studio('/query'))
  await expect(page.getByRole('heading', { name: 'Query', exact: true })).toBeVisible()
  await page.getByRole('tab', { name: 'GROQ' }).click()
  const editor = page.getByLabel('GROQ query')
  await editor.fill('*[_type == "post"] | order(title asc) [0...5] {_id, title}')
  await editor.press('ControlOrMeta+Enter')
  const stats = page.getByRole('list', { name: 'Run statistics' })
  await expect(stats).toContainText(/\d+ results?/)
  await expect(stats).toContainText(/cache (HIT|MISS|BYPASS)/)
  await expect(stats).toContainText(/round trip/)
  await expect(page.getByRole('tree', { name: 'Result' })).toBeVisible()
  // The same query again is answered from the cache. Specs running in parallel write to the dataset and invalidate
  // it, so run again until a run lands between two writes.
  await expect(async () => {
    await page.getByRole('button', { name: /^Run/ }).click()
    await expect(stats).toContainText('cache HIT', { timeout: 1500 })
  }).toPass({ intervals: [250, 500, 1000], timeout: 45_000 }) // more specs write in parallel since 0.10 (automations, email)
  await page.getByRole('radio', { name: 'Table' }).click()
  await expect(page.getByRole('columnheader', { name: 'title' })).toBeVisible()
  await page.getByRole('radio', { name: 'JSON' }).click()
  await expect(page.locator('pre').filter({ hasText: '"_id"' }).last()).toBeVisible()
  await noOverflow(page)
  // The URL holds the run: reloading it runs the query again. It follows the editor after a moment, and the builder's
  // own query has an order() too, so wait for the one written above.
  await expect(page).toHaveURL(/query=.*order%28title/)
  await page.reload()
  await expect(stats).toContainText(/\d+ results?/)

  // Parameters: a missing $name is offered, invalid JSON is reported, a valid value runs.
  await editor.fill('*[_type == "post" && defined(title)][0...$n]{title}')
  await page.getByRole('button', { name: /Add \$n/ }).click()
  const params = page.getByLabel('Query parameters as JSON')
  await expect(params).toHaveValue(/"n": null/)
  await params.fill('{ "n": ')
  await expect(page.getByRole('alert').filter({ hasText: /JSON|Unexpected|expected/i })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Run/ })).toBeDisabled()
  await params.fill('{ "n": 2 }')
  await editor.press('ControlOrMeta+Enter')
  await expect(stats).toContainText(/^2 results|2 results/)
  await expect(page).toHaveURL(/params=/)

  // Errors come back with the server's message and hint.
  await editor.fill('*[_type == ')
  await editor.press('ControlOrMeta+Enter')
  await expect(page.getByRole('alert').first()).toBeVisible()

  // Perspective and dataset live in the URL too.
  await page.getByLabel('Perspective').click()
  await page.getByRole('option', { name: /Raw/ }).click()
  await expect(page).toHaveURL(/perspective=raw/)
})

test('playground: a shared link runs on open; analytics opens fingerprints here', async ({ page }) => {
  await page.goto(studio('/query?query=' + encodeURIComponent('count(*[_type == $t])') + '&params=' + encodeURIComponent('{"t":"post"}')))
  await expect(page.getByRole('list', { name: 'Run statistics' })).toContainText('number')
  await expect(page.getByRole('tree', { name: 'Result' })).toContainText(/\d+/)

  await page.goto(studio('/analytics/queries?range=7d'))
  await page.getByRole('link', { name: /^Query [0-9a-f]{16}:/ }).first().click() // TES-358: the query's detail page
  await page.getByRole('link', { name: 'Open in Query playground' }).click()
  await expect(page).toHaveURL(/\/query\?query=/)
  await expect(page.getByTestId('query-playground')).toBeVisible()
  await expect(page.getByLabel('GROQ query')).not.toHaveValue('')
})

test('playground: the Functions picker inserts a function at the cursor and scoring runs', async ({ page }) => {
  await page.goto(studio('/query'))
  await page.getByRole('tab', { name: 'GROQ' }).click()
  const editor = page.getByLabel('GROQ query')
  await editor.fill('*[_type == "post"]')
  await editor.press('End')
  await page.getByRole('button', { name: 'Functions' }).click()
  await page.getByPlaceholder('Search functions…').fill('score')
  await page.getByRole('option', { name: /\| score\(/ }).click()
  await expect(editor).toHaveValue('*[_type == "post"] | score(title match $q, boost(body match $q, 2))')
  await expect(editor).toBeFocused() // the cursor is placed after the insertion
  await editor.fill('*[_type == "post"] | score(title match "separe") | order(_score desc)[0...3]{title, _score}')
  await editor.press('ControlOrMeta+Enter')
  await expect(page.getByRole('list', { name: 'Run statistics' })).toContainText(/\d+ results?/)
  await expect(page.getByRole('tree', { name: 'Result' })).toContainText('_score')
  // The picker is usable at phone width without horizontal scrolling.
  await page.getByRole('button', { name: 'Functions' }).click()
  await expect(page.getByPlaceholder('Search functions…')).toBeVisible()
  await page.keyboard.press('Escape')
  await noOverflow(page)
})

test('builder: filter, order, limit and fields write GROQ that runs; URL state; hand edits', async ({ page }) => {
  await page.goto(studio('/query'))
  await page.getByRole('tab', { name: 'Builder' }).click()
  const builder = page.getByTestId('query-builder')
  const editor = page.getByLabel('GROQ query')
  await expect(editor).not.toBeEditable() // the builder writes it
  await page.getByLabel('Type', { exact: true }).click()
  await page.getByRole('option', { name: /^Blog post/ }).click()

  // Filter: the title contains the word "hello"
  await builder.getByRole('button', { name: 'Add filter' }).click()
  await page.getByLabel('Filter 1 field').click()
  await page.getByRole('option', { name: /^Title/ }).click()
  await page.getByLabel('Filter 1 operator').click()
  await page.getByRole('option', { name: 'contains' }).click()
  await page.getByLabel('Filter 1 value').fill('hello')
  // Order: published, newest first; five results
  await page.getByLabel('Sort 1 field').click()
  await page.getByRole('option', { name: /^Published at/ }).click() // sentence case (TES-820)
  await page.getByLabel('Limit').fill('5')
  // Fields: the byline (TES-569), its people expanded to their names
  await builder.getByRole('checkbox', { name: /^Byline/ }).check()
  await builder.getByRole('checkbox', { name: /Expand the people/ }).check()

  await expect(editor).toHaveValue([
    '*[_type == "post" && title match $title] | order(publishedAt desc) [0...5] {',
    '  _id,',
    '  title,',
    '  "author": author[]{role, "person": person->{_id, name}}',
    '}',
  ].join('\n'))
  await expect(page.getByLabel('Query parameters as JSON')).toHaveValue('{\n  "title": "hello"\n}')
  await page.getByRole('button', { name: /^Run/ }).click()
  await expect(page.getByRole('list', { name: 'Run statistics' })).toContainText(/[1-5] results?/)
  await page.getByRole('radio', { name: 'JSON' }).click()
  await expect(page.locator('pre').filter({ hasText: '"author"' }).last()).toContainText('"name": "Ada Lovelace"')
  await noOverflow(page)

  // Literal values instead of parameters
  await builder.getByRole('switch', { name: 'Use parameters' }).click()
  await expect(editor).toHaveValue(/title match "hello"/)
  await expect(page.getByLabel('Query parameters as JSON')).toHaveValue('')
  await builder.getByRole('switch', { name: 'Use parameters' }).click()

  // The URL keeps the builder: a reload restores the form and runs the query
  // The URL follows the form after a short debounce: wait for the latest state before reloading
  await expect(page).toHaveURL((u) => { try { const b = JSON.parse(u.searchParams.get('builder') ?? ''); return b.filters?.[0]?.value === 'hello' && b.params === true } catch { return false } })
  await page.reload()
  await expect(page.getByLabel('Filter 1 value')).toHaveValue('hello')
  await expect(page.getByRole('list', { name: 'Run statistics' })).toContainText(/results?/)

  // A hand edit in the GROQ tab: the builder steps aside until "Start over"
  await page.getByRole('tab', { name: 'GROQ' }).click()
  await editor.fill('*[_type == "post"][0...2]{title}')
  await page.getByRole('tab', { name: 'Builder' }).click()
  await expect(page.getByText('The query was edited by hand')).toBeVisible()
  await expect(builder).toBeHidden()
  await page.getByRole('button', { name: 'Start over from the builder' }).click()
  await expect(editor).toHaveValue(/title match \$title/)
  await expect(builder).toBeVisible()
  await noOverflow(page)
})

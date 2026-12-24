// TES-756: the GraphQL mode of the Query screen: a first query that works, the picker, the schema, variables, errors,
// a shareable link, and no trace of it while the module is off.
import { test, expect, studio, PID } from '../support/fixtures.ts'

test('GraphQL: a first query, the picker, variables, the schema, errors and a shared link', async ({ page }) => {
  await page.goto(studio('/query'))
  await page.getByRole('tab', { name: 'GraphQL' }).click()
  const editor = page.getByLabel('GraphQL query')
  const stats = page.getByRole('list', { name: 'Run statistics' })
  await expect(editor).toHaveValue(/allPost\(limit: 10\)/) // made from this project's schema
  await editor.press('ControlOrMeta+Enter')
  await expect(stats).toContainText(/cache (HIT|MISS|BYPASS)/)
  await page.getByRole('radio', { name: 'Table' }).click()
  await expect(page.getByRole('columnheader', { name: 'title' })).toBeVisible()

  // The picker replaces an untouched query, and adds to one that was edited.
  const pick = async (name: string) => {
    await page.getByRole('button', { name: 'Queries' }).click()
    await page.getByPlaceholder('Search queries…').fill(name)
    await page.getByRole('option', { name: new RegExp(`^${name}`) }).first().click()
  }
  await pick('postCount')
  await expect(editor).toHaveValue('{\n  postCount\n}')
  await editor.fill('query Latest($n: Int!) {\n  allPost(limit: $n) {\n    title\n  }\n}')
  await pick('authorCount')
  await expect(editor).toHaveValue(/title\n {2}\}\n {2}authorCount\n\}$/)

  // Variables: invalid JSON blocks the run, a missing value is the server's error, a value runs.
  const variables = page.getByLabel('Query variables as JSON')
  await variables.fill('{ "n": ')
  await expect(page.getByRole('button', { name: /^Run/ })).toBeDisabled()
  await variables.fill('')
  await editor.press('ControlOrMeta+Enter')
  await expect(page.getByText('graphql_invalid_variables')).toBeVisible()
  await variables.fill('{ "n": 2 }')
  await editor.press('ControlOrMeta+Enter')
  await page.getByRole('radio', { name: 'JSON' }).click()
  await expect(page.getByTestId('query-json')).toContainText('"authorCount"')

  // The link holds the operation and its variables, and runs on open.
  await expect(page).toHaveURL(/graphql=.*variables=/)
  await page.reload()
  await expect(editor).toHaveValue(/query Latest/)
  await expect(stats).toBeVisible()

  // An unknown field: the message, and where it is.
  await editor.fill('{\n  allPost {\n    nope\n  }\n}')
  await editor.press('ControlOrMeta+Enter')
  await expect(page.getByText('Line 3, column 5')).toBeVisible()

  // The schema: a type by its name.
  await page.getByRole('button', { name: 'Schema' }).click()
  const schema = page.getByTestId('graphql-schema')
  await schema.getByLabel('Search types and fields').fill('Post_where')
  await expect(schema.getByText('Post_where (input)')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(schema).toBeHidden()
})

test('GraphQL: with the module off in the project there is no GraphQL tab, and a link to a query opens GROQ', async ({ page, api }) => {
  const path = `/v1/projects/${PID}/modules`
  expect((await api.patch(path, { data: { modules: { graphql: false } } })).ok()).toBe(true)
  try {
    await page.goto(studio(`/query?graphql=${encodeURIComponent('{ postCount }')}`))
    await expect(page.getByRole('tab', { name: 'GROQ' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('tab', { name: 'GraphQL' })).toHaveCount(0)
  } finally { await api.patch(path, { data: { modules: { graphql: null } } }) }
})

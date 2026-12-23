// TES-341: the ⌘K command palette. Empty: places, Recent, Create, Actions and Help, never documents or private types.
// Typing searches the server and groups the results; form submissions appear in "Submissions" for people who may read them,
// other private types (the demo handbook) under Documents.
import { test, expect, studio, openDoc, PID } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const PRIVATE_TYPES = /Contact requests|Consultation requests|Metrology orders|Newsletter signups|Job applications|Event registrations|Quote requests/

async function openPalette(page: Page) {
  await page.keyboard.press('ControlOrMeta+K')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await expect(palette).toBeVisible()
  return palette
}

test('⌘K palette: empty state lists places, not documents or private types', async ({ page }) => {
  await page.goto(studio('/dashboard'))
  await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
  const palette = await openPalette(page)
  for (const g of ['Go to', 'Create', 'Actions', 'Settings', 'Help']) await expect(palette.getByRole('group', { name: g, exact: true })).toBeVisible()
  const goTo = palette.getByRole('group', { name: 'Go to', exact: true })
  for (const name of ['Content', 'Media', 'Releases', 'Submissions']) await expect(goTo.getByRole('option', { name: new RegExp(`^${name}\\b`) })).toBeVisible()
  // In the sidebar's order: Dashboard first, then the Content section, then Submissions (2026-11-16).
  const places = await goTo.locator('[cmdk-item]').evaluateAll((els) => els.map((el) => el.getAttribute('data-value')))
  expect(places[0]).toBe('go:dashboard')
  expect(places.indexOf('go:content')).toBeGreaterThan(0)
  expect(places.indexOf('go:content')).toBeLessThan(places.indexOf('go:submissions'))
  await expect(goTo.getByRole('option', { name: /^Server admin\b/ })).toBeVisible() // the demo admin is an instance admin
  await expect(palette.getByRole('group', { name: 'Actions', exact: true }).getByRole('option', { name: /^Invite a member/ })).toBeVisible()
  // No documents of the dataset and no private type anywhere (not in Create, not as a link).
  await expect(palette.locator('[data-palette-row="doc"], [data-palette-row="submission"]')).toHaveCount(0)
  await expect(palette.getByRole('option', { name: PRIVATE_TYPES })).toHaveCount(0)
  await expect(palette.getByRole('option', { name: /Hello world/ })).toHaveCount(0)
  // The dialog fits the screen (near full width on phones), without horizontal scroll.
  const box = (await palette.boundingBox())!
  const vw = page.viewportSize()!.width
  expect(box.width).toBeLessThanOrEqual(vw)
  if (vw >= 1024) expect(box.width).toBeGreaterThanOrEqual(640)
  expect(await palette.locator('[cmdk-list]').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()
})

test('⌘K palette: search finds a document with a highlighted match; Enter opens it; Recent remembers it', async ({ page }) => {
  await page.goto(studio('/dashboard'))
  await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
  const palette = await openPalette(page)
  await palette.getByRole('combobox').fill('Hello world')
  const hit = palette.getByRole('group', { name: 'Documents', exact: true }).getByRole('option', { name: /Hello world/ }).first()
  await expect(hit).toBeVisible()
  await expect(hit.locator('mark').first()).toHaveText(/^hello$/i)
  expect(await palette.locator('[cmdk-list]').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  // The first result is selected; Enter opens it.
  await expect(palette.locator('[cmdk-item][aria-selected="true"]')).toHaveAttribute('data-palette-row', 'doc')
  await hit.click()
  await expect(palette).toBeHidden()
  await expect(page).toHaveURL(/\/hello-world$/)
  await expect(page.locator('#f-title')).toHaveValue('Hello world') // the document's Title (Hello world also has an audio field with its own title)

  // The opened document is in Recent (this browser, this user).
  await openPalette(page)
  await expect(palette.getByRole('group', { name: 'Recent', exact: true }).getByRole('option', { name: /^Hello world/ })).toBeVisible()
  // Pages and settings are searched too; a tool shows its sidebar section, plugin tools included, and a tab of another
  // tool names it (TES-517: AI visibility is a tab of SEO, in Insights).
  await palette.getByRole('combobox').fill('AI visibility')
  await expect(palette.getByRole('group', { name: 'Pages & settings', exact: true }).getByRole('option', { name: /^SEO › AI visibility/ })).toContainText('Insights')
  await palette.getByRole('combobox').fill('tokens')
  await expect(palette.getByRole('group', { name: 'Pages & settings', exact: true }).getByRole('option', { name: /Tokens/ }).first()).toBeVisible()
  await palette.getByRole('combobox').fill('zzqx-nothing-here')
  await expect(palette.getByTestId('palette-empty')).toContainText('No results for “zzqx-nothing-here”')
  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()
})

test('⌘K palette: a form submission appears in "Submissions" for the admin and opens in Submissions', async ({ page }) => {
  await page.goto(studio('/dashboard'))
  await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
  const palette = await openPalette(page)
  await palette.getByRole('combobox').fill('Jana Novak')
  const submissions = palette.getByRole('group', { name: 'Submissions', exact: true })
  const row = submissions.getByRole('option', { name: /Jana Novak/ }).first()
  await expect(row).toBeVisible()
  await expect(row.locator('mark').first()).toHaveText(/^jana$/i)
  await expect(palette.getByRole('group', { name: 'Documents', exact: true })).toHaveCount(0)
  // Keyboard: the submission is the first row; Enter opens it in Submissions.
  await expect(row).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(palette).toBeHidden()
  await expect(page).toHaveURL(/\/production\/submissions\/contact\/[^/]+$/)
})

test('⌘K palette: a page of a private type that is not a form (the demo handbook) is a document, not a Submissions screen row', async ({ page }) => {
  await page.goto(studio('/dashboard'))
  await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
  const palette = await openPalette(page)
  await palette.getByRole('combobox').fill('Voice and tone')
  const hit = palette.getByRole('group', { name: 'Documents', exact: true }).getByRole('option', { name: /Voice and tone/ }).first()
  await expect(hit).toBeVisible()
  await expect(palette.getByRole('group', { name: 'Submissions', exact: true })).toHaveCount(0)
  await hit.click()
  await expect(palette).toBeHidden()
  await expect(page).toHaveURL(/\/production\/content\/handbook\/handbook-voice-and-tone$/)
})

test('⌘K palette: arrow keys move the selection; a tool opens from the keyboard', async ({ page }) => {
  await openDoc(page, 'post', 'hello-world')
  const palette = await openPalette(page)
  await palette.getByRole('combobox').fill('media')
  const pages = palette.getByRole('group', { name: 'Pages & settings', exact: true })
  await expect(pages.getByRole('option', { name: /^Media/ }).first()).toBeVisible()
  const selected = palette.locator('[cmdk-item][aria-selected="true"]')
  await expect(selected).toHaveCount(1)
  // Move to the Media tool with the arrow keys, then open it.
  for (let i = 0; i < 20 && (await selected.getAttribute('data-value')) !== 'go:media'; i++) await page.keyboard.press('ArrowDown')
  await expect(selected).toHaveAttribute('data-value', 'go:media')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/production\/media$/)
})

// TES-491: a manual automation that runs without a document starts from ⌘K, with its inputs.
test('⌘K palette: run a manual automation with its inputs', async ({ page, api }) => {
  const id = `e2e-palette-${Date.now().toString(36)}`
  const title = `Palette run ${id}`
  const res = await api.put(`/v1/projects/${PID}/automations/${id}`, { data: { definition: {
    id, title, trigger: { type: 'manual', on: ['automation'], input: { type: 'object', properties: { note: { type: 'string', title: 'Note' } } } },
    steps: [{ id: 'remember', type: 'set', with: { note: { expr: '$trigger.input.note' } } }],
  } } })
  expect(res.ok(), await res.text()).toBeTruthy()
  expect((await api.patch(`/v1/projects/${PID}/automations/${id}`, { data: { enabled: true } })).ok()).toBeTruthy()
  try {
    await page.goto(studio('/dashboard'))
    await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
    const palette = await openPalette(page)
    await page.keyboard.type(id)
    const option = palette.getByRole('option', { name: new RegExp(`Run “${title}”`) })
    await expect(option).toBeVisible()
    await option.click()
    await expect(palette).toBeHidden()
    const dialog = page.getByTestId('run-automation-dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('Note').fill('from the palette')
    await dialog.getByTestId('start-run').click()
    await expect(dialog.locator('[data-status="succeeded"]').first()).toBeVisible({ timeout: 20_000 })
  } finally {
    await api.delete(`/v1/projects/${PID}/automations/${id}`)
  }
})

test('⌘K palette: a matching action comes before "Ask Assistant", which is offered alone when nothing matches', async ({ page }) => {
  // The assistant can answer (the suite has no model of its own here).
  await page.route(`**/p/${PID}/v1/ai/assistant/status*`, (r) => r.fulfill({ json: { available: true, name: 'Assistant', canPropose: true, canAudit: false, tools: [], limits: { stepsPerTurn: 8, messageChars: 8000, messagesPerMinute: 10 } } }))
  await page.goto(studio('/dashboard'))
  await expect(page.getByRole('heading', { name: 'Demo site', level: 1 })).toBeVisible()
  const palette = await openPalette(page)
  const actions = palette.getByRole('group', { name: 'Actions', exact: true }).getByRole('option')
  await palette.getByRole('combobox').fill('Import documents')
  await expect(actions.last()).toContainText('Ask Assistant: “Import documents”')
  await expect(actions.first()).toContainText(/^Import documents/)
  await palette.getByRole('combobox').fill('why is the zebra late today')
  await expect(actions).toHaveCount(1)
  await expect(actions.first()).toContainText('Ask Assistant:')
})

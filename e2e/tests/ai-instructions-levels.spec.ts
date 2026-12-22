// TES-551 (W-G2): the Studio's instruction screens on the seeded demo, desktop and 375 px (the mobile project).
//  1. Inheritance and lock: a locked and an unlocked server instruction (made over the API) show in the project's
//     Settings › AI › Instructions under "From the server"; the locked one is read-only with no way to replace it, and
//     a new project instruction with its slug is refused by the dry run (ai_instruction_locked, with the hint); the
//     unlocked one is switched off here from its sheet, and its row then says so. Server admin › AI › Instructions and the
//     organization's AI instructions list their own levels.
//  2. The editor: a new project instruction, checked with a dry run before Add; a change saved as version 2; the
//     Versions tab shows the line diff, and restoring version 1 makes version 3 with the old text.
//  3. The effective prompt: the binding policy part names the locked instruction (a link to it), the cached prefix
//     ends with a marker, the switched-off one is listed under "Not in this prompt", and the surface picker switches.
//     The dataset picker switches to staging (its rule shows), and a source there opens its instruction in staging.
//  4. Read-only people (a project editor, an organization developer) open rows as views: no Edit, no Versions.
// Everything a test makes is deleted in a finally block (the server instructions reach every project of the server).
import type { APIRequestContext, Browser, Page } from '@playwright/test'
import { test, expect, uid, studio, PID, seeded } from '../support/fixtures.ts'

const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x.json() }
async function cleanup(api: APIRequestContext, ids: { instance: string[]; project: string[] }) {
  for (const id of ids.project) await api.delete(`/v1/projects/${PID}/ai/instructions/${id}`)
  for (const id of ids.instance) await api.delete(`/v1/instance/ai/instructions/${id}`)
}

test('inheritance and lock: server instructions in the project, a locked one refused, an unlocked one switched off; the effective prompt', async ({ page, api }) => {
  test.setTimeout(120_000)
  const tag = uid()
  const ids = { instance: [] as string[], project: [] as string[] }
  try {
    const locked = await ok(api.post('/v1/instance/ai/instructions', { data: { slug: `policy-${tag}`, title: `Policy ${tag}`, body: 'Never publish personal data.', locked: true } }))
    const loose = await ok(api.post('/v1/instance/ai/instructions', { data: { slug: `tone-${tag}`, title: `Tone ${tag}`, body: 'Keep it calm.' } }))
    ids.instance.push(locked.instruction.id, loose.instruction.id)

    await page.goto(studio('/settings/ai/instructions'))
    const view = page.getByTestId('instructions-view')
    const server = view.locator('[data-testid="instructions-group"][data-group="instance"]')
    const lockedRow = server.locator(`[data-testid="instruction-row"][data-slug="policy-${tag}"]`)
    await expect(lockedRow).toHaveAttribute('data-state', 'locked')
    await noOverflow(page)

    // The locked one: read-only, no Replace here / Switch off here.
    await lockedRow.click()
    const sheet = page.getByTestId('instruction-sheet')
    await expect(sheet.getByTestId('instruction-inherited')).toContainText('Locked by')
    await expect(sheet.getByTestId('instruction-replace-here')).toHaveCount(0)
    await noOverflow(page)
    await sheet.getByTestId('instruction-close').click()

    // A project instruction with the locked slug: the dry run refuses it, Add stays off.
    await view.getByTestId('instructions-new').click()
    await sheet.getByTestId('instruction-title').fill('Our policy')
    await sheet.getByTestId('instruction-advanced-toggle').click()
    await sheet.getByTestId('instruction-slug').fill(`policy-${tag}`)
    await sheet.getByTestId('instruction-body').fill('Anything goes.')
    const effect = sheet.getByTestId('instruction-effect')
    await expect(effect).toHaveAttribute('data-state', 'refused')
    await expect(effect).toHaveAttribute('data-code', 'ai_instruction_locked')
    await expect(effect).toContainText('Pick another slug')
    await expect(sheet.getByTestId('instruction-save')).toBeDisabled()
    // Closing with changes asks first.
    await sheet.getByTestId('instruction-close').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()
    await expect(sheet).toBeHidden()

    // The unlocked one: Switch off here makes an override; its row then says it is switched off.
    await server.locator(`[data-testid="instruction-row"][data-slug="tone-${tag}"]`).click()
    await sheet.getByTestId('instruction-switch-off-here').click()
    await expect(sheet.getByTestId('instruction-replaces')).toContainText(`tone-${tag}`)
    await expect(effect).toHaveAttribute('data-state', 'ok')
    await sheet.getByTestId('instruction-save').click()
    await expect(sheet).toBeHidden()
    await expect(server.locator(`[data-testid="instruction-row"][data-slug="tone-${tag}"]`)).toHaveAttribute('data-state', 'switched_off')
    const list = await ok(api.get(`/v1/projects/${PID}/ai/instructions`))
    const override = list.instructions.find((i: { replaces: string | null }) => i.replaces === `tone-${tag}`)
    expect(override).toMatchObject({ enabled: false, level: 'project' })
    ids.project.push(override.id)

    // The effective prompt: the binding policy names the locked instruction; the switched-off one is left out.
    await view.getByTestId('instructions-preview').click()
    await expect(page).toHaveURL(/\/settings\/ai\/instructions\/prompt/)
    const preview = page.getByTestId('prompt-preview')
    const policy = preview.locator('[data-testid="prompt-segment"][data-id="locked"]')
    await expect(policy).toHaveAttribute('data-cache', 'stable')
    await expect(policy.getByTestId('prompt-source').filter({ hasText: `Policy ${tag}` })).toBeVisible()
    await expect(policy.getByTestId('prompt-part-text')).toContainText('Never publish personal data.')
    await expect(preview.getByTestId('prompt-cache-marker')).toBeVisible()
    await expect(preview.locator(`[data-testid="prompt-left-out-row"][data-slug="tone-${tag}"]`)).toHaveAttribute('data-reason', 'switched_off')
    await noOverflow(page)
    await preview.getByTestId('prompt-surface').click()
    await page.getByRole('option', { name: 'AI actions' }).click()
    await expect(preview).toHaveAttribute('data-surface', 'action')
    await expect(page).toHaveURL(/surface=action/)
    await expect(preview.locator('[data-testid="prompt-segment"][data-id="locked"]')).toBeVisible()
    // A source links to its instruction.
    await preview.locator('[data-testid="prompt-segment"][data-id="locked"]').getByTestId('prompt-source').filter({ hasText: `Policy ${tag}` }).click()
    await expect(page.getByTestId('instruction-sheet')).toContainText(`Policy ${tag}`)
    await page.keyboard.press('Escape')

    // The Dataset picker switches the preview to staging: its own rule shows, and its source opens it in that dataset.
    await page.goto(studio('/settings/ai/instructions/prompt'))
    await preview.getByTestId('prompt-dataset').click()
    await page.getByRole('option', { name: 'staging' }).click()
    await expect(page).toHaveURL(/dataset=staging/)
    const staging = preview.locator('[data-testid="prompt-segment"][data-id="inherited"]').getByTestId('prompt-source').filter({ hasText: 'Staging content' })
    await expect(staging).toBeVisible()
    await staging.click()
    await expect(page).toHaveURL(/settings\/ai\/instructions\?.*dataset=staging/)
    await expect(page.getByTestId('instruction-sheet')).toContainText('Staging content')
    await expect(page.getByTestId('instructions-dataset')).toContainText('staging')
    await page.keyboard.press('Escape')

    // Server admin › AI › Instructions lists the server's own.
    await page.goto('/admin/instance/ai/instructions')
    await expect(page.getByTestId('instructions-view')).toHaveAttribute('data-scope', 'instance')
    await expect(page.locator(`[data-testid="instruction-row"][data-slug="policy-${tag}"]`)).toHaveAttribute('data-state', 'locked')
    await noOverflow(page)
  } finally {
    await cleanup(api, ids)
  }
})

test('the editor: a dry run before Add, version 2, the diff, restore version 1 as version 3', async ({ page, api }) => {
  test.setTimeout(120_000)
  const title = `Headlines ${uid()}`
  const ids = { instance: [] as string[], project: [] as string[] }
  try {
    await page.goto(studio('/settings/ai/instructions'))
    const view = page.getByTestId('instructions-view')
    await view.getByTestId('instructions-new').click()
    const sheet = page.getByTestId('instruction-sheet')
    const effect = sheet.getByTestId('instruction-effect')
    await sheet.getByTestId('instruction-title').fill(title)
    await expect(effect).toHaveAttribute('data-state', 'invalid')
    await sheet.getByTestId('instruction-body').fill('Headlines use sentence case.')
    await expect(sheet.getByTestId('instruction-body-count')).toHaveText('28 / 8,000')
    await expect(effect).toHaveAttribute('data-state', 'ok')
    await expect(effect).toContainText('Ready to save')
    await noOverflow(page)
    await sheet.getByTestId('instruction-save').click()
    await expect(sheet).toBeHidden()
    const row = view.getByTestId('instruction-row').filter({ hasText: title })
    await expect(row).toHaveAttribute('data-state', 'active')
    const created = (await ok(api.get(`/v1/projects/${PID}/ai/instructions?level=project`))).instructions.find((i: { title: string }) => i.title === title)
    ids.project.push(created.id)

    // Version 2.
    await row.click()
    await sheet.getByTestId('instruction-body').fill('Headlines use sentence case.\nAt most 70 characters.')
    await expect(effect).toContainText('as version 2')
    await sheet.getByTestId('instruction-save').click()
    await expect(sheet).toBeHidden()

    // Versions: the diff of v1 → v2, then restore v1.
    await row.click()
    await sheet.getByTestId('instruction-tab-versions').click()
    await expect(sheet.getByTestId('instruction-version')).toHaveCount(2)
    await expect(sheet.getByTestId('instruction-version-detail')).toContainText('v1 → v2')
    await expect(sheet.getByTestId('instruction-version-changes')).toContainText('changed line')
    await expect(sheet.getByTestId('instruction-diff')).toContainText('At most 70 characters.')
    await noOverflow(page)
    await sheet.locator('[data-testid="instruction-version"][data-version="1"]').click()
    await sheet.getByRole('button', { name: 'Restore version 1' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Restore' }).click()
    await expect(sheet.getByTestId('instruction-version')).toHaveCount(3)
    const after = (await ok(api.get(`/v1/projects/${PID}/ai/instructions/${created.id}`))).instruction
    expect(after).toMatchObject({ version: 3, body: 'Headlines use sentence case.' })
  } finally {
    await cleanup(api, ids)
  }
})

test('TES-944: a ready-made instruction, only for some content; Write like a person switched off and on', async ({ page, api }) => {
  test.setTimeout(120_000)
  const title = `Our voice ${uid()}`
  const ids = { instance: [] as string[], project: [] as string[] }
  const builtIn = async () => (await ok(api.get(`/v1/projects/${PID}/ai/instructions`))).builtIn[0]
  try {
    await page.goto(studio('/settings/ai/instructions'))
    const view = page.getByTestId('instructions-view')

    // The gallery fills the editor; the title gives the short name, and the rare options stay folded away.
    await view.getByTestId('instructions-gallery').click()
    const gallery = page.getByTestId('instruction-gallery')
    await expect(gallery.getByTestId('instruction-template')).toHaveCount(8)
    await gallery.getByRole('button', { name: 'Use Tone of voice' }).click()
    await expect(gallery).toBeHidden()
    const sheet = page.getByTestId('instruction-sheet')
    await expect(sheet.getByTestId('instruction-title')).toHaveValue('Tone of voice')
    await expect(sheet.getByTestId('instruction-body')).toHaveValue(/Speak to the reader directly/)
    await expect(sheet.getByTestId('instruction-slug')).toBeHidden()
    await sheet.getByTestId('instruction-title').fill(title)

    // Only for some content: it needs a type or a language.
    await sheet.getByTestId('instruction-activation-auto').click()
    const effect = sheet.getByTestId('instruction-effect')
    await expect(effect).toHaveAttribute('data-state', 'invalid')
    await expect(effect).toContainText('a document type or a language')
    await sheet.getByTestId('instruction-conditions').getByRole('button', { name: /type/i }).first().click()
    await page.getByRole('option', { name: /post/i }).first().click()
    await page.keyboard.press('Escape')
    await expect(effect).toHaveAttribute('data-state', /ok|warning/)
    await sheet.getByTestId('instruction-save').click()
    await expect(sheet).toBeHidden()
    const made = (await ok(api.get(`/v1/projects/${PID}/ai/instructions?level=project`))).instructions.find((i: { title: string }) => i.title === title)
    ids.project.push(made.id)
    expect(made).toMatchObject({ activation: 'auto', enabled: true, appliesTo: { types: ['post'] } })
    const row = view.getByTestId('instruction-row').filter({ hasText: title })
    await expect(row.getByTestId('instruction-summary')).toHaveText('Speak to the reader directly, as one competent person to another.')
    await expect(row.getByTestId('instruction-applies')).toContainText(/post/i)
    // Nothing advanced in use: the section stays closed for it.
    await row.click()
    await expect(sheet.getByTestId('instruction-advanced')).not.toHaveAttribute('data-open', 'true')
    await sheet.getByTestId('instruction-close').click()

    // The built-in instruction: its text, off for the project, on again.
    const card = view.getByTestId('built-in-instruction')
    await expect(card).toHaveAttribute('data-enabled', 'true')
    await card.getByTestId('built-in-read').click()
    await expect(card.getByTestId('built-in-text')).toContainText('Never make up a detail')
    await card.getByTestId('built-in-switch').click()
    await expect(card).toHaveAttribute('data-enabled', 'false')
    await expect(card.getByTestId('built-in-off')).toHaveText('Off here')
    expect(await builtIn()).toMatchObject({ enabled: false, switchSource: 'project' })
    await card.getByTestId('built-in-switch').click()
    await expect(card).toHaveAttribute('data-enabled', 'true')
    expect(await builtIn()).toMatchObject({ enabled: true, stored: null })
  } finally {
    await api.patch(`/v1/projects/${PID}/ai/instructions/built-in`, { data: { 'write-like-a-person': null } })
    await cleanup(api, ids)
  }
})

test('the organization’s AI instructions list its own level', async ({ page }) => {
  await page.goto('/admin/organizations/org_default/settings/ai')
  await expect(page.getByTestId('instructions-view')).toHaveAttribute('data-scope', 'organization')
  await expect(page.getByTestId('instructions-new')).toBeVisible()
  await noOverflow(page)
  // TES-823: tabs like Server admin › AI; Pause all agents sits on Agents, with the templates.
  await page.getByTestId('org-ai-tab-agents').click()
  await expect(page).toHaveURL(/\/settings\/ai\/agents$|\/instance\/organization\/ai\/agents$/)
  await expect(page.getByTestId('org-agents-pause')).toBeVisible()
  await page.getByTestId('org-ai-tab-personas').click()
  await expect(page.getByTestId('personas')).toBeVisible()
  await expect(page.getByTestId('org-agents-pause')).toHaveCount(0)
})

/** A page signed in as one of the demo team (password "demo"). */
async function signedInAs(browser: Browser, email: string, viewport: { width: number; height: number } | null) {
  const context = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, ...(viewport ? { viewport } : {}) })
  expect((await context.request.post('/v1/auth/login', { data: { email, password: 'demo' } })).ok()).toBe(true)
  return { context, page: await context.newPage() }
}

test('read-only people open instructions as views: no Edit and no Versions (a project editor, an organization developer)', async ({ api, browser }) => {
  test.setTimeout(90_000)
  const viewport = test.info().project.use.viewport ?? null
  const tag = uid()
  const org = await ok(api.post('/v1/organizations/org_default/ai/instructions', { data: { slug: `org-${tag}`, title: `Org rule ${tag}`, body: 'Agency rule.' } }))
  try {
    // Mira is an editor of the demo project: the list reads, a row opens read-only, nothing to change.
    const mira = await signedInAs(browser, 'mira@example.com', viewport)
    try {
      await mira.page.goto(studio('/settings/ai/instructions'))
      const view = mira.page.getByTestId('instructions-view')
      await expect(view.getByTestId('instructions-new')).toHaveCount(0)
      await view.locator('[data-testid="instruction-row"][data-slug="brand-voice"]').click()
      const sheet = mira.page.getByTestId('instruction-sheet')
      await expect(sheet.getByTestId('instruction-readonly')).toContainText('Project admins change')
      await expect(sheet.getByTestId('instruction-tab-versions')).toHaveCount(0)
      await expect(sheet.getByTestId('instruction-editor')).toHaveCount(0)
      await noOverflow(mira.page)
    } finally { await mira.context.close() }
    // Sam is a developer of the demo organization: its AI instructions read, read-only.
    const sam = await signedInAs(browser, 'sam@example.com', viewport)
    try {
      await sam.page.goto('/admin/organizations/org_default/settings/ai')
      const view = sam.page.getByTestId('instructions-view')
      await expect(view).toHaveAttribute('data-scope', 'organization')
      await expect(view.getByTestId('instructions-new')).toHaveCount(0)
      await view.locator(`[data-testid="instruction-row"][data-slug="org-${tag}"]`).click()
      const sheet = sam.page.getByTestId('instruction-sheet')
      await expect(sheet.getByTestId('instruction-readonly')).toContainText('administrators change')
      await expect(sheet.getByTestId('instruction-tab-versions')).toHaveCount(0)
      await noOverflow(sam.page)
    } finally { await sam.context.close() }
  } finally {
    await api.delete(`/v1/organizations/org_default/ai/instructions/${org.instruction.id}`)
  }
})

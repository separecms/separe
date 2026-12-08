// 0.54: AI and Forms and submissions are modules. A project of its own (the instance setting is shared by every spec running
// at the same time, so this spec uses the project's off-switch): turning `ai` off hides the ✨ menus (the server's LLM is
// a mock connection for the length of the test, one test at a time: withInstanceLlm) and Settings › AI; turning `forms` off hides Submissions, makes the
// intake answer 404 module_disabled and lists the submissions in Content with a notice; turning them on restores both.
// Server admin › Modules & plugins says what modules are, how they differ from plugins and (in each row's Details) what stays when each is off.
import { test, expect, uid, ASSISTANT_OPEN, seeded, withInstanceLlm, type APIRequestContext } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 1024

async function project(api: APIRequestContext) {
  const created = await api.post('/v1/projects', { data: { name: uid('Modules ') } })
  expect(created.status(), await created.text()).toBe(201)
  const PID = (await created.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${PID}/schema/deploy`, { data: { schema: { types: [
    { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }] },
    { name: 'lead', type: 'document', title: 'Leads', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'email', title: 'Email', validation: { required: true } }] },
  ] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const id = uid('post-')
  const a = await api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'post', title: 'Modules e2e' } }] } })
  expect(a.ok(), await a.text()).toBe(true)
  return { PID, id, cleanup: () => api.delete(`/v1/projects/${PID}?confirm=${PID}`) }
}

const setModules = async (api: APIRequestContext, PID: string, modules: Record<string, boolean>) => {
  const r = await api.patch(`/v1/projects/${PID}/modules`, { data: { modules: modules } })
  expect(r.status(), await r.text()).toBe(200)
}

async function navHas(page: Page, id: string) {
  if (isPhone(page)) {
    await page.getByRole('button', { name: 'Open navigation' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    const n = await dialog.locator(`[data-nav="${id}"]`).count()
    await page.keyboard.press('Escape')
    return n > 0
  }
  await expect(page.getByRole('navigation', { name: 'Project' }).first()).toBeVisible()
  return (await page.getByRole('navigation', { name: 'Project' }).first().locator(`[data-nav="${id}"]`).count()) > 0
}

test('ai off for a project: no ✨ menus and no Settings › AI; on again: they are back', async ({ page, api }) => { await withInstanceLlm(async () => {
  const llm = await (await api.get('/v1/instance/ai')).json()
  test.skip(llm.source === 'stored', 'a saved setting decides')
  const { PID, id, cleanup } = await project(api)
  try {
    // The ✨ menus need a model: a connection that is never called (the test opens no AI action).
    const set = await api.patch('/v1/instance/ai', { data: { providers: [{ id: 'main', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:9/v1' }], models: [{ provider: 'main', model: 'e2e-modules-1' }], secrets: { main: { apiKey: 'sk-e2e-modules-0123456789' } } } })
    expect(set.ok(), await set.text()).toBe(true)
    expect((await api.patch(`/v1/projects/${PID}/ai`, { data: { enabled: true } })).ok()).toBe(true)
    await page.goto(`/admin/p/${PID}/production/content/post/${id}`)
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await expect(page.getByRole('button', { name: 'AI assist for Title' })).toBeVisible()

    await setModules(api, PID, { ai: false })
    await page.reload()
    await expect(page.getByTestId('editor-footer')).toBeVisible()
    await expect(page.getByTestId('field-ai-assist')).toHaveCount(0)
    await expect(page.getByTestId('editor-ai-menu')).toHaveCount(0)
    await expect(page.locator(ASSISTANT_OPEN)).toHaveCount(0)
    await page.goto(`/admin/p/${PID}/production/settings/ai`)
    await expect(page.getByTestId('module-off')).toHaveAttribute('data-module', 'ai')
    await expect(page.getByText('module_disabled')).toHaveCount(0)

    await setModules(api, PID, { ai: true })
    await page.goto(`/admin/p/${PID}/production/content/post/${id}`)
    await expect(page.getByRole('button', { name: 'AI assist for Title' })).toBeVisible()
  } finally {
    await cleanup()
    if ((await (await api.get('/v1/instance/ai')).json()).source === 'stored') await api.delete('/v1/instance/ai')
  }
}) })

test('forms off for a project: no Submissions screen, intake 404, submissions readable in Content; on again: Submissions and intake are back', async ({ page, api, playwright }) => {
  const { PID, cleanup } = await project(api)
  const anon = await playwright.request.newContext()
  const intake = (email: string) => anon.post(`${seeded.url}/p/${PID}/v1/forms/production/lead`, { data: { email } })
  try {
    const first = await intake('first@example.com')
    expect(first.status(), await first.text()).toBe(201)
    const leadId = (await first.json()).id as string
    await page.goto(`/admin/p/${PID}/production/content`)
    expect(await navHas(page, 'submissions')).toBe(true)

    await setModules(api, PID, { forms: false })
    const off = await intake('second@example.com')
    expect(off.status()).toBe(404)
    expect((await off.json()).error.code).toBe('module_disabled')
    await page.reload()
    expect(await navHas(page, 'submissions')).toBe(false)
    await page.goto(`/admin/p/${PID}/production/submissions`)
    await expect(page.getByTestId('module-off')).toHaveAttribute('data-module', 'forms')
    await expect(page.getByText('module_disabled')).toHaveCount(0)
    // The submission stays readable in Content, with a notice instead of the Submissions screen's status bar.
    await page.goto(`/admin/p/${PID}/production/content/lead/${leadId}`)
    await expect(page.getByTestId('forms-module-off')).toBeVisible()
    await expect(page.getByTestId('forms-module-off')).toContainText('Forms and submissions is off')
    // The schema keeps the form type and says what the switch means.
    await page.goto(`/admin/p/${PID}/production/schema/lead`)
    await expect(page.getByTestId('forms-module-off')).toBeVisible()

    await setModules(api, PID, { forms: true })
    expect((await intake('third@example.com')).status()).toBe(201)
    await page.goto(`/admin/p/${PID}/production/content`)
    expect(await navHas(page, 'submissions')).toBe(true)
    await page.goto(`/admin/p/${PID}/production/submissions/lead`)
    await expect(page.getByTestId('module-off')).toHaveCount(0)
  } finally { await anon.dispose(); await cleanup() }
})

test('Server admin › Modules & plugins: modules are core, plugins are extensions; each module says what stays when it is off', async ({ page, api }) => {
  const view = await (await api.get('/v1/instance/modules')).json()
  await page.goto('/admin/instance/modules')
  await expect(page.getByRole('heading', { name: 'Modules & plugins', level: 1 })).toBeVisible()
  await expect(page.getByText('Plugins are extensions with their own versions and settings')).toBeVisible()
  const list = page.getByTestId('modules-list')
  for (const name of ['ai', 'forms']) {
    const row = list.locator(`[data-module="${name}"]`)
    await expect(row).toContainText('On by default')
    // modules-ui: one line in the row; Details holds the full text and what stays when it is off.
    await row.getByTestId('row-details-toggle').click()
    await expect(row.getByTestId('module-when-off')).toContainText('When off')
  }
  await expect(list.locator('[data-module]')).toHaveCount(view.modules.filter((m: { manage?: unknown }) => !m.manage).length)
  await expect(list.getByTestId('row-summary')).toHaveCount(view.modules.filter((m: { manage?: unknown }) => !m.manage).length)
  // modules-ui: the plugins are the page's other tab.
  await page.getByRole('tab', { name: /^Plugins/ }).click()
  await expect(page.getByTestId('plugins-list').locator('[data-plugin="seo"]')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
})

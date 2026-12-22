// TES-864: Organization settings › AI › Connections. An administrator adds a provider (a tiny OpenAI-compatible mock in
// the test process): a wrong key fails and saves nothing, the right one answers. The project shows whose connection it
// uses and its admin chooses another, without ever seeing the key; members see no Connections tab; removing it falls back.
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { request, type APIRequestContext, type Browser } from '@playwright/test'
import { test, expect, seeded, uid } from '../support/fixtures.ts'

const PASSWORD = 'org-ai-e2e-password-1', KEY = 'sk-e2e-org-key-0123456789'
let mock: Server
let base = ''
test.beforeAll(async () => {
  mock = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (req.headers.authorization !== `Bearer ${KEY}`) { res.statusCode = 401; res.end('{"error":{"message":"Incorrect API key"}}'); return }
      res.end(JSON.stringify({ model: 'org-model-1', choices: [{ message: { content: '{"answer":"Hello from org-model-1"}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 3 } }))
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`
})
test.afterAll(() => new Promise<void>((r) => mock.close(() => r())))

async function person(api: APIRequestContext, name: string) {
  const email = `${uid('orgai-')}@example.com`
  expect((await api.post('/v1/instance/users', { data: { email, name, password: PASSWORD } })).status()).toBe(201)
  return email
}
async function signedIn(browser: Browser, email: string) {
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 800 } })
  expect((await ctx.request.post('/v1/auth/login', { data: { email, password: PASSWORD } })).ok()).toBe(true)
  return ctx.newPage()
}

test('an administrator connects a provider; the project uses it, and its admin chooses', async ({ browser, api }, info) => {
  test.skip(info.project.name !== 'desktop', 'the Studio is desktop first')
  test.setTimeout(120_000)
  const boss = await person(api, 'AI Boss'), editor = await person(api, 'Project Admin')
  const org = await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name: uid('AI Org '), slug: uid('orgai-'), administratorEmail: boss } })
  expect(org.status(), await org.text()).toBe(201)
  const oid = (await org.json()).organization.id as string
  const login = await request.newContext({ baseURL: seeded.url })
  const csrf = (await (await login.post('/v1/auth/login', { data: { email: boss, password: PASSWORD } })).json()).csrfToken as string
  const made = await login.post(`/v1/organizations/${oid}/projects`, { data: { name: 'Shop' }, headers: { 'x-csrf-token': csrf } })
  expect(made.status(), await made.text()).toBe(201)
  const shop = (await made.json()).project.id as string
  await login.dispose()
  const member = await api.post(`/v1/projects/${shop}/members`, { data: { email: editor, role: 'admin', currentPassword: seeded.admin!.password } })
  expect(member.ok(), await member.text()).toBe(true)

  // The administrator adds the connection: a wrong key is refused and nothing is saved.
  const page = await signedIn(browser, boss)
  await page.goto(`/admin/organizations/${oid}/settings/ai`)
  await page.getByTestId('org-ai-tab-connections').click()
  await expect(page).toHaveURL(/\/settings\/ai\/connections$/)
  await expect(page.getByTestId('instance-ai-empty')).toContainText('No connection yet')
  const row = page.getByTestId('org-ai-project').filter({ hasText: 'Shop' })
  await expect(row).toHaveAttribute('data-source', 'instance')
  await page.getByTestId('instance-ai-start-openai-compatible').click()
  const card = page.getByTestId('instance-ai-provider-card').first()
  await card.getByTestId('instance-ai-base-url').fill(base)
  await card.locator('input[data-secret="custom.apiKey"]').fill('sk-wrong-0123456789')
  await page.getByTestId('instance-ai-model').first().fill('org-model-1')
  await page.getByTestId('instance-ai-save').click()
  await expect(page.getByTestId('instance-ai-form')).toContainText(/key/i)
  await expect(row).toHaveAttribute('data-source', 'instance')
  await card.locator('input[data-secret="custom.apiKey"]').fill(KEY)
  await page.getByTestId('instance-ai-save').click()
  await expect(page.getByText('AI settings saved')).toBeVisible()
  await expect(page.getByTestId('instance-ai-status')).toContainText('org-model-1')
  await expect(row).toHaveAttribute('data-source', 'organization')

  // The project admin sees whose connection it is, not the key or the address, and chooses the server's.
  const other = await signedIn(browser, editor)
  const seen: string[] = []
  other.on('response', (r) => { if (/\/v1\/projects\/[^/]+\/ai$/.test(new URL(r.url()).pathname)) void r.text().then((t) => seen.push(t)).catch(() => {}) })
  await other.goto(`/admin/p/${shop}/production/settings/ai`)
  const now = other.getByTestId('ai-connection-now')
  await expect(now).toHaveAttribute('data-source', 'organization')
  await expect(now).toContainText('org-model-1')
  await expect(other.getByTestId('ai-budget-organization')).toBeVisible()
  await other.getByTestId('ai-connection-instance').click()
  await other.getByTestId('ai-save').click()
  await expect(now).toHaveAttribute('data-source', 'instance')
  await expect(other.getByTestId('ai-connection-instance')).toBeChecked()
  await other.getByTestId('ai-connection-auto').click()
  await other.getByTestId('ai-save').click()
  await expect(now).toHaveAttribute('data-source', 'organization')
  expect(seen.length).toBeGreaterThan(0)
  for (const t of seen) { expect(t).not.toContain(KEY); expect(t).not.toContain(base) }
  // The project admin is no administrator of the organization: no Connections there.
  await other.goto(`/admin/organizations/${oid}/settings/ai/connections`)
  await expect(other.getByTestId('org-ai-tab-instructions')).toBeVisible()
  await expect(other.getByTestId('org-ai-tab-connections')).toHaveCount(0)

  // Removing the connection: the project is back on the server's.
  await page.getByTestId('instance-ai-reset').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByTestId('instance-ai-empty')).toBeVisible()
  await expect(row).toHaveAttribute('data-source', 'instance')
  await page.context().close(); await other.context().close()
})

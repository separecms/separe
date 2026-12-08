// 0.22 (TES-333): Organization settings › Email. Each test builds its own organization (unique name) with a project, so
// the demo project and the other specs keep the server transport. A tiny SMTP server in the test worker stands in for
// the agency's mail server (the seeded server sets SEPARE_ALLOW_PRIVATE_NETWORK=1, so 127.0.0.1 is allowed there; the
// SSRF refusal itself is covered by test/email-organization.test.ts). Desktop and 375 px.
// SEPARE_E2E_SHOTS=<dir> saves a screenshot of the page per viewport.
import { createServer, type Server, type Socket, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { request, type APIRequestContext, type Page } from '@playwright/test'
import { test, expect, uid, seeded } from '../support/fixtures.ts'

const PASSWORD = 'org-email-e2e-password-1'
const smtp = { user: 'agency', pass: 'agency-smtp-pass-1', messages: [] as { to: string[] }[] }
let server: Server
let port = 0

test.beforeAll(async () => {
  server = createServer((sock: Socket) => {
    let buf = '', data = false, to: string[] = []
    const send = (s: string) => sock.write(s + '\r\n')
    send('220 agency.test ESMTP')
    sock.on('data', (chunk) => {
      buf += chunk.toString('latin1')
      let i: number
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2)
        if (data) { if (line === '.') { data = false; smtp.messages.push({ to }); send('250 queued') } continue }
        const verb = line.split(' ')[0].toUpperCase()
        if (verb === 'EHLO') sock.write('250-agency.test\r\n250 AUTH PLAIN LOGIN\r\n')
        else if (verb === 'AUTH') {
          const [, u, p] = Buffer.from(line.split(' ')[2] ?? '', 'base64').toString().split('\0')
          send(u === smtp.user && p === smtp.pass ? '235 ok' : '535 5.7.8 Username and Password not accepted')
        } else if (verb === 'MAIL') { to = []; send('250 ok') }
        else if (verb === 'RCPT') { to.push(/<(.*)>/.exec(line)![1]); send('250 ok') }
        else if (verb === 'DATA') { data = true; send('354 go') }
        else if (verb === 'QUIT') { send('221 bye'); sock.end() }
        else send('502 unknown')
      }
    })
    sock.on('error', () => {})
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  port = (server.address() as AddressInfo).port
})
test.afterAll(() => { server?.close() })

async function ok<T = unknown>(res: Awaited<ReturnType<APIRequestContext['post']>>, status = 0): Promise<T> {
  if (status) expect(res.status(), await res.text()).toBe(status)
  else expect(res.ok(), await res.text()).toBe(true)
  return (res.status() === 204 ? null : await res.json()) as T
}

/** An organization with an administrator ("owner") and two projects created by them. */
async function newOrg(api: APIRequestContext) {
  const name = uid('Agency ')
  const email = `${uid('org-mail-')}@example.com`
  await ok(await api.post('/v1/instance/users', { data: { email, name: 'Agency Owner', password: PASSWORD } }), 201)
  const org = await ok<{ organization: { id: string } }>(await api.post('/v1/organizations', { data: { currentPassword: seeded.admin!.password, name, administratorEmail: email } }), 201)
  const ctx = await request.newContext({ baseURL: seeded.url })
  const csrf = (await ok<{ csrfToken: string }>(await ctx.post('/v1/auth/login', { data: { email, password: PASSWORD } }))).csrfToken
  const projects: { id: string; name: string }[] = []
  for (const n of ['site', 'shop']) projects.push((await ok<{ project: { id: string; name: string } }>(await ctx.post(`/v1/organizations/${org.organization.id}/projects`, { data: { name: `${name} ${n}` }, headers: { 'x-csrf-token': csrf } }), 201)).project)
  // The shop keeps its own transport (the dev inbox).
  await ok(await ctx.patch(`/v1/projects/${projects[1].id}/email`, { data: { provider: 'capture' }, headers: { 'x-csrf-token': csrf } }))
  await ctx.dispose()
  return { id: org.organization.id, name, projects }
}

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
}
async function shot(page: Page, name: string) {
  const dir = process.env.SEPARE_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `${name}-${test.info().project.name}.png`), fullPage: true })
}

test('Organization › Email: inherit by default with a test email, an own transport, Check connection, projects that use it', async ({ page, api }) => {
  const org = await newOrg(api)
  const [site, shop] = org.projects
  await page.goto(`/admin/organizations/${org.id}/settings/email`)
  await expect(page.getByRole('heading', { name: 'Email', exact: true })).toBeVisible()
  await expect(page.getByTestId('org-email-effective')).toContainText('Server default')
  await expect(page.getByTestId('org-email-invitations')).toContainText('server transport')
  await expect(page.locator(`[data-project="${site.id}"]`)).toHaveAttribute('data-uses', 'server')
  await expect(page.locator(`[data-project="${shop.id}"]`)).toHaveAttribute('data-uses', 'project')
  // Without a transport of its own there is no empty form: the card says the server's is used and offers to set one up.
  await expect(page.getByTestId('org-email-own-offer')).toContainText('the server\'s transport is used')
  await expect(page.getByTestId('org-email-kind')).toHaveCount(0)
  // The inherited transport can be tested from here: nothing is saved.
  await page.getByTestId('org-email-send-test').click()
  await expect(page.locator('[data-testid="org-email-result"][data-result="test"]')).toBeVisible()
  await expect(page.getByTestId('org-email-verify')).toHaveCount(0)
  expect((await (await api.get(`/v1/organizations/${org.id}/email`)).json()).source).toBe('none')
  await noHorizontalScroll(page)
  await shot(page, 'org-email-empty')
  await page.getByTestId('org-email-own-start').click()
  await expect(page.getByTestId('org-email-kind')).toContainText('SMTP')
  await page.getByTestId('org-email-own-cancel').click()
  await expect(page.getByTestId('org-email-kind')).toHaveCount(0)
  await page.getByTestId('org-email-own-start').click()

  await page.getByTestId('org-email-from-name').fill('Agency Web')
  await page.getByTestId('org-email-from-address').fill('web@agency.example.com')
  await page.getByTestId('org-smtp-host').fill('127.0.0.1')
  await page.getByTestId('org-smtp-port').fill(String(port))
  await page.getByTestId('org-smtp-security').click()
  await page.getByRole('option', { name: 'None', exact: true }).click()
  await page.getByTestId('org-smtp-username').fill(smtp.user)
  await page.locator('[data-secret="smtp.password"]').fill(smtp.pass)

  // Save checks the connection first; the tests of the saved transport are in the Transport card.
  await page.getByTestId('org-email-save').click()
  await expect(page.locator('[data-testid="org-email-result"][data-result="saved"]')).toContainText('Saved')
  await page.getByTestId('org-email-verify').click()
  const verified = page.locator('[data-testid="org-email-result"][data-result="verify"]')
  await expect(verified).toContainText('The connection works')
  await expect(verified).toContainText('Nothing was sent')
  // TES-692: the steps: a relay on 127.0.0.1 without encryption (skipped), the login accepted.
  await expect(verified.locator('[data-step="connect"][data-status="ok"]')).toContainText('127.0.0.1')
  await expect(verified.locator('[data-step="auth"][data-status="ok"]')).toContainText('Logged in')

  const before = smtp.messages.length
  await page.getByTestId('org-email-test-to').fill('qa@agency.example.com')
  await page.getByTestId('org-email-send-test').click()
  await expect(page.locator('[data-testid="org-email-result"][data-result="test"]')).toContainText('The test email went out')
  expect(smtp.messages.length).toBe(before + 1)
  expect(smtp.messages.at(-1)!.to).toEqual(['qa@agency.example.com'])
  await expect(page.getByTestId('org-email-effective')).toHaveText(`Organization: ${org.name} (SMTP 127.0.0.1)`)
  await expect(page.getByTestId('org-email-invitations')).toContainText('sent through this transport')
  await expect(page.locator(`[data-project="${site.id}"]`)).toHaveAttribute('data-uses', 'organization')
  await expect(page.locator(`[data-project="${shop.id}"]`)).toHaveAttribute('data-uses', 'project')
  const saved = await (await api.get(`/v1/organizations/${org.id}/email`)).json()
  expect(saved.secrets['smtp.password'].set).toBe(true)
  expect(JSON.stringify(saved)).not.toContain(smtp.pass)
  await expect(page.locator('[data-secret="smtp.password"]')).toHaveAttribute('placeholder', /^Saved/)
  await noHorizontalScroll(page)
  await shot(page, 'org-email-saved')

  // The project on Inherit names what it inherits.
  await page.goto(`/admin/p/${site.id}/production/settings/email`)
  await expect(page.getByTestId('email-provider')).toContainText('Inherit')
  await expect(page.getByTestId('email-inherits')).toHaveText(`Organization: ${org.name} (SMTP 127.0.0.1)`)
  await noHorizontalScroll(page)
  await shot(page, 'project-email-inherit')

  // Remove: back to the server transport.
  await page.goto(`/admin/organizations/${org.id}/settings/email`)
  await page.getByTestId('org-email-reset').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByTestId('org-email-effective')).toContainText('Server default')
  await expect(page.locator(`[data-project="${site.id}"]`)).toHaveAttribute('data-uses', 'server')
})

test('Organization › Email: a refused SMTP host shows the error and the hint', async ({ page, api }) => {
  const org = await newOrg(api)
  await page.route(`**/v1/organizations/${org.id}/email`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    await route.fulfill({ status: 422, json: { error: { code: 'email_host_blocked', message: 'The SMTP host 10.0.0.5 is a private or loopback address', details: { field: 'smtp.host' },
      hint: 'Organization transports send through public mail servers (like project transports). Self-hosted setups can allow private addresses with SEPARE_ALLOW_PRIVATE_NETWORK=1' } } })
  })
  await page.goto(`/admin/organizations/${org.id}/settings/email`)
  await page.getByTestId('org-email-own-start').click()
  await page.getByTestId('org-email-from-address').fill('web@agency.example.com')
  await page.getByTestId('org-smtp-host').fill('10.0.0.5')
  await page.getByTestId('org-email-save').click()
  const result = page.locator('[data-testid="org-email-result"][data-result="error"]')
  await expect(result).toContainText('private or loopback address')
  await expect(result).toContainText('SEPARE_ALLOW_PRIVATE_NETWORK')
  await expect(result).toContainText('email_host_blocked')
  await noHorizontalScroll(page)
  await shot(page, 'org-email-blocked')
})

// TES-530 (0.77): the organization's own mail in a log under the transport settings, each email on its page.
test('Organization › Email: the log lists the organization\'s invitations and opens one on its page', async ({ page, api }) => {
  const org = await newOrg(api)
  const invitee = `${uid('org-log-')}@example.com`
  await ok(await api.post(`/v1/organizations/${org.id}/members`, { data: { currentPassword: seeded.admin!.password, email: invitee, role: 'member' } }))
  await page.goto(`/admin/organizations/${org.id}/settings/email`)
  const log = page.getByTestId('org-email-log')
  await expect(log).toBeVisible()
  const row = page.getByTestId('org-email-list').locator('a', { hasText: invitee })
  await expect(row).toBeVisible()
  await expect(row).toContainText('Invitation')
  await noHorizontalScroll(page)
  await shot(page, 'org-email-log')
  await row.click()
  await expect(page).toHaveURL(new RegExp(`/admin/organizations/${org.id}/settings/email/eml_`))
  await expect(page.locator('[data-testid="email-message"][data-state="ready"]')).toContainText(invitee)
  await noHorizontalScroll(page)
  await shot(page, 'org-email-message')
  await page.getByTestId('email-back').click()
  await expect(page.getByTestId('org-email-log')).toBeVisible()
  const listed = await (await api.get(`/v1/organizations/${org.id}/email/messages`)).json()
  expect(listed.messages.some((m: { to: string[] }) => m.to.includes(invitee))).toBe(true)
  expect(listed.messages.every((m: { projectId: string | null }) => m.projectId === null)).toBe(true)
})

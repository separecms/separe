// WS-N: Settings › Email (0.17; was the Operate → Email tool) on the seeded demo (switched to the dev inbox, since the e2e server uses the log transport):
// send a test email from the settings, find it in the log, open it (HTML preview, transcript), suppressions (the email
// module), the settings without the module, 375 px. 2026-11-16: an email opens on its own page
// (…/email/log/<message-id>, not a sheet; TES-517: the log and the suppressions are Insights › Email log, Settings ›
// Email is delivery only): reload, the back link keeps the filters, an unknown id says not found. TES-692: the
// Transport card (the transport in use, Send test email, Check connection for an own transport) and the steps of a check.
import { test, expect, studio, uid, PID } from '../support/fixtures.ts'

// The e2e server stores the log transport in Server admin › Email (scripts/serve-seeded.ts): switch the project to the dev inbox.
const devInbox = async (api: import('@playwright/test').APIRequestContext) => {
  const r = await api.patch(`/v1/projects/${PID}/email`, { data: { provider: 'capture' } })
  expect(r.ok(), await r.text()).toBe(true)
}

test('email: test email lands in the dev inbox and opens with preview and transcript', async ({ page, api }) => {
  await devInbox(api)
  const to = `${uid('qa-')}@example.com`
  await page.goto(studio('/settings/email'))
  await expect(page.getByRole('heading', { name: 'Email', exact: true })).toBeVisible()
  await expect(page.getByTestId('email-status')).toContainText('Dev inbox')
  // TES-692: the test email is in the Transport card and goes through the saved transport.
  await page.getByTestId('project-email-test-to').fill(to)
  await page.getByTestId('project-email-send-test').click()
  const sent = page.locator('[data-testid="project-email-result"][data-result="test"]')
  await expect(sent).toContainText('The test email is in the dev inbox')
  await expect(sent.getByTestId('project-email-transcript')).toContainText('capture: stored in the dev inbox')

  await page.getByTestId('email-open-log').click()
  await expect(page).toHaveURL(/\/production\/email$/)
  await expect(page.getByRole('heading', { name: 'Email log', exact: true })).toBeVisible()
  const row = page.getByTestId('email-list').getByRole('link', { name: new RegExp(to.replace(/[.]/g, '\\.')) })
  await expect(row).toBeVisible()

  // Filters: the test email is under source "Test".
  await page.getByTestId('add-filter').click() // TES-779: Filter › Source › Test
  await page.getByRole('option', { name: /^Source/ }).click()
  await page.getByRole('option', { name: /^Test/ }).click()
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(/source=test/)
  await expect(row).toBeVisible()
  // TES-799: Template (the message's tag, with its count) and, for admins, Recipient (a part of an address).
  await page.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Template/ }).click()
  await page.getByRole('option', { name: /^test/ }).click()
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(/template=test/)
  await expect(row).toBeVisible()
  await page.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Recipient/ }).click()
  await page.getByPlaceholder('Search or type a value').fill(to.split('@')[0])
  await page.getByRole('option', { name: /^Add/ }).click()
  await expect(page).toHaveURL(new RegExp(`to=${to.split('@')[0]}`))
  await expect(page.getByTestId('email-list').locator('tr[data-email]')).toHaveCount(1)
  await page.getByTestId('filter-chip-to').getByRole('button', { name: /^Remove filter/ }).click()
  await page.getByTestId('filter-chip-template').getByRole('button', { name: /^Remove filter/ }).click()
  await expect(page).not.toHaveURL(/template=|to=/)

  // The email's own page: headers, delivery, the HTML preview in a sandboxed iframe, plain text and the transcript.
  // TES-517 (B14): the log is the shared log list (a table); the row carries the id, and its footer says how long the log is kept.
  const id = await page.getByTestId('email-list').locator('tr[data-email]').filter({ hasText: to }).first().getAttribute('data-email')
  await expect(page.getByTestId('email-list').getByTestId('log-retention')).toContainText(/Kept for \d+ days/)
  await row.click()
  await expect(page).toHaveURL(new RegExp(`/production/email/log/${id}\\?source=test$`))
  const email = page.getByTestId('email-message')
  await expect(email).toHaveAttribute('data-state', 'ready')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(email.getByRole('heading', { level: 1 })).toContainText('Test email from')
  await expect(email.getByTestId('email-headers')).toContainText(to)
  await expect(email.getByTestId('email-timeline-entry').first()).toContainText('Logged')
  await expect(email.getByTestId('email-timeline')).toContainText('Kept in the dev inbox')
  await expect(email.getByTestId('email-preview')).toHaveAttribute('sandbox', '')
  await email.getByRole('tab', { name: 'Plain text' }).click()
  await expect(email.getByTestId('email-text')).toContainText('email settings work')
  await email.getByRole('tab', { name: 'Transcript' }).click()
  await expect(email.getByTestId('email-transcript')).toContainText('capture')
  await expect(email.getByTestId('email-resend')).toBeVisible()
  // Reload keeps the page; the back link returns to the filtered log.
  await page.reload()
  await expect(email).toHaveAttribute('data-id', id!)
  await email.getByTestId('email-back').click()
  await expect(page).toHaveURL(/\/production\/email\?source=test$/)
  await expect(row).toBeVisible()
  // An unknown id.
  await page.goto(studio('/email/log/eml_no_such_email'))
  await expect(page.getByTestId('email-message')).toHaveAttribute('data-state', 'not-found')
  await page.getByRole('link', { name: 'Back to Email log' }).click()
  await expect(page).toHaveURL(/\/production\/email$/)
  // The log links to the delivery settings: their one home is Settings › Email (TES-823).
  await page.getByTestId('email-open-settings').click()
  await expect(page).toHaveURL(/\/settings\/email$/)
  await expect(page.getByTestId('email-settings')).toBeVisible()
})

test('email: suppressions can be added, searched and removed (also with "%" in the address)', async ({ page, api }) => {
  const addr = `${uid('blocked-')}%41@example.com`
  await page.goto(studio('/email'))
  await page.getByTestId('email-tab-suppressions').click()
  await expect(page).toHaveURL(/\/email\/suppressions$/)
  await page.getByLabel('Email address').fill(addr)
  await page.getByRole('button', { name: 'Suppress' }).click()
  await expect(page.getByText(`${addr} is suppressed`)).toBeVisible()
  const list = page.getByTestId('email-suppressions')
  await page.getByTestId('email-suppressions-search').fill(addr.slice(0, 14))
  await expect(list.getByText(addr, { exact: true })).toBeVisible()
  await page.getByTestId('email-suppressions-search').fill('no-such-address-here')
  await expect(list.getByText('No address matches')).toBeVisible()
  await page.getByTestId('email-suppressions-search').fill('')
  await page.getByRole('button', { name: `Remove ${addr}` }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByText(`${addr} removed`)).toBeVisible()
  await expect(list.getByText(addr, { exact: true })).toHaveCount(0)
})

test('email: every project has suppressions, delivery events, the domain check and the API providers (no module)', async ({ page, api }) => {
  const pid = (await (await api.post('/v1/projects', { data: { name: uid('Mail ') } })).json()).project.id
  await page.goto(`/admin/p/${pid}/production/email`)
  await expect(page.getByTestId('email-tab-suppressions')).toBeVisible()
  await page.goto(`/admin/p/${pid}/production/settings/email`)
  await expect(page.locator('#email-domain')).toBeVisible()
  // TES-962: delivery events are the project's own provider's; a project that inherits has none to set up.
  await expect(page.locator('#email-events')).toHaveCount(0)
  await page.getByTestId('email-provider').click()
  await expect(page.getByRole('option', { name: 'SMTP' })).toBeVisible()
  await page.getByRole('option', { name: 'Resend' }).click()
  await expect(page.locator('#email-events')).toBeVisible()
})

test('TES-962: the sandbox, debug mode, the hourly limit and the DKIM selector are under Advanced; a banner says the sandbox is on', async ({ page, api }) => {
  const pid = (await (await api.post('/v1/projects', { data: { name: uid('Mail ') } })).json()).project.id
  await page.goto(`/admin/p/${pid}/production/settings/email`)
  const advanced = page.getByTestId('email-advanced')
  await expect(advanced).toBeVisible()
  await expect(page.getByTestId('email-sandbox-switch')).toBeHidden() // nothing set: folded
  await expect(page.getByTestId('email-sandbox-banner')).toHaveCount(0)
  await advanced.getByRole('button', { name: /^Advanced/ }).click()
  await expect(advanced.getByLabel('Debug mode')).toBeVisible()
  await expect(advanced.getByLabel('DKIM selector')).toBeVisible()
  await advanced.getByTestId('email-sandbox-switch').click()
  await advanced.getByPlaceholder('qa@example.com').fill('qa@example.com')
  await advanced.getByLabel('At most per hour').fill('50')
  // Saving sends what changed, and nothing else.
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith(`/v1/projects/${pid}/email`))
  await page.getByTestId('email-save').click()
  expect((await sent).postDataJSON()).toEqual({ sandbox: { enabled: true, to: ['qa@example.com'] }, rateLimitPerHour: 50 })
  await expect(page.getByTestId('email-sandbox-banner')).toContainText('qa@example.com')
  // A value in force is never hidden: Advanced starts open.
  await page.reload()
  await expect(page.getByTestId('email-sandbox-switch')).toBeChecked()
  await expect(advanced.getByLabel('At most per hour')).toHaveValue('50')
})

test('TES-959: emails take the name and logo from the Brand; a value stored in an earlier version is a row with Remove', async ({ page, api }) => {
  const pid = (await (await api.post('/v1/projects', { data: { name: uid('Mail ') } })).json()).project.id
  await page.goto(`/admin/p/${pid}/production/settings/email`)
  const look = page.locator('#email-branding')
  await expect(look.getByRole('link', { name: 'Settings › General' })).toHaveAttribute('href', new RegExp(`/p/${pid}/production/settings/general$`))
  await expect(look.getByRole('button', { name: /^Remove/ })).toHaveCount(0)
  // The API refuses new ones, so the stored logo address is put into the answer.
  await page.route(`**/v1/projects/${pid}/email`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const response = await route.fetch(), json = await response.json()
    json.settings.branding.logoUrl = 'https://cdn.example.com/logo.png'
    await route.fulfill({ response, json })
  })
  await page.reload()
  await expect(page.getByTestId('email-stored-logoUrl')).toContainText('https://cdn.example.com/logo.png')
  await page.getByRole('button', { name: 'Remove the logo address of emails' }).click()
  await expect(page.getByTestId('email-stored-logoUrl')).toHaveCount(0)
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith(`/v1/projects/${pid}/email`))
  await page.getByTestId('email-save').click()
  expect((await sent).postDataJSON().branding).toMatchObject({ name: null, logoUrl: null })
  await expect(page.getByText('Email settings saved')).toBeVisible()
})

test('email: fits a 375 px screen', async ({ page, api }) => {
  await devInbox(api)
  await api.post(`/v1/projects/${PID}/email/test`, { data: { to: 'narrow@example.com' } })
  await page.setViewportSize({ width: 375, height: 812 })
  for (const tab of ['/email', '/email/suppressions', '/settings/email']) {
    await page.goto(studio(tab))
    await expect(page.getByRole('heading', { name: tab === '/settings/email' ? 'Email' : 'Email log', exact: true })).toBeVisible()
    await expect(page.locator('[data-slot=skeleton]')).toHaveCount(0)
    const overflow = await page.evaluate(() => {
      const main = document.querySelector('[data-testid="email-page"]') as HTMLElement
      return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, main.scrollWidth - main.clientWidth)
    })
    expect(overflow, `horizontal overflow on ${tab}`).toBeLessThanOrEqual(1)
  }
  // The email's page at phone width.
  await page.goto(studio('/email'))
  await page.getByTestId('email-list').locator('tr[data-email] a').first().click() // a row, not the Data retention link under the list
  const email = page.getByTestId('email-message')
  await expect(email).toHaveAttribute('data-state', 'ready')
  const pageOverflow = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="email-message"]') as HTMLElement
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, el.scrollWidth - el.clientWidth)
  })
  expect(pageOverflow).toBeLessThanOrEqual(1)
})

test('TES-692: the Transport card checks the own transport and shows its steps; a failed check saves nothing and shows where it stopped', async ({ page, api }) => {
  await devInbox(api)
  await page.goto(studio('/settings/email'))
  const card = page.locator('#email-transport')
  await expect(card).toContainText('The project sends through its own provider.') // TES-823: said once, in the description
  await card.getByTestId('project-email-verify').click()
  const checked = page.locator('[data-testid="project-email-result"][data-result="verify"]')
  await expect(checked).toContainText('The connection works')
  await expect(checked).toContainText('Nothing was sent')
  await expect(checked.locator('[data-step="local"][data-status="ok"]')).toBeVisible()

  // A change to the transport is checked on save; the server's refusal (intercepted) shows the steps, nothing is saved.
  await page.route(`**/v1/projects/${PID}/email`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    expect(route.request().postDataJSON().verify).toBe(true)
    await route.fulfill({ status: 422, json: { error: { code: 'email_transport_invalid', message: 'The SMTP server refused the login: 535 5.7.8 Username and Password not accepted',
      hint: 'Check the username and password. Gmail and Google Workspace need an app password', details: { kind: 'smtp', stage: 'auth', cause: 'auth_failed', response: '535 5.7.8 Username and Password not accepted', transcript: ['connect smtp.example.com:587', 'C: AUTH PLAIN <redacted>'],
        steps: [
          { id: 'connect', title: 'Connection', status: 'ok', message: 'Reached smtp.example.com:587.' },
          { id: 'greeting', title: 'Greeting', status: 'ok', message: 'The server answered: smtp.example.com ESMTP.' },
          { id: 'tls', title: 'Encryption', status: 'ok', message: 'Encrypted with TLSv1.3 (STARTTLS).' },
          { id: 'auth', title: 'Login', status: 'fail', message: 'The SMTP server refused the login: 535 5.7.8 Username and Password not accepted', hint: 'Check the username and password. Gmail and Google Workspace need an app password' },
          { id: 'sender', title: 'Sender', status: 'skipped', message: 'Not checked: an earlier step failed.' },
        ] } } } })
  })
  await page.getByTestId('email-provider').click()
  await page.getByRole('option', { name: 'SMTP', exact: true }).click()
  await page.getByTestId('smtp-host').fill('smtp.example.com')
  await page.getByTestId('smtp-user').fill('someone@example.com')
  await expect(page.getByTestId('email-save-checks')).toBeVisible()
  await expect(page.getByTestId('email-save')).toHaveText(/Check and save/)
  await page.getByTestId('email-save').click()
  const failed = page.locator('[data-testid="project-email-result"][data-result="error"]')
  await expect(failed).toContainText('The check stopped at login')
  await expect(failed.locator('[data-step="auth"][data-status="fail"]')).toContainText('refused the login')
  await expect(failed.locator('[data-step="auth"]')).toContainText('app password')
  await expect(failed.locator('[data-step="sender"][data-status="skipped"]')).toBeVisible()
  await expect(failed.getByTestId('project-email-transcript')).toBeAttached()
  await page.unroute(`**/v1/projects/${PID}/email`)
  expect((await (await api.get(`/v1/projects/${PID}/email`)).json()).settings.provider).toBe('capture')
})

test('TES-692: a project on Inherit shows the inherited transport with Send test email and no Check connection or empty provider form', async ({ page, api }) => {
  const pid = (await (await api.post('/v1/projects', { data: { name: uid('Inherit ') } })).json()).project.id
  await page.goto(`/admin/p/${pid}/production/settings/email`)
  const card = page.locator('#email-transport')
  await expect(card).toContainText('The project inherits')
  await expect(card.getByTestId('email-inherits')).toBeVisible()
  await expect(card.getByTestId('project-email-send-test')).toBeVisible()
  await expect(card.getByTestId('project-email-verify')).toHaveCount(0)
  await expect(page.getByTestId('email-provider')).toContainText('Inherit')
  await expect(page.getByTestId('smtp-host')).toHaveCount(0)
  await card.getByTestId('project-email-send-test').click()
  await expect(page.locator('[data-testid="project-email-result"][data-result="test"]')).toBeVisible()
})

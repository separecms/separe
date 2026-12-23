// TES-993: Allowed addresses (desktop). An administrator finds the page, adds their own address, checks another one and
// turns the limit on; a change that would lock them out is refused next to the list. A colleague outside gets the refusal
// page in the middle of a document, keeps what they typed, and goes on without signing in once they are back. The spec
// starts its own throwaway server: the limit would shut out every other spec. Networks are X-Forwarded-For behind a
// trusted loopback proxy.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'
import { ROOT, TMP } from '../support/paths.ts'

let server: ChildProcess | null = null
let url = ''
let PID = ''
const OWNER = { email: 'owner@addresses.test', password: 'owner-password-1' }
const COLLEAGUE = { email: 'mira@addresses.test', name: 'Mira', password: 'mira-password-1' }
const OFFICE = '203.0.113.7', VPN = '192.0.2.44', TRAIN = '198.51.100.20'
const DOC = 'on-the-train'

test.beforeEach(({}, info) => { test.skip(info.project.name === 'mobile', 'the Studio is desktop first') })

/** A browser on one network, signed in or not; `move` takes it to another. */
async function on(browser: Browser, ip: string, as?: { email: string; password: string }) {
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': ip } })
  let csrf = ''
  if (as) {
    const r = await context.request.post('/v1/auth/login', { data: as })
    expect(r.ok(), await r.text()).toBe(true)
    csrf = (await r.json()).csrfToken
  }
  return { context, page: await context.newPage(), csrf, move: (to: string) => context.setExtraHTTPHeaders({ 'x-forwarded-for': to }) }
}

test.beforeAll(async ({ browser }, info) => {
  if (info.project.name === 'mobile') return
  const name = uid('addresses-')
  const out = join(TMP, `${name}.json`)
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/serve-seeded.ts', '--no-seed', '--data-dir', join(TMP, `data-${name}`), '--out', out], {
    cwd: ROOT, stdio: 'ignore', env: { ...process.env, SEPARE_UPDATE_CHECK: '0', SEPARE_TRUSTED_PROXIES: 'loopback' },
  })
  const until = Date.now() + 60_000
  while (!existsSync(out)) {
    if (Date.now() > until || server.exitCode !== null) throw new Error('e2e: the addresses server did not start')
    await new Promise((r) => setTimeout(r, 200))
  }
  const srv = JSON.parse(readFileSync(out, 'utf8'))
  url = srv.url
  const { context } = await on(browser, OFFICE)
  const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x.json() }
  const setup = await ok(context.request.post('/v1/auth/setup', { data: { setupToken: srv.setupToken, ...OWNER, projectName: 'Addresses' } }))
  PID = setup.project.id
  const headers = { 'x-csrf-token': setup.csrfToken }
  await ok(context.request.put(`/v1/projects/${PID}/schema/owner`, { headers, data: { owner: 'live' } }))
  await ok(context.request.put(`/v1/projects/${PID}/schema`, { headers, data: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Title' }] }] } }))
  await ok(context.request.post('/v1/instance/users', { headers, data: COLLEAGUE }))
  await ok(context.request.post(`/v1/projects/${PID}/members`, { headers, data: { email: COLLEAGUE.email, role: 'editor' } }))
  await ok(context.request.post(`/p/${PID}/v1/data/mutate/production`, { headers, data: { mutations: [{ create: { _id: DOC, _type: 'post', title: 'Written' } }] } }))
  await context.close()
})
test.afterAll(() => { if (server && server.exitCode === null) server.kill('SIGTERM') })

test('add my address, check another, turn it on, and no way to lock yourself out', async ({ browser }) => {
  const { page, context } = await on(browser, OFFICE, OWNER)
  await page.goto('/admin/instance/allowed-addresses')
  const limit = page.getByTestId('allowed-addresses-switch')
  await expect(limit).toBeDisabled() // an empty list lets nobody in
  await page.getByRole('button', { name: 'Add my address' }).click()
  const dialog = page.getByTestId('allowed-address-dialog')
  await expect(dialog.getByLabel('Address or range')).toHaveValue(OFFICE)
  await dialog.getByLabel(/^Note/).fill('Office')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('allowed-address-row')).toContainText('Your address')

  // A mistake is explained at the field, with the fix.
  await page.getByRole('button', { name: 'Add address' }).click()
  await dialog.getByLabel('Address or range').fill('0.0.0.0/0')
  await page.keyboard.press('Enter')
  await expect(dialog).toContainText('0.0.0.0/0 is too wide')
  await dialog.getByLabel('Address or range').fill('192.0.2.0/24')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('allowed-address-row')).toHaveCount(2)

  await page.getByLabel('Check an address').fill(TRAIN)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('test-address-result')).toContainText('not on the list')
  await page.getByLabel('Check an address').fill(VPN)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('test-address-result')).toContainText('192.0.2.0/24')

  await limit.click()
  await page.getByLabel('Your password').fill(OWNER.password)
  await page.keyboard.press('Enter')
  await expect(limit).toBeChecked()

  await page.getByRole('button', { name: `Remove ${OFFICE}` }).click()
  await expect(page.getByTestId('allowed-addresses-error')).toContainText('lock yourself out')
  await expect(page.getByTestId('allowed-address-row')).toHaveCount(2)
  await context.close()
})

test('refused at the sign-in page and in the middle of a document, then on with the same session and the typed text', async ({ browser }) => {
  // On its own too (a retry starts a new server): the office is on the list, and the limit is on.
  const owner = await on(browser, OFFICE, OWNER)
  const set = await owner.context.request.patch('/v1/instance/allowed-addresses', { headers: { 'x-csrf-token': owner.csrf }, data: { enabled: true, entries: [{ address: OFFICE, note: 'Office' }], currentPassword: OWNER.password } })
  expect(set.ok(), await set.text()).toBe(true)
  await owner.context.close()

  const stranger = await on(browser, TRAIN)
  await stranger.page.goto('/admin/')
  await expect(stranger.page.getByTestId('address-refused')).toBeVisible()
  await expect(stranger.page.getByTestId('refused-address')).toHaveText(TRAIN)
  await expect(stranger.page.locator('body')).not.toContainText('Office') // no note, no entry
  await stranger.context.close()

  const { page, move, context } = await on(browser, OFFICE, COLLEAGUE)
  await page.goto(`/admin/p/${PID}/production/content/post/${DOC}`)
  const title = page.getByRole('textbox', { name: /^Title/ }).first()
  await expect(title).toHaveValue('Written')
  await expect(async () => { await page.keyboard.press('Escape'); await title.click({ timeout: 1000 }) }).toPass()
  await page.keyboard.press('End')
  await move(TRAIN)
  await page.keyboard.type(' on the train')
  const cover = page.getByTestId('address-refused')
  await expect(cover).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('address-refused-kept')).toBeVisible()
  await page.getByTestId('address-retry').click()
  await expect(cover).toContainText('still not allowed')
  await move(OFFICE)
  await page.getByTestId('address-retry').click()
  await expect(cover).toBeHidden()
  await expect(title).toHaveValue('Written on the train')
  await expect.poll(async () => (await (await context.request.get(`/p/${PID}/v1/data/doc/production/drafts.${DOC}`)).json()).documents?.[0]?.title).toBe('Written on the train')
  await context.close()
})

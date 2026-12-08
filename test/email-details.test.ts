// 2026-12-01: the Details block of account emails (src/email/details.ts, the layout in src/email/templates.ts) and the
// new sign-in notice (src/auth/new-sign-in.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as t from '../src/email/templates.ts'
import { emailDetails, whenText, deviceText, methodText } from '../src/email/details.ts'
import { hashPassword } from '../src/auth/password.ts'
import { signInHarness, settle } from './sign-in-helpers.ts'

const AT = Date.parse('2026-12-01T14:03:12.000Z')
const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const FIREFOX_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'
const EDGE_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'

const facts = { at: AT, account: 'ann@example.com', by: 'ann@example.com', via: 'Studio', method: 'password+totp', ip: '203.0.113.7', country: 'SK', userAgent: CHROME_MAC, server: 'https://cms.example.com' }

test('the rows: fixed order, only what is known, readable values', () => {
  const rows = emailDetails({ ...facts, timeZone: 'Europe/Bratislava', more: [{ label: 'App', value: 'Claude Code, OAuth connection' }] })
  assert.deepEqual(rows.map((r) => r.label), ['When', 'Account', 'Done by', 'Via', 'Sign-in method', 'App', 'Device', 'IP address', 'Location', 'Server'], 'TES-695: no raw user agent row')
  assert.equal(rows[0].value, '2026-12-01 15:03:12 Europe/Bratislava (2026-12-01 14:03:12 UTC)')
  assert.equal(rows.find((r) => r.label === 'Sign-in method')!.value, 'Password and a two-factor code')
  assert.equal(rows.find((r) => r.label === 'Device')!.value, 'Chrome on macOS')
  assert.equal(rows.find((r) => r.label === 'Location')!.value, 'Slovakia (from the IP address)')
  // Unknown facts are left out (no "Unknown" rows), the time is UTC without a zone.
  assert.deepEqual(emailDetails({ at: AT }).map((r) => `${r.label}: ${r.value}`), ['When: 2026-12-01 14:03:12 UTC'])
  assert.equal(whenText(AT, 'Not/AZone'), '2026-12-01 14:03:12 UTC')
  assert.equal(deviceText(SAFARI_IPHONE), 'Safari on iOS (phone)')
  assert.equal(deviceText('curl/8.4.0'), 'A script or command-line client')
  assert.equal(deviceText('something odd'), 'Unknown browser')
  assert.equal(deviceText(null), null)
  assert.equal(methodText('magic_link'), 'Sign-in link by email')
})

test('the block in HTML and text: three templates, under the button, before the footer', () => {
  const details = emailDetails(facts)
  const mails = [
    t.securityNoticeEmail({ to: 'ann@example.com', event: 'Your password was changed', url: 'https://cms.example.com/admin/account/sessions', details }),
    t.resetEmail({ to: 'ann@example.com', url: 'https://cms.example.com/admin/reset#ticket=x', expiresInMs: 36e5, details }),
    t.magicLinkEmail({ to: 'ann@example.com', url: 'https://cms.example.com/admin/sign-in/link#ticket=x', expiresInMs: 15 * 60e3, host: 'cms.example.com', details }),
    t.testEmail({ to: ['ann@example.com'], project: null, provider: 'smtp', publicUrl: 'https://cms.example.com', details }),
  ]
  for (const m of mails) {
    const h = m.html!
    assert.match(h, />Details<\/p>/, String(m.tag))
    assert.match(h, /<td class="sp-muted sp-rule"[^>]*>IP address<\/td><td class="sp-p sp-rule"[^>]*>203\.0\.113\.7<\/td>/, String(m.tag))
    const at = h.indexOf('>Details</p>')
    if (/Or paste this link/.test(h)) assert.ok(h.indexOf('Or paste this link') < at, `${m.tag}: details after the button`)
    assert.ok(at < h.lastIndexOf('<p class="sp-muted" style="margin:24px 0 0'), `${m.tag}: details before the footer`)
    // Text: a "Details" heading, then aligned `Label: value` lines, before the footer.
    const lines = m.text.split('\n')
    const i = lines.indexOf('Details')
    assert.ok(i > 0 && i < lines.indexOf('--'), String(m.tag))
    assert.equal(lines[i + 1], 'When:           2026-12-01 14:03:12 UTC')
    assert.equal(lines[i + 5], 'Sign-in method: Password and a two-factor code')
    assert.ok(lines.slice(i + 1, i + 10).every((l) => l.indexOf(': ') === -1 || /^[A-Za-z -]+:\s+\S/.test(l)))
    assert.equal(new Set(lines.slice(i + 1, i + 10).map((l) => /^([A-Za-z -]+:\s+)/.exec(l)![1].length)).size, 1, `${m.tag}: values aligned`)
  }
  // No details, no block.
  assert.doesNotMatch(t.resetEmail({ to: 'a@x.test', url: 'https://x.test/r', expiresInMs: 36e5 }).html!, />Details</)
})

test('every value is escaped and kept on one line: a hostile user agent or app name cannot inject markup', () => {
  const evil = 'Mozilla/5.0 "><img src=x onerror=alert(1)><script>alert(2)</script>\r\nBcc: victim@x.test'
  // TES-695: the raw user agent is no row any more; a hostile value still arrives through rows such as an app's name.
  const m = t.securityNoticeEmail({ to: 'a@x.test', event: 'X was connected', details: emailDetails({ at: AT, userAgent: evil, more: [{ label: 'App <b>', value: '<a href="https://evil.test">Claude</a>' }, { label: 'Client', value: evil }] }) })
  assert.doesNotMatch(m.html!, /<img src=x|<script>alert\(2\)|<a href="https:\/\/evil|<b>/)
  assert.match(m.html!, /&lt;script&gt;alert\(2\)&lt;\/script&gt; Bcc: victim@x\.test/)
  assert.match(m.html!, /App &lt;b&gt;<\/td>/)
  // The text part has no line break inside a value (a value cannot start a line of its own).
  assert.ok(!m.text.split('\n').some((l) => l.startsWith('Bcc:')))
  // Values are cut at 300 characters, at most 20 rows.
  const long = t.securityNoticeEmail({ to: 'a@x.test', event: 'E', details: Array.from({ length: 30 }, (_, i) => ({ label: `L${i}`, value: 'v'.repeat(500) })) })
  assert.equal((long.html!.match(/<td class="sp-p sp-rule"/g) ?? []).length, 20)
  assert.ok(!long.text.includes('v'.repeat(301)))
})

// ------------------------------------------------------------------------------------------------ new sign-in notice

test('new sign-in: first sign-in quiet, known device quiet (also on a new network), new device mails, known browser quiet', async () => {
  const h = await signInHarness()
  try {
    h.app.admin.createUser({ email: 'ann@sec.test', name: 'Ann', passwordHash: await hashPassword('ann-password-1'), status: 'active' })
    const notices = () => h.smtp.sent.filter((m) => m.to === 'ann@sec.test' && m.subject === 'Security notice: New sign-in to your Separe account')
    const signIn = async (ip: string, ua: string, jar?: Map<string, string>) => {
      const b = h.browser(ip)
      if (jar) for (const [k, v] of jar) b.jar.set(k, v)
      const r = await b.req('POST', '/v1/auth/login', { email: 'ann@sec.test', password: 'ann-password-1' }, { 'user-agent': ua })
      assert.equal(r.status, 200, r.text)
      await settle(20)
      return b
    }
    const first = await signIn('10.1.1.5', CHROME_MAC)
    assert.equal(notices().length, 0, 'the first sign-in of an account sends nothing')
    await signIn('10.1.1.6', CHROME_MAC)
    assert.equal(notices().length, 0, 'the same device on the same network (/24) is known')

    await signIn('10.1.1.7', FIREFOX_WIN)
    assert.equal(notices().length, 1, 'a new device mails')
    const n = notices()[0]
    assert.match(n.text, /There was a new sign-in to your Separe account on cms\.test from Firefox on Windows\. Your account has not signed in from this device before\./)
    assert.match(n.text, /\nDetails\n/)
    assert.match(n.text, /\nIP address: +10\.1\.1\.7\n/)
    assert.match(n.text, /\nDevice: +Firefox on Windows\n/)
    assert.match(n.text, /\nSign-in method: +Password\n/)
    assert.match(n.text, /\nNew for this account: +Device \(browser and system\)\n/)
    assert.doesNotMatch(n.text, /User agent:/, 'TES-695: Device says it in words')
    assert.match(n.text, /Account › Sessions/)
    assert.match(n.text, /Review your sessions: http:\/\/cms\.test\/admin\/account\/sessions/)
    // The sign-in history records why.
    const login = h.app.activity.store.signIns(h.app.admin.userByEmail('ann@sec.test')!.id, { offset: 0, limit: 1 }).events[0]
    assert.deepEqual([login.details?.newDevice, login.details?.notice], [true, true])

    await signIn('10.1.1.8', FIREFOX_WIN)
    assert.equal(notices().length, 1, 'that device is known now')

    // TES-695: a known device on a new network sends nothing; the history still says the network was new.
    await signIn('192.0.2.10', CHROME_MAC)
    assert.equal(notices().length, 1, 'a known device on a new network is quiet')
    const roam = h.app.activity.store.signIns(h.app.admin.userByEmail('ann@sec.test')!.id, { offset: 0, limit: 1 }).events[0]
    assert.deepEqual([roam.details?.newDevice, roam.details?.newNetwork, roam.details?.notice], [undefined, true, undefined])

    await signIn('198.51.100.10', EDGE_WIN)
    assert.equal(notices().length, 2, 'a new device on a new network mails')
    assert.match(notices()[1].text, /has not signed in from this device and this network before/)
    assert.match(notices()[1].text, /\nNew for this account: +Device and network\n/)

    // A browser with the account's known-browser cookie (it signed in here before) sends nothing, wherever it is.
    await signIn('100.64.7.1', SAFARI_IPHONE, new Map([...first.jar].filter(([k]) => k === 'separe_device')))
    assert.equal(notices().length, 2, 'a known browser is quiet')
    await signIn('100.64.8.1', SAFARI_IPHONE)
    assert.equal(notices().length, 2, 'the quiet sign-in remembered the device: without the cookie it is known now')

    // A failing transport never fails or slows the sign-in.
    h.smtp.fail = true
    const b = await signIn('172.16.5.5', 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0')
    assert.equal((await b.req('GET', '/v1/auth/me')).status, 200)
  } finally { h.cleanup() }
})

test('new sign-in: an account without rows learns its sessions and sign-in history first', async () => {
  const h = await signInHarness()
  try {
    const u = h.app.admin.createUser({ email: 'bob@sec.test', name: 'Bob', passwordHash: await hashPassword('bob-password-1'), status: 'active' })
    const notices = () => h.smtp.sent.filter((m) => m.to === 'bob@sec.test' && /New sign-in/.test(m.subject)).length
    const signIn = async (ip: string, ua: string) => {
      const r = await h.browser(ip).req('POST', '/v1/auth/login', { email: 'bob@sec.test', password: 'bob-password-1' }, { 'user-agent': ua })
      assert.equal(r.status, 200, r.text)
      await settle(20)
    }
    await signIn('10.9.9.1', CHROME_MAC)
    // As on a server upgraded to this version: nothing known, but the activity log and the open session remember it.
    h.app.admin.db.prepare('DELETE FROM sign_in_devices WHERE user_id = ?').run(u.id)
    await signIn('10.9.9.2', CHROME_MAC)
    assert.equal(notices(), 0, 'the device and network of an earlier sign-in are known')
    await signIn('10.9.9.3', FIREFOX_WIN)
    assert.equal(notices(), 1, 'a new device still mails')
  } finally { h.cleanup() }
})

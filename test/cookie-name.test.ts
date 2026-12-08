// TES-746: two Separe servers on one machine (localhost:4400 and localhost:4501) keep their own sign-ins: on a loopback
// host with a port every Separe cookie carries the port in its name; a real host name keeps the plain name.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cookieSuffix, hasSessionCookie } from '../src/auth/cookie-name.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'

test('cookieSuffix: the port on loopback hosts only', () => {
  for (const [host, suffix] of [['localhost:4501', '_4501'], ['127.0.0.1:4400', '_4400'], ['[::1]:4502', '_4502'], ['blog.localhost:3000', '_3000'],
    ['localhost', ''], ['cms.example.com:8443', ''], ['cms.example.com', ''], ['10.0.0.2:4400', ''], ['', ''], [undefined, '']] as const) {
    assert.equal(cookieSuffix(host), suffix, String(host))
  }
  assert.ok(hasSessionCookie('a=1; separe_session_4501=x'))
  assert.ok(hasSessionCookie('separe_session=x'))
  assert.ok(!hasSessionCookie('my_separe_session=x'))
})

const dirs: string[] = []
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
const PW = 'long-password-1'
async function serverOn(url: string) {
  const dir = mkdtempSync(join(tmpdir(), 'separe-cookie-'))
  dirs.push(dir)
  const app = new App(loadConfig({ dataDir: dir, publicUrl: url }))
  app.admin.createUser({ email: 'me@cookie.test', passwordHash: await hashPassword(PW) })
  return createHttpApp(app)
}
type Http = Awaited<ReturnType<typeof serverOn>>

async function login(http: Http, origin: string) {
  const r = await http.request(`${origin}/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ email: 'me@cookie.test', password: PW }) })
  assert.equal(r.status, 200, await r.clone().text())
  return r.headers.getSetCookie().map((c) => c.split(';')[0])
}

test('two servers on localhost: each signs in with its own cookies, and one sign-in never ends the other', async () => {
  const a = await serverOn('http://localhost:4400')
  const b = await serverOn('http://localhost:4501')
  const ca = await login(a, 'http://localhost:4400')
  const cb = await login(b, 'http://localhost:4501')
  assert.ok(ca.some((c) => c.startsWith('separe_session_4400=')), ca.join(' '))
  assert.ok(ca.some((c) => c.startsWith('separe_device_4400=')), ca.join(' '))
  assert.ok(cb.some((c) => c.startsWith('separe_session_4501=')), cb.join(' '))
  assert.ok(![...ca, ...cb].some((c) => /^separe_session=/.test(c)), 'no plain name on localhost with a port')
  // The browser sends every cookie of localhost to both servers (cookies ignore the port): each reads its own.
  const jar = [...ca, ...cb].filter((c) => !c.endsWith('=')).join('; ')
  for (const [http, origin] of [[a, 'http://localhost:4400'], [b, 'http://localhost:4501']] as const) {
    const me = await http.request(`${origin}/v1/auth/me`, { headers: { cookie: jar } })
    assert.equal(me.status, 200, `${origin}: ${await me.clone().text()}`)
  }
  // A real host name keeps the plain name.
  const named = await login(await serverOn('http://cms.example.test'), 'http://cms.example.test')
  assert.ok(named.some((c) => c.startsWith('separe_session=')), named.join(' '))
})

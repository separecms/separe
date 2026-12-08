// TES-294: separe/preview — draft mode on Web Request/Response with a signed, expiring cookie, checked against
// the Studio's short-lived preview tokens (src/preview/preview.ts signs them).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { enableDraftMode, disableDraftMode, readDraftMode, safeRedirect, normalizePreviewPerspective, DRAFT_COOKIE, PREVIEW_PERSPECTIVE_COOKIE } from '../sdk/preview.js'
import * as root from '../sdk/index.js'
import { signPreviewToken } from '../src/preview/preview.ts'

const SECRET = 'preview-secret-1'
const form = (fields: Record<string, string>, url = 'https://site.test/api/draft-mode/enable') =>
  new Request(url, { method: 'POST', body: new URLSearchParams(fields), headers: { 'content-type': 'application/x-www-form-urlencoded' } })

/** The `name=value` pairs a response sets, and the attributes of each. */
function setCookies(res: Response) {
  const out: Record<string, { value: string; attrs: string }> = {}
  for (const c of res.headers.getSetCookie()) {
    const [pair, ...attrs] = c.split('; ')
    const i = pair.indexOf('=')
    out[pair.slice(0, i)] = { value: decodeURIComponent(pair.slice(i + 1)), attrs: attrs.join('; ') }
  }
  return out
}
const cookieHeader = (res: Response) => Object.entries(setCookies(res)).map(([k, v]) => `${k}=${encodeURIComponent(v.value)}`).join('; ')
const withCookie = (cookie: string) => new Request('https://site.test/blog/a', { headers: { cookie } })

test('enable with a Studio token: signed cookie, perspective, 303 to the redirect', async () => {
  const { token } = signPreviewToken(SECRET, { projectId: 'p1', dataset: 'production' })
  const res = await enableDraftMode(form({ secret: token, redirect: '/blog/a', perspective: 'rSpring,drafts' }), { secret: SECRET, projectId: 'p1', dataset: 'production' })
  assert.equal(res.status, 303)
  assert.equal(res.headers.get('location'), '/blog/a')
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const c = setCookies(res)
  assert.match(c[DRAFT_COOKIE].value, /^\d+\.[A-Za-z0-9_-]{43}$/)
  assert.match(c[DRAFT_COOKIE].attrs, /HttpOnly; Secure; SameSite=None/, 'https: framed cross-site by the Studio')
  assert.equal(c[PREVIEW_PERSPECTIVE_COOKIE].value, 'rSpring,drafts')
  assert.deepEqual(await readDraftMode(withCookie(cookieHeader(res)), SECRET), { enabled: true, perspective: 'rSpring,drafts' })
})

test('enable refuses a wrong secret, a token of another project or dataset, and an expired token', async () => {
  const deny = async (secret: string, opts: object = {}) => {
    const res = await enableDraftMode(form({ secret }), { secret: SECRET, projectId: 'p1', dataset: 'production', ...opts })
    assert.equal(res.status, 401)
    assert.equal(res.headers.getSetCookie().length, 0)
    assert.equal((await res.json()).error.code, 'invalid_secret')
  }
  await deny('nope')
  await deny(signPreviewToken('other-secret', { projectId: 'p1', dataset: 'production' }).token)
  await deny(signPreviewToken(SECRET, { projectId: 'p2', dataset: 'production' }).token)
  await deny(signPreviewToken(SECRET, { projectId: 'p1', dataset: 'staging' }).token)
  await deny(signPreviewToken(SECRET, { projectId: 'p1', dataset: 'production', ttl: 60, now: Date.now() - 120_000 }).token)
  // No secret configured: never enabled.
  const res = await enableDraftMode(form({ secret: '' }), { secret: undefined })
  assert.equal(res.status, 401)
})

test('enable with ?secret= (GET, http): 307, Lax cookies, unsafe redirects fall back', async () => {
  const res = await enableDraftMode(new Request(`http://localhost:4321/api/draft-mode/enable?secret=${SECRET}&redirect=//evil.example`), { secret: SECRET, fallback: '/home' })
  assert.equal(res.status, 307)
  assert.equal(res.headers.get('location'), '/home')
  const c = setCookies(res)
  assert.match(c[DRAFT_COOKIE].attrs, /HttpOnly; SameSite=Lax/)
  assert.doesNotMatch(c[DRAFT_COOKIE].attrs, /Secure/)
  assert.equal(c[PREVIEW_PERSPECTIVE_COOKIE].value, 'drafts', 'default perspective')
  assert.match(c[DRAFT_COOKIE].attrs, /Max-Age=28800/)
})

test('readDraftMode: tampered, forged, expired and foreign cookies are off', async () => {
  const res = await enableDraftMode(form({ secret: SECRET }), { secret: SECRET, maxAge: 60 })
  const value = setCookies(res)[DRAFT_COOKIE].value
  const [exp, mac] = value.split('.')
  const off = { enabled: false, perspective: 'published' }
  assert.deepEqual(await readDraftMode(withCookie(`${DRAFT_COOKIE}=${value}`), SECRET), { enabled: true, perspective: 'drafts' })
  // A longer expiry with the old signature.
  assert.deepEqual(await readDraftMode(withCookie(`${DRAFT_COOKIE}=${Number(exp) + 3600}.${mac}`), SECRET), off)
  // A flipped signature character.
  const flipped = mac.slice(0, -1) + (mac.at(-1) === 'A' ? 'B' : 'A')
  assert.deepEqual(await readDraftMode(withCookie(`${DRAFT_COOKIE}=${exp}.${flipped}`), SECRET), off)
  // Signed with another secret (another site, or after the secret was rotated).
  assert.deepEqual(await readDraftMode(withCookie(`${DRAFT_COOKIE}=${value}`), 'rotated-secret'), off)
  // Expired: the clock moves past exp.
  assert.deepEqual(await readDraftMode(withCookie(`${DRAFT_COOKIE}=${value}`), { secret: SECRET, now: Number(exp) * 1000 + 1 }), off)
  // Garbage, extra segments, missing cookie, no secret.
  for (const c of [`${DRAFT_COOKIE}=1`, `${DRAFT_COOKIE}=x.y`, `${DRAFT_COOKIE}=${value}.z`, `${DRAFT_COOKIE}=%E0%A4%A`, 'other=1', ''])
    assert.deepEqual(await readDraftMode(withCookie(c), SECRET), off, c)
  assert.deepEqual(await readDraftMode(withCookie(`${DRAFT_COOKIE}=${value}`), ''), off)
  // The perspective cookie alone does nothing; an invalid one falls back to drafts.
  assert.deepEqual(await readDraftMode(withCookie(`${PREVIEW_PERSPECTIVE_COOKIE}=drafts`), SECRET), off)
  assert.deepEqual(await readDraftMode(withCookie(`${DRAFT_COOKIE}=${value}; ${PREVIEW_PERSPECTIVE_COOKIE}=${encodeURIComponent('a b')}`), SECRET), { enabled: true, perspective: 'drafts' })
  // A cookie header string and an h3-style event with `headers` work too.
  assert.equal((await readDraftMode(`${DRAFT_COOKIE}=${value}`, SECRET)).enabled, true)
  assert.equal((await readDraftMode({ headers: new Headers({ cookie: `${DRAFT_COOKIE}=${value}` }) }, SECRET)).enabled, true)
})

test('disable clears both cookies and redirects', async () => {
  const res = await disableDraftMode(new Request('https://site.test/api/draft-mode/disable?redirect=/blog/a'))
  assert.equal(res.status, 307)
  assert.equal(res.headers.get('location'), '/blog/a')
  const c = setCookies(res)
  assert.equal(c[DRAFT_COOKIE].value, '')
  assert.match(c[DRAFT_COOKIE].attrs, /Max-Age=0/)
  assert.match(c[PREVIEW_PERSPECTIVE_COOKIE].attrs, /Max-Age=0/)
  assert.equal((await disableDraftMode(form({ redirect: '/x' }, 'https://site.test/api/draft-mode/disable'))).status, 303)
})

test('JSON bodies, perspectives and safe redirects', async () => {
  const json = new Request('https://site.test/api/draft-mode/enable', { method: 'POST', body: JSON.stringify({ secret: SECRET, perspective: 'release:rA', redirect: '/a?b=1' }), headers: { 'content-type': 'application/json' } })
  const res = await enableDraftMode(json, { secret: SECRET })
  assert.equal(res.headers.get('location'), '/a?b=1')
  assert.equal(setCookies(res)[PREVIEW_PERSPECTIVE_COOKIE].value, 'release:rA')
  assert.equal(normalizePreviewPerspective('rA'), 'release:rA')
  assert.equal(normalizePreviewPerspective('published'), 'published')
  assert.equal(normalizePreviewPerspective('rA,rB,drafts'), 'rA,rB,drafts')
  assert.equal(normalizePreviewPerspective('x y'), 'drafts')
  assert.equal(normalizePreviewPerspective(undefined), 'drafts')
  for (const bad of ['//evil', '/\\evil', '/\tevil', 'https://evil', 'evil', '', null]) assert.equal(safeRedirect(bad, '/f'), '/f', String(bad))
  assert.equal(safeRedirect('/ok/path?x=1#h'), '/ok/path?x=1#h')
})

test('the preview helpers have one home, separe/preview (TES-517)', () => {
  for (const k of ['verifyPreviewSecret', 'verifyPreviewToken', 'enableDraftMode', 'PREVIEW_PERSPECTIVE_COOKIE']) assert.equal((root as Record<string, unknown>)[k], undefined, k)
})

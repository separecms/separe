// TES-582: an OpenID Connect provider for the tests, with keys of its own and no network. It answers the four requests
// Separe makes (settings, keys, code, user information) and signs in whoever the test names. `lies` changes what a
// dishonest or broken provider would: the tests of test/sso-*.test.ts are about what Separe refuses.
// `listen()` serves it on a local port with a page to choose a person, for the end-to-end tests.
import { createServer, type Server } from 'node:http'
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'

const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url')
export interface Person { sub: string; email?: string; name?: string; claims?: Record<string, unknown> }
export interface Lies {
  /** changes the claims of the ID token */
  claims?: (c: Record<string, unknown>) => Record<string, unknown>
  /** signs with none, HS256 (the client secret), or a key that is not published */
  sign?: 'none' | 'HS256' | 'unknown-key' | 'broken'
  /** the token endpoint answers this instead */
  token?: () => Response
  noIdToken?: boolean
  /** claims of the user information, when the ID token has no email */
  userinfo?: Record<string, unknown>
}

export class StandIn {
  issuer: string
  clientId = 'separe-app'
  clientSecret = 'stand-in-secret'
  metadata: Record<string, unknown> = {}
  lies: Lies = {}
  down = false
  requests: { url: string; body: string; headers: Headers }[] = []
  people: Person[] = []
  #key: { kid: string; privateKey: KeyObject; publicKey: KeyObject }
  #other = generateKeyPairSync('rsa', { modulusLength: 2048 })
  #codes = new Map<string, { person: Person; q: URLSearchParams }>()
  #tokens = new Map<string, Person>()
  constructor(issuer = 'https://id.acme.test') {
    this.issuer = issuer
    this.#key = { kid: 'k1', ...generateKeyPairSync('rsa', { modulusLength: 2048 }) }
  }
  get #base() { return this.issuer.replace(/\/$/, '') }
  discovery(): Record<string, unknown> {
    return { issuer: this.issuer, authorization_endpoint: `${this.#base}/authorize`, token_endpoint: `${this.#base}/token`, jwks_uri: `${this.#base}/keys`, userinfo_endpoint: `${this.#base}/userinfo`,
      response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      code_challenge_methods_supported: ['S256'], ...this.metadata }
  }
  /** The person signs in at the authorize address: the address the provider sends the browser back to. */
  authorize(url: string, person: Person): string {
    const q = new URL(url).searchParams
    const code = randomBytes(16).toString('hex')
    this.#codes.set(code, { person, q })
    const back = new URL(q.get('redirect_uri')!)
    back.searchParams.set('code', code)
    back.searchParams.set('state', q.get('state')!)
    return back.href
  }
  idToken(person: Person, nonce: string | null): string {
    const now = Math.floor(Date.now() / 1000)
    let claims: Record<string, unknown> = { iss: this.issuer, aud: this.clientId, sub: person.sub, iat: now, exp: now + 300, ...(nonce ? { nonce } : {}), ...(person.email ? { email: person.email, email_verified: true } : {}), ...(person.name ? { name: person.name } : {}), ...person.claims }
    for (const k of Object.keys(claims)) if (claims[k] === undefined) delete claims[k]
    if (this.lies.claims) claims = this.lies.claims(claims)
    const how = this.lies.sign
    const head = { typ: 'JWT', alg: how === 'none' ? 'none' : how === 'HS256' ? 'HS256' : 'RS256', kid: how === 'unknown-key' ? 'k9' : this.#key.kid }
    const input = `${b64(JSON.stringify(head))}.${b64(JSON.stringify(claims))}`
    if (how === 'none') return `${input}.`
    if (how === 'HS256') return `${input}.${createHmac('sha256', this.clientSecret).update(input).digest('base64url')}`
    return `${input}.${sign('sha256', Buffer.from(input), how ? this.#other.privateKey : this.#key.privateKey).toString('base64url')}`
  }
  /** What fetch() answers for an address of the provider. */
  fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const body = init.body ? String(init.body) : ''
    const headers = new Headers(init.headers)
    this.requests.push({ url, body, headers })
    if (this.down) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })
    const path = url.startsWith(this.#base) ? url.slice(this.#base.length) : url
    if (path === '/.well-known/openid-configuration') return json(this.discovery())
    if (path === '/keys') return json({ keys: [{ ...this.#key.publicKey.export({ format: 'jwk' }), kid: this.#key.kid, alg: 'RS256', use: 'sig' }] })
    if (path === '/userinfo') {
      const p = this.#tokens.get((headers.get('authorization') ?? '').replace(/^Bearer /i, ''))
      return p ? json({ sub: p.sub, ...this.lies.userinfo }) : json({ error: 'invalid_token' }, 401)
    }
    if (path !== '/token') return json({ error: 'not_found' }, 404)
    if (this.lies.token) return this.lies.token()
    const f = new URLSearchParams(body)
    const basic = /^Basic (.+)$/i.exec(headers.get('authorization') ?? '')
    const [id, secret] = basic ? Buffer.from(basic[1], 'base64').toString().split(':').map(decodeURIComponent) : [f.get('client_id'), f.get('client_secret')]
    if (id !== this.clientId || secret !== this.clientSecret) return json({ error: 'invalid_client' }, 401)
    const c = this.#codes.get(f.get('code') ?? '')
    this.#codes.delete(f.get('code') ?? '')
    if (!c || c.q.get('redirect_uri') !== f.get('redirect_uri')) return json({ error: 'invalid_grant' }, 400)
    // PKCE as a real provider checks it: the verifier has to belong to the challenge of the first request.
    if (c.q.get('code_challenge_method') !== 'S256' || createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== c.q.get('code_challenge')) return json({ error: 'invalid_grant' }, 400)
    const token = randomBytes(16).toString('hex')
    this.#tokens.set(token, c.person)
    return json({ access_token: token, token_type: 'Bearer', expires_in: 300, ...(this.lies.noIdToken ? {} : { id_token: this.idToken(c.person, c.q.get('nonce')) }) })
  }
  /** Serve it on 127.0.0.1; the authorize page has a button for each of `people`. */
  async listen(port = 0): Promise<Server> {
    const esc = (s: string) => s.replace(/[&<>"]/g, (x) => `&#${x.charCodeAt(0)};`)
    const server = createServer((req, res) => {
      const url = new URL(req.url!, this.issuer)
      const chunks: Buffer[] = []
      req.on('data', (d) => chunks.push(d)).on('end', async () => {
        if (url.pathname === '/authorize') {
          const who = this.people.find((p) => p.sub === url.searchParams.get('as'))
          if (who) { res.writeHead(302, { location: this.authorize(url.href, who) }); return res.end() }
          if (url.searchParams.has('cancel')) { res.writeHead(302, { location: `${url.searchParams.get('redirect_uri')}?error=access_denied&state=${encodeURIComponent(url.searchParams.get('state')!)}` }); return res.end() }
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          return res.end(`<!doctype html><title>Stand-in provider</title><h1>Choose an account</h1>${this.people.map((p) => `<p><a href="${esc(url.pathname + url.search)}&amp;as=${esc(p.sub)}">${esc(p.email ?? p.sub)}</a></p>`).join('')}<p><a href="${esc(url.pathname + url.search)}&amp;cancel=1">Cancel</a></p>`)
        }
        const r = await this.fetch(url.href, { method: req.method, headers: req.headers as Record<string, string>, body: chunks.length ? Buffer.concat(chunks).toString() : undefined })
        res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' })
        res.end(await r.text())
      })
    })
    await new Promise<void>((ok) => server.listen(port, '127.0.0.1', ok))
    const at = server.address()
    if (at && typeof at === 'object') this.issuer = `http://127.0.0.1:${at.port}`
    return server
  }
}
/** Several providers behind one fetch, for setProviderFetch(). */
export const network = (...providers: StandIn[]) => async (url: string, init: RequestInit) => {
  const p = providers.find((x) => url.startsWith(x.issuer.replace(/\/$/, '')) || url === `${x.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`)
  if (!p) throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })
  return p.fetch(url, init)
}

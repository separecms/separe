// TES-934: what went wrong at the AI provider, in plain words with the next step. One table by cause, used by every
// caller of a model (the assistant, agent runs, AI actions, automations, translation, plugins).
//
// A ProviderError has three readers:
// - the code that catches it: `code` is the cause (the fallback chain, the AI log);
// - everyone else, through its message, hint and `toJSON()`: safe for anyone. A cause that tells something about the
//   server's account (the key, the credit, the chosen model) reads as `agent_provider_setup`: an administrator has to fix it;
// - people who may change the AI settings (instance admins), through `providerErrorFor`: the cause and where to fix it.
// The provider's own answer is never part of the error: `providerFacts` has one line of it, without keys and addresses,
// for the AI log and the connection test in Server admin.
import { SepareError, clientError } from '../lib/errors.ts'
import { redactText } from '../lib/redact.ts'
import { isSuperadmin, type Access, type Principal } from '../auth/permissions.ts'

export type ProviderErrorCode = 'agent_provider_auth' | 'agent_provider_no_credit' | 'agent_provider_model_unknown'
  | 'agent_provider_rate_limited' | 'agent_provider_timeout' | 'agent_provider_unreachable' | 'agent_provider_error'

interface Words { status: number; message: string; hint: string; admin: string; /** A cause only an administrator can fix, and only they may read: everyone else gets SETUP. */ setup?: true }
const WAIT = 'Try again in a few minutes. If it keeps happening, tell an administrator of this server'
const SETUP = {
  code: 'agent_provider_setup', message: 'The AI service of this server needs attention from an administrator',
  hint: 'Trying again does not help until it is fixed. Tell an administrator of this server: Server admin › AI shows what is wrong',
}
/** TES-864: where the AI connections are set: the server's and an organization's (an organization's failure sends people to the organization's administrators). */
export const SERVER_AI = 'Server admin › AI'
export const ORGANIZATION_AI = 'Organization settings › AI'
export const aiPlace = (organizationId: string | null | undefined): string => (organizationId ? ORGANIZATION_AI : SERVER_AI)
const forOrganization = (s: string) => s.replaceAll(SERVER_AI, ORGANIZATION_AI).replaceAll('of this server', 'of the organization')
const ORGANIZATION_SETUP = { code: SETUP.code, message: forOrganization(SETUP.message), hint: forOrganization(SETUP.hint) }
const WORDS: Record<ProviderErrorCode, Words> = {
  agent_provider_auth: { status: 502, setup: true, message: 'The AI provider rejected the API key', hint: SETUP.hint, admin: 'Check or replace the key in Server admin › AI, then test the connection there' },
  agent_provider_no_credit: { status: 502, setup: true, message: 'The account at the AI provider has no credit left', hint: SETUP.hint, admin: 'Add credit or raise the spending limit at the provider, or choose another provider in Server admin › AI' },
  agent_provider_model_unknown: { status: 502, setup: true, message: 'The AI provider does not know the chosen model', hint: SETUP.hint, admin: 'Choose another model in Server admin › AI. For an OpenAI-compatible endpoint also check the base URL (it often ends in /v1)' },
  agent_provider_rate_limited: { status: 503, message: 'The AI provider is busy and cannot take more requests right now', hint: 'Wait a minute, then try again', admin: 'Wait a minute, then try again. If it happens often, raise the rate limit at the provider or add a fallback model in Server admin › AI' },
  agent_provider_timeout: { status: 504, message: 'The AI provider did not answer in time', hint: 'Try again, or ask for less at once', admin: 'Try again, or ask for less at once. If it happens often, choose a faster model in Server admin › AI' },
  agent_provider_unreachable: { status: 502, message: 'The AI provider could not be reached', hint: WAIT, admin: 'Try again in a few minutes. If it keeps happening, check the base URL in Server admin › AI and that this server can make outgoing connections' },
  agent_provider_error: { status: 502, message: 'The AI provider has a problem and did not answer', hint: WAIT, admin: 'Try again in a few minutes. If it keeps happening, test the connection in Server admin › AI' },
}

/** Codes of a provider that cannot answer now, so a fallback chain asks its next entry. */
export const PROVIDER_ERROR_CODES = Object.keys(WORDS) as ProviderErrorCode[]

export interface ProviderFacts {
  /** The HTTP status the provider answered with (null: no answer). */
  status: number | null
  /** One line of the provider's answer, without keys and addresses. */
  answer: string | null
  /** The entries of a fallback chain that failed before this one. */
  attempts: Attempt[]
}
export interface Attempt { provider: string; model: string; code: string; message: string }

const facts = new WeakMap<object, ProviderFacts>()
/** The technical side of a failed model call: for the AI log and the connection test of Server admin, never for an answer. */
export const providerFacts = (e: unknown): ProviderFacts => (e && typeof e === 'object' ? facts.get(e) : undefined) ?? { status: null, answer: null, attempts: [] }
/** Remember which entries of a chain failed before `e` (any error a chain ends with), and whose chain it is (TES-864). */
export function noteAttempts<E>(e: E, attempts: Attempt[], organizationId: string | null = null): E {
  if (organizationId && e instanceof ProviderError) e.atOrganization()
  if (attempts.length && e && typeof e === 'object') facts.set(e, { ...providerFacts(e), attempts })
  return e
}

export class ProviderError extends SepareError {
  declare code: ProviderErrorCode
  organization = false
  constructor(code: ProviderErrorCode, about: { status?: number | null; answer?: unknown; message?: string } = {}) {
    const w = WORDS[code]
    super(w.status, code, w.setup ? SETUP.message : about.message ?? w.message, { hint: w.hint, ...(code === 'agent_provider_rate_limited' ? { headers: { 'retry-after': '60' } } : {}) })
    this.name = 'ProviderError'
    facts.set(this, { status: about.status ?? null, answer: line(about.answer), attempts: [] })
  }
  /** TES-864: the connection that failed is the organization's: its administrators fix it. */
  atOrganization(): this {
    this.organization = true
    this.message = forOrganization(this.message)
    if (this.hint) this.hint = forOrganization(this.hint)
    return this
  }
  /** What anyone may read: a cause about the server's account is `agent_provider_setup`. */
  override toJSON() {
    return { error: { code: WORDS[this.code].setup ? SETUP.code : this.code, message: this.message, hint: this.hint } }
  }
  /** What a person who may change the AI settings reads: the cause and where to fix it. */
  forAdmin(): SepareError {
    const w = WORDS[this.code]
    return new SepareError(this.status, this.code, w.setup ? w.message : this.message, { hint: this.organization ? forOrganization(w.admin) : w.admin, ...(this.headers ? { headers: this.headers } : {}) })
  }
}

/** The code of any error as everyone may read it (a run's step, a tool result). */
export const publicErrorCode = (e: unknown): string | undefined => (e instanceof ProviderError ? e.toJSON().error.code : (e as { code?: string } | null)?.code)

type Reader = Pick<Access, 'principal'> | Principal | null | undefined
/** May this caller change the server's AI settings (instance admins, themselves or through their own credential)? */
export function changesAiSettings(who: Reader): boolean {
  const p = who && 'principal' in who ? who.principal : who
  return !!p && isSuperadmin(p)
}
/** The error as `who` may read it. Anything that is not a provider error comes back unchanged. */
export const providerErrorFor = <E>(e: E, who: Reader): E | SepareError => (e instanceof ProviderError && changesAiSettings(who) ? e.forAdmin() : e)
/** The code, message and hint of a failed model call for one reader (clientError for every other error: no SQL, paths or raw messages). */
export const callErrorFor = (e: unknown, who: Reader, where: string): { code: string; message: string; hint?: string } => {
  const { code, message, hint } = clientError(providerErrorFor(e, who), where)
  return { code, message, ...(hint ? { hint } : {}) }
}

/** A stored error (a chat message) for a reader who may not change the AI settings: a cause about the server's account reads as SETUP. */
export function storedErrorFor<E extends { code: string; message: string; hint?: string }>(e: E, who: Reader): E | typeof SETUP {
  return Object.hasOwn(WORDS, e.code) && WORDS[e.code as ProviderErrorCode].setup && !changesAiSettings(who) ? (e.hint?.includes(ORGANIZATION_AI) || e.hint?.includes('of the organization') ? ORGANIZATION_SETUP : SETUP) : e
}

/** The codes only instance admins read; in the project's AI log everyone else reads SETUP (src/ai/log.ts `causes: false`). */
export const SETUP_CAUSES: readonly string[] = Object.entries(WORDS).filter(([, w]) => w.setup).map(([code]) => code)
export const SETUP_ERROR: Readonly<typeof SETUP> = SETUP
export const ORGANIZATION_SETUP_ERROR: Readonly<typeof SETUP> = ORGANIZATION_SETUP

/** The fields of an AI log row for a failed call: the cause, its plain words and the HTTP status. */
export function callErrorLog(e: unknown): { errorCode: string; errorMessage: string } {
  const x = e as { code?: unknown; message?: unknown } | null
  const f = providerFacts(e)
  const message = e instanceof ProviderError ? e.forAdmin().message : String(x?.message ?? e)
  const after = f.attempts.length ? `after ${f.attempts.length} fallback${f.attempts.length === 1 ? '' : 's'}` : ''
  const notes = [f.status ? `HTTP ${f.status}` : '', after].filter(Boolean).join(', ')
  return { errorCode: typeof x?.code === 'string' && x.code ? x.code : 'error', errorMessage: `${message}${notes ? ` (${notes})` : ''}` }
}
/** The error of a failed call in the log's stored response; `answer` is shown to instance admins only (src/ai/log.ts). */
export function callErrorBody(e: unknown): Record<string, unknown> {
  const { errorCode: code, errorMessage: message } = callErrorLog(e)
  const f = providerFacts(e)
  const details = e instanceof ProviderError ? undefined : (e as { details?: unknown } | null)?.details
  return { code, message, ...(details !== undefined && details !== null ? { details } : {}), ...(f.attempts.length ? { attempts: f.attempts } : {}), ...(f.answer ? { answer: f.answer } : {}) }
}

// ------------------------------------------------------------------------------------------------ reading the provider's answer
/** The words of a provider's error body: `{ error: { message } }`, `{ message }`, `{ detail }`, a string. */
function wordsOf(body: unknown): string {
  if (typeof body === 'string') return body
  if (!body || typeof body !== 'object') return ''
  const b = body as Record<string, unknown>
  for (const k of ['error', 'message', 'detail']) { const w = wordsOf(b[k]); if (w) return w }
  return ''
}
/** Every `type`, `code` and `status` of the body and its error, in one lower-case string. */
function kindsOf(body: unknown): string {
  if (!body || typeof body !== 'object') return ''
  const b = body as Record<string, unknown>
  return [b.type, b.code, b.status, kindsOf(b.error)].filter((x) => typeof x === 'string' || typeof x === 'number').join(' ').toLowerCase()
}
const KEYS = /\b(?:sk|pk|rk|key|gsk|xai|AIza)[-_]?[A-Za-z0-9*_-]{8,}/g
const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+|\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b|\[[0-9a-f:]{3,}\](?::\d+)?|(?:^|(?<=[\s(]))[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){3,7}(?::\d+)?(?=$|[\s)])|\b(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+):\d+\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:internal|local|lan|corp|intranet)\b/gi
const MAX_ANSWER = 200
function line(answer: unknown): string | null {
  const s = redactText(wordsOf(answer)).replace(ADDRESS, '[address]').replace(KEYS, '[redacted]').replace(/\s+/g, ' ').trim()
  return s ? s.length > MAX_ANSWER ? `${s.slice(0, MAX_ANSWER - 1)}…` : s : null
}

const NO_CREDIT = /insufficient_quota|billing|credit balance|insufficient (?:credits?|funds|balance)|(?:out of|no|not enough|more) credits?\b|exceeded your current quota|key limit exceeded|payment required/
const NO_MODEL = /model_not_found|no such model|(?:unknown|invalid) model|model[^.]{0,120}?(?:not found|does ?n[o']t exist|not exist|is not valid)|not a valid model/

/** The provider answered with an error: `status` of the response (null: an error inside an answer or a stream), its parsed body. */
export function providerAnswerError(status: number | null, body: unknown): ProviderError {
  const words = wordsOf(body), kinds = kindsOf(body)
  const text = `${kinds} ${words.toLowerCase()}`
  // An error inside an answer or a stream names its status in the body (OpenRouter: error.code 402).
  const http = status ?? (Number(/\b([45]\d\d)\b/.exec(kinds)?.[1]) || null)
  const as = (code: ProviderErrorCode, message?: string) => new ProviderError(code, { status: http, answer: body, message })
  if (http === 402 || NO_CREDIT.test(text)) return as('agent_provider_no_credit')
  if (http === 401 || http === 403 || /authentication_error|permission_error|invalid_api_key/.test(kinds)) return as('agent_provider_auth')
  if (http === 404 || (http !== null && http < 500 && http !== 429 && NO_MODEL.test(text)) || /model_not_found/.test(kinds)) return as('agent_provider_model_unknown')
  if (http === 429 || http === 529 || /rate_limit|overloaded/.test(kinds)) return as('agent_provider_rate_limited')
  if (http === 408 || http === 504 || /timeout/.test(kinds)) return as('agent_provider_timeout')
  if (http !== null && http >= 400 && http < 500) return as('agent_provider_error', 'The AI provider did not accept this request')
  return as('agent_provider_error')
}

/** The connection failed or broke off (no answer, a timeout, an answer that is not JSON); a request the caller cancelled stays that. `hide` takes the call's credentials out of what fetch says. */
export function providerConnectionError(e: unknown, hide: (s: string) => string = (s) => s): SepareError {
  const x = e as { name?: unknown; message?: unknown; code?: unknown; cause?: { code?: unknown; message?: unknown } } | null
  if (e instanceof ProviderError || (e instanceof SepareError && e.code === 'client_closed')) return e
  if (x?.name === 'AbortError') return new SepareError(499, 'client_closed', 'The request was cancelled')
  const codes = `${String(x?.code ?? '')} ${String(x?.cause?.code ?? '')}`
  if (x?.name === 'TimeoutError' || /TIMEOUT|ETIMEDOUT/.test(codes)) return new ProviderError('agent_provider_timeout', { answer: String(x?.message ?? '') })
  if (x?.name === 'SyntaxError') return new ProviderError('agent_provider_error', { answer: 'The answer is not JSON (check the base URL)' })
  return new ProviderError('agent_provider_unreachable', { answer: hide([x?.message, x?.cause?.message].filter(Boolean).join(': ')) })
}
/** What a model call threw, as a Separe error: anything a provider did not word itself is a failure of the provider. */
export const modelCallError = (e: unknown): SepareError => (e instanceof SepareError ? e
  : (e as { name?: unknown } | null)?.name === 'AbortError' ? providerConnectionError(e) : new ProviderError('agent_provider_error', { answer: (e as { message?: unknown } | null)?.message }))

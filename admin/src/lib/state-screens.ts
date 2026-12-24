// TES-808: the Studio's error and state screens in words. Which state an error is (the server is down, a 5xx, not
// found, no access, offline, a crash, an unknown address), what each one says, the support details a person copies, and
// the backoff of the automatic retry. Pure, no imports: components/app/StateScreen.tsx draws it, and
// test/state-screens.test.ts tests it.

/** The parts of an error the state screens read (an ApiError from lib/api.ts, or any thrown value). */
export interface ErrorLike { status?: number; code?: string; message?: string; hint?: string; requestId?: string; name?: string; stack?: string }

export type StateKind =
  | 'offline' // the browser says it has no network
  | 'unreachable' // no answer from the server (status 0: down, restarting, a proxy in the way)
  | 'server' // the server answered with a 5xx
  | 'not_found' // 404
  | 'no_access' // 403
  | 'outdated' // a piece of the Studio failed to download (usually a new version was deployed)
  | 'crash' // the Studio itself broke while drawing a screen
  | 'unknown_address' // no screen at this address
  | 'error' // any other answer (4xx with the server's own message)

const asError = (e: unknown): ErrorLike => (e && typeof e === 'object' ? e as ErrorLike : { message: e == null ? undefined : String(e) })

/** A dynamic import that failed: after a deploy, the old chunk names are gone. Browsers word it differently. */
export function isChunkLoadError(e: unknown): boolean {
  const m = asError(e).message ?? ''
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError/i.test(m)
}

/** The state an error puts a screen in. `online` is navigator.onLine (false: the browser knows it is offline). */
export function stateKind(error: unknown, online = true): StateKind {
  const e = asError(error)
  const status = typeof e.status === 'number' ? e.status : undefined
  if (status === undefined) return isChunkLoadError(error) ? (online ? 'outdated' : 'offline') : 'crash'
  if (status === 0) return online ? 'unreachable' : 'offline'
  if (status >= 500) return 'server'
  if (status === 404) return 'not_found'
  if (status === 403) return 'no_access'
  return 'error'
}

/** States worth retrying by themselves: the server or the network may come back without anyone doing anything. */
export const retriesItself = (kind: StateKind) => kind === 'offline' || kind === 'unreachable' || kind === 'server'

/** Red is for something that broke; the other states are information, in neutral grey. */
export const stateTone = (kind: StateKind): 'danger' | 'neutral' => (kind === 'server' || kind === 'crash' || kind === 'error' ? 'danger' : 'neutral')

/** What the state is about, for its words: a whole project, or a screen inside the Studio. */
export type StateSubject = { kind: 'project'; id: string } | { kind: 'screen' }

export interface StateCopy { title: string; description: string }

/** 5xx answers that are no fault of the whole server, in words of their own. */
export const SERVER_WORDS: Record<string, StateCopy | undefined> = {
  analytics_unavailable: { title: 'The analytics database does not answer', description: 'The content is not affected, and requests are still counted. A server admin sees the reason in Server admin › Database & storage.' },
}

/** The title and the one sentence of a full-page state. */
export function stateCopy(kind: StateKind, subject: StateSubject = { kind: 'screen' }, error?: unknown): StateCopy {
  const project = subject.kind === 'project'
  switch (kind) {
    case 'offline': return { title: 'You are offline', description: 'Check your internet connection. The Studio tries again by itself when you are back online.' }
    case 'unreachable': return { title: 'Cannot reach the server', description: `The Separe server did not answer${project ? ' while opening this project' : ''}. It may be restarting. The Studio keeps trying; you can also try now.` }
    case 'server': return SERVER_WORDS[asError(error).code ?? ''] ?? { title: 'The server ran into a problem', description: `Separe answered with an error${project ? ' while opening this project' : ''}. Try again in a moment. If it keeps happening, copy the details for your administrator.` }
    case 'not_found': return project
      ? { title: 'Project not found', description: `There is no project “${subject.id}” on this server, or you have no access to it. Check the address, or ask an admin of the project to add you.` }
      : { title: 'Not found', description: 'It may have been deleted, or the link is outdated.' }
    case 'no_access': return { title: 'You do not have access', description: 'Your role does not allow this. Ask an admin of the project for access.' }
    case 'outdated': return { title: 'The Studio was updated', description: 'A newer version of the Studio is on the server. Reload the page to use it; your saved work is kept.' }
    case 'crash': return { title: 'This screen stopped working', description: 'Something in the Studio broke while showing it. Reload the screen, or go back. If it happens again, copy the details when you report it.' }
    case 'unknown_address': return { title: 'Page not found', description: 'There is nothing at this address in the Studio. The link may be outdated or mistyped.' }
    default: {
      const e = asError(error)
      return { title: e.message || 'Something went wrong', description: e.hint || 'Try again. If it keeps happening, copy the details for your administrator.' }
    }
  }
}

/** TES-809: what a failed action (a save, a run, a delete, a test send) says, in ActionError. */
export interface ActionWords { message: string; description?: string; code?: string }

/**
 * The words of a failed action: the server's own message, its code (shown muted; the generic `error` and `network` are
 * left out) and what to do (the hint, or the first problems of a validation error when the caller passes describeError's
 * text as `described`). A network failure and a bare 5xx say the shared words of their state instead.
 */
export function actionWords(error: unknown, online = true, described?: { title: string; description?: string }): ActionWords {
  const e = asError(error)
  const kind = stateKind(error, online)
  const code = e.code && e.code !== 'error' && e.code !== 'network' ? e.code : undefined
  if (kind === 'offline') return { message: 'You are offline', description: 'Check your internet connection, then try again.' }
  if (kind === 'unreachable') return { message: 'Cannot reach the server', description: 'The Separe server did not answer. It may be restarting; try again in a moment.' }
  const message = described?.title || e.message || 'Something went wrong'
  if (kind === 'server' && /^Request failed|^Internal Server Error$/i.test(message)) {
    const c = stateCopy('server')
    return { message: c.title, description: c.description, code }
  }
  return { message, description: described?.description || e.hint || undefined, code }
}

export interface DetailContext { address?: string; time?: Date; version?: string }

/** The support details of an error, as label and value rows (the rows without a value are left out). */
export function errorDetailRows(error: unknown, ctx: DetailContext = {}): [string, string][] {
  const e = asError(error)
  const status = typeof e.status === 'number' ? (e.status === 0 ? 'No answer' : String(e.status)) : undefined
  const rows: [string, string | undefined][] = [
    ['Error', e.code && e.code !== 'error' ? e.code : e.name && e.name !== 'Error' ? e.name : undefined],
    ['Status', status],
    ['Message', e.message],
    ['Request id', e.requestId],
    ['Address', ctx.address],
    ['Time', ctx.time?.toISOString()],
    ['Studio', ctx.version],
  ]
  return rows.filter((r): r is [string, string] => !!r[1])
}

/** The text "Copy details" puts on the clipboard: one row per line, plus the first lines of a crash's stack. */
export function errorDetailsText(error: unknown, ctx: DetailContext = {}): string {
  const lines = errorDetailRows(error, ctx).map(([k, v]) => `${k}: ${v}`)
  const e = asError(error)
  if (typeof e.status !== 'number' && e.stack) lines.push('', ...e.stack.split('\n').slice(0, 8).map((l) => l.trimEnd()))
  return lines.join('\n')
}

/** Seconds to wait before automatic retry number `attempt` (0-based): 5, 10, 20, 40, then every 60. */
export const retryDelayMs = (attempt: number) => Math.min(5_000 * 2 ** Math.max(0, attempt), 60_000)
/** The automatic retry gives up after this many attempts (about ten minutes); Try again keeps working. */
export const MAX_AUTO_RETRIES = 12

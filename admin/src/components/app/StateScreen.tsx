// TES-808: one design for the Studio's error and state screens.
//   - StatePanel: the state itself. A quiet icon tile, a title, one sentence, the actions (the main one last) and, for
//     errors, a Details disclosure with Copy details. Sizes: `page` (a whole screen, its heading takes the focus),
//     `default` (a screen area: a list, a tab, a pane) and `compact` (a card, a dialog, a sheet, a field).
//   - ErrorState: the universal in-screen "this could not load": the error in words (lib/state-screens.ts), Try again with
//     a loading state, a quiet automatic retry while the server or the network is away, and the details.
//   - FullPageState: a whole-Studio state: in the sign-in frame (AuthFrame) outside the app shell, centred in the
//     content area inside it. RouteErrorBoundary, NotFoundScreen and ProjectLoadError use it.
//   - FullPageLoading: the Studio loading (the faded mark, "Loading" and a spinner that shows after 300 ms).
//   - TES-809: ActionError (a save, a run, a delete or a test send that failed, compact), ConnectionBar and WaitingNote
//     (no connection), SectionNotFound (an unknown section of Settings, Server admin or Organization settings).
// Red is only the small icon of something that broke, never a block. Words and the error mapping: lib/state-screens.ts.
import { Component, useEffect, useId, useRef, useState, useSyncExternalStore, type ErrorInfo, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Bug, Building2, ChevronRight, CircleAlert, CloudOff, Compass, Copy, Loader2, Lock, RefreshCw, RotateCw, SearchX, ServerCrash, WifiOff, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { AuthCard, AuthFrame } from '@/components/app/AuthFrame'
import { Pictogram } from '@/components/app/Brand'
import { describeError } from '@/lib/api'
import { connectionCopy, connectionStore, reportAnswer, type Connection } from '@/lib/connection'
import { useOptionalProject } from '@/lib/project'
import { STUDIO_CLIENT } from '@/lib/requestTags'
import { MAX_AUTO_RETRIES, actionWords, errorDetailRows, errorDetailsText, retriesItself, retryDelayMs, SERVER_WORDS, stateCopy, stateKind, stateTone, type StateKind, type StateSubject } from '@/lib/state-screens'
import { goToSso, ssoRequired } from '@/lib/sso'
import { cn } from '@/lib/utils'

/** Copies text with a toast either way (the failure says to copy by hand); true when it worked. */
export async function copy(text: string, label = 'Copied to clipboard'): Promise<boolean> {
  let ok = false
  try { await navigator.clipboard.writeText(text); ok = true } catch {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select()
    try { ok = document.execCommand('copy') } catch { /* unavailable */ }
    ta.remove()
  }
  if (ok) toast.success(label)
  else toast.error('Could not copy', { description: 'Select the text and copy it by hand.' })
  return ok
}

export const STATE_ICONS: Record<StateKind, LucideIcon> = {
  offline: WifiOff, unreachable: CloudOff, server: ServerCrash, not_found: SearchX, no_access: Lock, outdated: RefreshCw,
  crash: Bug, unknown_address: Compass, error: CircleAlert,
}

// ------------------------------------------------------------------------------------------------------- online state
const onlineStore = {
  subscribe: (fn: () => void) => { addEventListener('online', fn); addEventListener('offline', fn); return () => { removeEventListener('online', fn); removeEventListener('offline', fn) } },
  get: () => (typeof navigator === 'undefined' ? true : navigator.onLine),
}
/** navigator.onLine, kept current. */
export const useOnline = () => useSyncExternalStore(onlineStore.subscribe, onlineStore.get, () => true)

/**
 * A light automatic retry while the server or the network is away: after 5, 10, 20, 40 s and then every minute (at most
 * MAX_AUTO_RETRIES times), only while the page is visible, and at once when the browser comes back online.
 * Returns when the next try is due (ms since the epoch), or null.
 */
export function useAutoRetry(enabled: boolean, retry: (() => unknown) | undefined): number | null {
  const ref = useRef(retry)
  ref.current = retry
  const [attempt, setAttempt] = useState(0)
  const [due, setDue] = useState<number | null>(null)
  useEffect(() => {
    if (!enabled || !ref.current || attempt >= MAX_AUTO_RETRIES) { setDue(null); return }
    let done = false
    const fire = async () => {
      if (done) return
      if (document.visibilityState !== 'visible') return // the visibilitychange listener fires it later
      done = true
      setDue(null)
      try { await ref.current?.() } catch { /* the screen shows the new error */ }
      setAttempt((a) => a + 1)
    }
    const wait = retryDelayMs(attempt)
    setDue(Date.now() + wait)
    let elapsed = false
    const timer = setTimeout(() => { elapsed = true; void fire() }, wait)
    const onVisible = () => { if (elapsed) void fire() }
    const onOnline = () => void fire()
    document.addEventListener('visibilitychange', onVisible)
    addEventListener('online', onOnline)
    return () => { done = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); removeEventListener('online', onOnline) }
  }, [enabled, attempt])
  return due
}

/** Seconds until `due`, ticking once a second (null when nothing is due). */
function useCountdown(due: number | null) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!due) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [due])
  return due ? Math.max(0, Math.ceil((due - now) / 1000)) : null
}

// ------------------------------------------------------------------------------------------------------- pieces
/** Try again with a loading state: spins until the retry's promise settles (at least a moment, for a void retry). */
export function RetryButton({ onRetry, label = 'Try again', size = 'sm', variant = 'outline', className }: {
  onRetry: () => unknown; label?: string; size?: 'xs' | 'sm' | 'default'; variant?: 'outline' | 'default' | 'ghost'; className?: string
}) {
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  const run = async () => {
    setBusy(true)
    const started = Date.now()
    try { await onRetry() } catch { /* the screen shows the error */ }
    const rest = 600 - (Date.now() - started)
    if (rest > 0) await new Promise((r) => setTimeout(r, rest))
    if (alive.current) setBusy(false)
  }
  return (
    <Button type="button" size={size} variant={variant} className={className} onClick={() => void run()} disabled={busy} aria-busy={busy || undefined} data-testid="state-retry">
      {busy ? <Loader2 className="animate-spin" aria-hidden /> : <RotateCw aria-hidden />}{busy ? 'Trying…' : label}
    </Button>
  )
}

/**
 * The support details of an error: a disclosure with the error code, status, request id, address, time and version.
 * `after`: buttons on the same row, after the Details toggle (ActionError's Try again).
 */
export function ErrorDetails({ error, className, align = 'center', after }: { error: unknown; className?: string; align?: 'center' | 'start'; after?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ctx = () => ({ address: location.pathname + location.search, time: new Date(), version: STUDIO_CLIENT })
  const [snapshot] = useState(ctx) // the time of the failure, not of opening the disclosure
  const rows = errorDetailRows(error, snapshot)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className={cn('w-full', className)} data-testid="state-details">
      <div className={cn('flex flex-wrap items-center gap-1.5', align === 'center' ? 'justify-center' : 'justify-start')}>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="xs" className="text-muted-foreground">
            <ChevronRight className={cn('transition-transform', open && 'rotate-90')} aria-hidden />Details
          </Button>
        </CollapsibleTrigger>
        {after}
      </div>
      <CollapsibleContent>
        <div className="mt-2 rounded-lg border bg-muted/40 p-3 text-left">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="font-mono break-words [overflow-wrap:anywhere]" data-detail={k}>{v}</dd></div>)}
          </dl>
          <Button type="button" variant="outline" size="xs" className="mt-3" onClick={() => void copy(errorDetailsText(error, snapshot), 'Details copied')} data-testid="state-copy-details"><Copy aria-hidden />Copy details</Button>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** The quiet icon tile of a state (red only for something that broke). */
export function StateIcon({ icon: Icon, tone, size }: { icon: LucideIcon; tone: 'danger' | 'neutral'; size: 'page' | 'default' | 'compact' }) {
  return (
    <div aria-hidden data-tone={tone} data-calm-keep className={cn('flex shrink-0 items-center justify-center border',
      size === 'page' ? 'size-12 rounded-xl [&_svg]:size-6' : size === 'default' ? 'size-10 rounded-xl [&_svg]:size-5' : 'size-8 rounded-lg [&_svg]:size-4',
      tone === 'danger' ? 'border-destructive/20 bg-destructive/[0.07] text-destructive' : 'bg-muted/50 text-muted-foreground')}>
      <Icon />
    </div>
  )
}

export interface StatePanelProps {
  icon: LucideIcon
  tone?: 'danger' | 'neutral'
  title: ReactNode
  description?: ReactNode
  /** Buttons and links; the main action last. */
  actions?: ReactNode
  /** An error: adds the Details disclosure. */
  details?: unknown
  /** A line under the actions (the automatic retry's countdown). */
  note?: ReactNode
  size?: 'page' | 'default' | 'compact'
  /** `default` and `compact`: a bordered surface (default), or none in a pane that is already a surface. */
  framed?: boolean
  /** `page`: the heading level (1) and the focus on mount. */
  focus?: boolean
  role?: 'alert' | 'status'
  className?: string
  'data-testid'?: string
  'data-state'?: string
}

/** The one state layout of the Studio (see the file comment). */
export function StatePanel({ icon, tone = 'neutral', title, description, actions, details, note, size = 'default', framed = true, focus, role, className, ...data }: StatePanelProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  useEffect(() => { if (focus) headingRef.current?.focus({ preventScroll: true }) }, [focus])
  if (size === 'compact') {
    return (
      <div role={role} aria-labelledby={titleId} data-testid={data['data-testid'] ?? 'state-panel'} data-state={data['data-state']} data-size="compact"
        className={cn('flex min-w-0 items-start gap-3 text-sm', framed && 'rounded-lg border bg-card p-3', className)}>
        <StateIcon icon={icon} tone={tone} size="compact" />
        <div className="min-w-0 flex-1 space-y-0.5 pt-0.5">
          <p id={titleId} className="font-medium [overflow-wrap:anywhere]">{title}</p>
          {description && <div className="text-muted-foreground [overflow-wrap:anywhere]">{description}</div>}
          {(actions || details !== undefined) && <div className="flex flex-wrap items-center gap-1.5 pt-1.5">{actions}</div>}
          {details !== undefined && <ErrorDetails error={details} align="start" className="-ml-2 pt-0.5" />}
          {note && <p className="pt-1 text-xs text-muted-foreground">{note}</p>}
        </div>
      </div>
    )
  }
  const page = size === 'page'
  const H = page ? 'h1' : 'p'
  return (
    <div role={role} aria-labelledby={titleId} data-testid={data['data-testid'] ?? 'state-panel'} data-state={data['data-state']} data-size={size}
      className={cn('flex min-w-0 flex-col items-center text-center', page ? 'px-2 py-2' : 'px-6 py-10', !page && framed && 'rounded-xl border bg-card', className)}>
      <StateIcon icon={icon} tone={tone} size={size} />
      <H id={titleId} ref={page ? headingRef : undefined} tabIndex={page ? -1 : undefined}
        className={cn('text-balance [overflow-wrap:anywhere] outline-none', page ? 'mt-5 text-xl leading-snug font-semibold tracking-tight' : 'mt-4 text-base font-semibold')}>{title}</H>
      {description && <div className={cn('mt-1.5 max-w-md text-sm text-pretty text-muted-foreground [overflow-wrap:anywhere]')}>{description}</div>}
      {actions && <div className={cn('flex flex-wrap items-center justify-center gap-2', page ? 'mt-6' : 'mt-5')}>{actions}</div>}
      {note && <p className="mt-3 text-xs text-muted-foreground" aria-live="off" data-testid="state-note">{note}</p>}
      {details !== undefined && <ErrorDetails error={details} className={cn('max-w-md', page ? 'mt-4' : 'mt-3')} />}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------------- ErrorState
/**
 * A screen, a list, a panel or a card that could not load: the error in words, Try again with a loading state, a quiet
 * automatic retry while the server or the network is away, and the details. `title` replaces the title (the error's
 * own message then says why); `size="compact"` for cards, dialogs, sheets and fields. role="alert": it replaces content.
 */
export function ErrorState({ error, onRetry, className, title, description, size = 'default', framed, action }: {
  error: unknown; onRetry?: () => unknown; className?: string; title?: ReactNode
  /** replaces the sentence under the title (what still works, what to do instead) */ description?: ReactNode
  size?: 'default' | 'compact'; framed?: boolean
  /** an extra action before Try again */ action?: ReactNode
}) {
  const online = useOnline()
  const kind = stateKind(error, online)
  const api = (error as { status?: unknown })?.status !== undefined
  const d = describeError(error)
  // The server's own words, except for a network failure or a 5xx, which are said the same way everywhere.
  const generic = kind === 'offline' || kind === 'unreachable' || kind === 'server'
  const copyText = stateCopy(kind, undefined, error)
  const shownTitle = title ?? (generic ? copyText.title : d.title)
  const shownDescription = title ? (generic ? copyText.description : [d.title, d.description].filter(Boolean).join(' ')) : generic ? (kind === 'server' && d.title && !SERVER_WORDS[(error as { code?: string }).code ?? ''] && !/^Request failed|^Internal Server Error$/i.test(d.title) ? d.title : copyText.description) : d.description
  const sso = ssoRequired(error) // TES-582: the organization opens with its provider: the way there instead of Try again
  useAutoRetry(!!onRetry && retriesItself(kind), onRetry)
  return (
    <StatePanel role="alert" size={size} framed={framed} className={className} data-testid="error-state" data-state={kind}
      icon={STATE_ICONS[api || kind !== 'crash' ? kind : 'error']} tone={stateTone(kind)} title={sso ? ssoWords(sso.organization).title : shownTitle} description={sso ? ssoWords(sso.organization).description : description ?? shownDescription}
      actions={sso ? <SsoContinue {...sso} size={size === 'compact' ? 'xs' : 'sm'} /> : (onRetry || action) && <>{action}{onRetry && <RetryButton onRetry={onRetry} size={size === 'compact' ? 'xs' : 'sm'} />}</>}
      details={error} />
  )
}

const ssoWords = (organization: string) => ({ title: `${organization} opens with single sign-on`, description: 'Sign in with your work account to open it. You come back to this page.' })
/** TES-582: to the organization's provider and back to this page. */
export function SsoContinue({ start, size = 'sm' }: { start: string; organization?: string; size?: 'xs' | 'sm' | 'default' }) {
  const loc = useLocation()
  return <Button size={size} onClick={() => goToSso(start, { returnTo: loc.pathname + loc.search })} data-testid="sso-continue"><Building2 />Continue with single sign-on</Button>
}

// ------------------------------------------------------------------------------------------------------- ActionError
/**
 * TES-809: an action that failed (a save, a run, a delete, a test send), in one compact style next to the control that
 * ran it: the server's own message with its code muted, the hint or the first problems, Details with Copy, and Try again
 * when the caller passes `onRetry`. Red is only the icon. `title` names what failed ("Could not save the form"); the
 * server's message then goes under it. `children`: more lines under the message (a list of problems, with
 * `listIssues={false}` so the first ones are not said twice). `framed={false}`
 * inside a row or a panel that is already a surface. A plain string (the Studio's own check) has no Details. Keep what
 * was typed: the caller shows this, it never resets a form.
 */
export function ActionError({ error, title, onRetry, retryLabel = 'Try again', framed = true, listIssues = true, className, children, ...data }: {
  error: unknown; title?: ReactNode; onRetry?: () => unknown; retryLabel?: string; framed?: boolean; className?: string; children?: ReactNode
  /** false: the caller lists the error's problems itself (as children or at the fields); only the hint is said */ listIssues?: boolean
  /** data-testid (default `action-error`) and any other data attribute the caller's tests read */
  [data: `data-${string}`]: string | undefined
}) {
  const online = useOnline()
  const words = actionWords(error, online, typeof error === 'string' || !listIssues ? undefined : describeError(error))
  const code = words.code && <code className="ml-1.5 font-mono text-xs font-normal text-muted-foreground" data-testid="action-error-code">{words.code}</code>
  return (
    <div role="alert" data-code={words.code} {...data} data-testid={data['data-testid'] ?? 'action-error'} data-action-error=""
      className={cn('flex min-w-0 items-start gap-2.5 text-left text-sm', framed && 'rounded-lg border bg-card px-3 py-2.5', className)}>
      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-medium [overflow-wrap:anywhere]">{title ?? words.message}{!title && code}</p>
        {title && <p className="[overflow-wrap:anywhere]">{words.message}{code}</p>}
        {words.description && <p className="text-muted-foreground [overflow-wrap:anywhere]">{words.description}</p>}
        {children}
        {typeof error === 'string' // the Studio's own words (a check in the browser): nothing for support to copy
          ? onRetry && <div className="pt-1"><RetryButton onRetry={onRetry} label={retryLabel} size="xs" variant="outline" /></div>
          : <ErrorDetails error={error} align="start" className="-ml-2 pt-0.5" after={onRetry && <RetryButton onRetry={onRetry} label={retryLabel} size="xs" variant="outline" />} />}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------------- connection
/** TES-809: the connection: online, offline (the browser says so) or unreachable (requests get no answer). */
export const useConnection = () => useSyncExternalStore(connectionStore.subscribe, connectionStore.get, connectionStore.server)

/**
 * TES-809: one quiet bar at the top of the content area while the Studio has no connection. Lists keep their placeholders
 * (frozen, with "Waiting for the connection"), and TanStack Query holds changes until the browser is back online. When
 * the connection returns, the bar goes and every open screen refreshes its data. Unreachable (the browser is online but
 * requests get no answer) is said after a moment, and the server is asked again with the automatic retry's backoff.
 * The live region stays mounted so that screen readers announce the bar when it appears.
 */
export function ConnectionBar({ className }: { className?: string }) {
  const connection = useConnection()
  const qc = useQueryClient()
  // A failed request while the browser is online may be a single blip (a page unload, a proxy restart): wait a moment.
  const [shown, setShown] = useState<Connection>('online')
  useEffect(() => {
    if (connection !== 'unreachable') { setShown(connection); return }
    const t = setTimeout(() => setShown('unreachable'), 1500)
    return () => clearTimeout(t)
  }, [connection])
  // Back: refresh what the screens show (queries that waited are refetched anyway; this also renews the stale ones).
  const was = useRef(connection)
  useEffect(() => {
    if (was.current !== 'online' && connection === 'online') void qc.invalidateQueries()
    was.current = connection
  }, [connection, qc])
  // Unreachable: ask the server (any answer means it is back), after 5, 10, 20, 40 s and then every minute.
  useAutoRetry(connection === 'unreachable', () => fetch('/healthz', { cache: 'no-store' }).then(() => reportAnswer(true), () => undefined))
  useEffect(() => {
    const root = document.documentElement
    if (shown === 'online') delete root.dataset.connection
    else root.dataset.connection = shown
    return () => { delete root.dataset.connection }
  }, [shown])
  const words = shown === 'online' ? null : connectionCopy(shown)
  return (
    <div role="status" data-testid="connection-status" className={className}>
      {words && (
        <div data-testid="connection-bar" data-state={shown} className="flex items-center gap-2.5 border-b bg-muted px-4 py-1.5 text-sm">
          {shown === 'offline' ? <WifiOff className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : <CloudOff className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
          <span className="min-w-0 flex-1"><span className="font-medium">{words.title}</span> <span className="text-muted-foreground">{words.description}</span></span>
        </div>
      )}
    </div>
  )
}

/** TES-809: a placeholder's line while the Studio has no connection ("Waiting for the connection"); nothing otherwise. */
export function WaitingNote({ className }: { className?: string }) {
  const connection = useConnection()
  if (connection === 'online') return null
  return (
    <p className={cn('flex items-center gap-1.5 text-xs text-muted-foreground', className)} data-testid="waiting-for-connection">
      <WifiOff className="size-3.5 shrink-0" aria-hidden />Waiting for the connection
    </p>
  )
}

// ------------------------------------------------------------------------------------------------------- full page
/**
 * A whole-Studio state. Outside the app shell it sits in the sign-in frame (the brand bar, one card in the middle); inside
 * the shell it is centred in the content area. The heading takes the focus.
 */
export function FullPageState({ shell, ...panel }: StatePanelProps & { shell?: boolean }) {
  const inner = <StatePanel {...panel} size="page" focus framed={false} />
  if (shell) return <div className="flex h-full min-h-[24rem] items-center justify-center overflow-y-auto px-4 py-10" data-testid="full-page-state" data-state={panel['data-state']}><div className="w-full max-w-lg">{inner}</div></div>
  return <AuthFrame><div data-testid="full-page-state" data-state={panel['data-state']}><AuthCard className="p-6 sm:p-8">{inner}</AuthCard></div></AuthFrame>
}

/** The project could not open: the server is down or failed, the project does not exist for this person, or offline. */
export function ProjectLoadError({ pid, error, paused, onRetry }: { pid: string; error: unknown; paused?: boolean; onRetry: () => unknown }) {
  const online = useOnline()
  const kind: StateKind = paused && !error ? 'offline' : stateKind(error, online)
  const subject: StateSubject = { kind: 'project', id: pid }
  const words = stateCopy(kind, subject, error)
  const sso = ssoRequired(error)
  const due = useAutoRetry(retriesItself(kind) && kind !== 'offline', onRetry) // offline: the queries resume by themselves when back online
  const seconds = useCountdown(due)
  const projects = <Button asChild variant={kind === 'not_found' || kind === 'no_access' ? 'default' : 'outline'} size="sm"><Link to="/projects">All projects</Link></Button>
  return (
    <FullPageState data-state={kind} icon={STATE_ICONS[kind]} tone={stateTone(kind)} title={sso ? ssoWords(sso.organization).title : words.title} description={sso ? ssoWords(sso.organization).description : words.description}
      actions={sso ? <>{projects}<SsoContinue {...sso} /></> : kind === 'not_found' || kind === 'no_access' ? projects : <>{projects}<RetryButton onRetry={onRetry} variant="default" /></>}
      note={kind === 'offline' ? 'Waiting for the connection…' : seconds !== null ? `Trying again in ${seconds} s` : undefined}
      details={kind === 'offline' ? undefined : error} />
  )
}

/**
 * TES-809: an unknown section inside Settings, Server admin or Organization settings: "Page not found" in the area's own
 * layout (its navigation stays), with Help and the way back to the area.
 */
export function SectionNotFound({ back }: { back: { to: string; label: string } }) {
  const p = useOptionalProject()
  const words = stateCopy('unknown_address')
  return (
    <StatePanel size="page" focus framed={false} className="py-16" data-testid="section-not-found" data-state="unknown_address"
      icon={STATE_ICONS.unknown_address} title={words.title} description={words.description}
      actions={<><Button asChild variant="outline" size="sm"><Link to={p ? p.to('help') : '/help'}>Help</Link></Button><Button asChild size="sm"><Link to={back.to}>{back.label}</Link></Button></>} />
  )
}

/** No screen at this address: inside a project (the dashboard and Help), or anywhere else in the Studio. */
export function NotFoundScreen() {
  const p = useOptionalProject()
  const words = stateCopy('unknown_address')
  const actions = p
    ? <><Button asChild variant="outline" size="sm"><Link to={p.to('help')}>Help</Link></Button><Button asChild size="sm"><Link to={p.to('dashboard')}>Go to the dashboard</Link></Button></>
    : <><Button asChild variant="outline" size="sm"><Link to="/help">Help</Link></Button><Button asChild size="sm"><Link to="/">Go to the Studio</Link></Button></>
  return <FullPageState shell={!!p} data-state="unknown_address" icon={STATE_ICONS.unknown_address} title={words.title} description={words.description} actions={actions} />
}

/**
 * The error boundary of a route: a crash in a screen shows a calm state (with Reload the screen and the way out) instead
 * of a blank Studio; a piece of the Studio that failed to download after an update says to reload the page. It resets
 * when the address changes. `shell`: inside the project's content area.
 */
export class RouteErrorBoundary extends Component<{ resetKey: string; shell?: boolean; children: ReactNode }, { error: unknown; key: string }> {
  state = { error: null as unknown, key: this.props.resetKey }
  static getDerivedStateFromError(error: unknown) { return { error } }
  static getDerivedStateFromProps(props: { resetKey: string }, state: { error: unknown; key: string }) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null
  }
  componentDidCatch(error: unknown, info: ErrorInfo) { console.error('[studio] a screen crashed', error, info.componentStack) }
  render() {
    if (this.state.error === null) return this.props.children
    return <CrashState error={this.state.error} shell={this.props.shell} onReset={() => this.setState({ error: null })} />
  }
}

function CrashState({ error, shell, onReset }: { error: unknown; shell?: boolean; onReset: () => void }) {
  const p = useOptionalProject()
  const online = useOnline()
  const kind = stateKind(error, online)
  const words = stateCopy(kind)
  const reload = kind === 'outdated'
  const way = p ? <Button asChild variant="outline" size="sm"><Link to={p.to('dashboard')}>Go to the dashboard</Link></Button>
    : <Button asChild variant="outline" size="sm"><Link to="/" onClick={onReset}>Go to the Studio</Link></Button>
  return (
    <FullPageState shell={shell} data-state={kind} icon={STATE_ICONS[kind]} tone={stateTone(kind)} title={words.title} description={words.description}
      actions={<>{way}{reload || kind === 'offline'
        ? <Button size="sm" onClick={() => location.reload()}><RefreshCw aria-hidden />Reload the page</Button>
        : <Button size="sm" onClick={onReset}><RotateCw aria-hidden />Reload the screen</Button>}</>}
      details={error} />
  )
}

/** Resets the boundary on every address change (a new screen gets a new chance). */
export function RouteBoundary({ shell, children }: { shell?: boolean; children: ReactNode }) {
  const loc = useLocation()
  return <RouteErrorBoundary resetKey={loc.pathname} shell={shell}>{children}</RouteErrorBoundary>
}

// ------------------------------------------------------------------------------------------------------- loading
/**
 * The Studio loading: the Separe mark, faded, and "Loading" with a small spinner, shown after 300 ms so a fast load does
 * not flash. With reduced motion the spinner is left out. `inline`: a screen loading inside the app shell (no mark).
 */
export function FullPageLoading({ inline: own, label = 'Loading the Studio' }: { inline?: boolean; label?: string }) {
  const inProject = !!useOptionalProject()
  const inline = own ?? inProject // a screen's code loading inside a project: no second mark
  const [shown, setShown] = useState(false)
  const waiting = useConnection() !== 'online' // TES-809: no connection, the load waits for it
  useEffect(() => { const t = setTimeout(() => setShown(true), 300); return () => clearTimeout(t) }, [])
  return (
    <div role="status" data-testid="studio-loading" data-shown={shown || undefined} data-waiting={waiting || undefined}
      className={cn('flex flex-col items-center justify-center gap-5 text-muted-foreground', inline ? 'h-full min-h-48' : 'min-h-svh')}>
      <span className="sr-only">{waiting ? 'Waiting for the connection' : label}</span>
      <div aria-hidden className={cn('flex flex-col items-center gap-5 transition-opacity duration-300 motion-reduce:transition-none', shown ? 'opacity-100' : 'opacity-0')}>
        {!inline && <Pictogram muted className="size-12 opacity-30" />}
        <span className="flex items-center gap-2 text-sm">{waiting ? <><WifiOff className="size-4" />Waiting for the connection</> : <><Loader2 className="size-4 animate-spin motion-reduce:hidden" />Loading</>}</span>
      </div>
    </div>
  )
}

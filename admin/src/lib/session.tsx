// TES-429: the end of a session, seen before the person clicks anything.
//
// - The server says when the session ends (GET /v1/auth/session: expiresAt, endsBy idle | max). The monitor checks it
//   again when the tab becomes visible or gets focus, and on a timer near the deadline.
// - While the person works, a heartbeat (POST /v1/auth/session) keeps the idle clock fresh; requests sent while they
//   are away are passive (lib/user-input.ts), so an unattended tab still reaches the idle timeout.
// - Two minutes before an idle timeout, a dialog offers "Stay signed in".
// - When the session ends (here, in another tab, or on any 401), edits that are not saved are kept on this device
//   (onSessionEnding handlers, e.g. the editor's autosave), every tab goes to the sign-in page, and the sign-in page
//   says why (signedOutNotice).
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from './api'
import { isIdle, onActivity } from './user-input'
import type { SessionView } from './types'
import { Button } from '@/components/ui/button'
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

/** Why this tab went to the sign-in page. `elsewhere`: signed out in another tab; `ended`: a 401 without a reason. */
export type SignedOutReason = 'idle' | 'max' | 'sso' | 'revoked' | 'elsewhere' | 'ended'
export interface SignedOutNotice {
  reason: SignedOutReason
  idleTimeoutMinutes?: number
  maxDays?: number
  /** Where to continue after signing in (this tab's page). */
  returnTo?: string
  /** Documents with unsaved edits kept on this device. */
  kept?: number
  at: number
}

/** The warning shows this long before an idle timeout. */
export const WARN_MS = 120_000

// ------------------------------------------------------------------------------------------------ the notice
const NOTICE_KEY = 'separe.signedOut'
/** Per tab (sessionStorage): what the sign-in page says, until the next sign-in. */
export const signedOutNotice = {
  get(): SignedOutNotice | null { try { const v = sessionStorage.getItem(NOTICE_KEY); return v ? JSON.parse(v) : null } catch { return null } },
  set(n: SignedOutNotice) { try { sessionStorage.setItem(NOTICE_KEY, JSON.stringify(n)) } catch { /* storage off */ } },
  clear() { try { sessionStorage.removeItem(NOTICE_KEY) } catch { /* storage off */ } },
}

/** The notice for a 401 (session_expired with details.reason idle | max, session_revoked, or a plain 401). */
export function noticeFromError(err: ApiError): SignedOutNotice {
  const d = (err.details ?? {}) as { reason?: string; idleTimeoutMinutes?: number; maxDays?: number }
  if (err.code === 'session_expired') {
    if (d.reason === 'sso') return { reason: 'sso', at: Date.now() } // TES-582
    return d.reason === 'max' ? { reason: 'max', maxDays: d.maxDays, at: Date.now() } : { reason: 'idle', idleTimeoutMinutes: d.idleTimeoutMinutes, at: Date.now() }
  }
  return { reason: err.code === 'session_revoked' ? 'revoked' : 'ended', at: Date.now() }
}

/** "12 hours", "30 minutes", "30 days". */
export function durationWords(minutes: number): string {
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  if (minutes >= 1440 && minutes % 1440 === 0) return unit(minutes / 1440, 'day')
  if (minutes >= 60 && minutes % 60 === 0) return unit(minutes / 60, 'hour')
  return unit(minutes, 'minute')
}

/** The sign-in page's explanation. */
export function noticeText(n: SignedOutNotice): { title: string; description: string } {
  const kept = n.kept ? ` Your unsaved changes in ${n.kept === 1 ? 'one document are' : `${n.kept} documents are`} kept on this device and come back when you open ${n.kept === 1 ? 'it' : 'them'}.` : ''
  switch (n.reason) {
    case 'idle': return { title: 'You were signed out', description: `You were signed out after ${n.idleTimeoutMinutes ? durationWords(n.idleTimeoutMinutes) : 'a while'} of inactivity. Sign in to continue.${kept}` }
    case 'max': return { title: 'Your session ended', description: `Sessions last at most ${n.maxDays ? durationWords(n.maxDays * 1440) : 'a set time'}. Sign in again to continue.${kept}` }
    case 'sso': return { title: 'Your organization asks you to sign in again', description: `Use single sign-on again to continue.${kept}` }
    case 'revoked': return { title: 'Your session was ended', description: `You were signed out on another device, by "Sign out everywhere", a password change or an administrator. Sign in to continue.${kept}` }
    case 'elsewhere': return { title: 'You signed out', description: `You signed out in another tab.${kept}` }
    default: return { title: 'Your session has ended', description: `Sign in to continue.${kept}` }
  }
}

// ------------------------------------------------------------------------------------------------ ending handlers
/**
 * Something with unsaved work: called before the tab leaves for the sign-in page. `alive`: the session still works
 * (a manual sign-out: save now); otherwise keep the work on this device. Returns how many documents it kept.
 */
export type SessionEndingHandler = (o: { alive: boolean }) => Promise<number | void> | number | void
const handlers = new Set<SessionEndingHandler>()
export function onSessionEnding(fn: SessionEndingHandler) { handlers.add(fn); return () => { handlers.delete(fn) } }
/** Run every handler (at most 3 seconds); returns how many documents were kept on this device. */
export async function runSessionEnding(alive: boolean): Promise<number> {
  const all = Promise.all([...handlers].map(async (h) => { try { return Number(await h({ alive })) || 0 } catch { return 0 } }))
  const timeout = new Promise<number[]>((r) => setTimeout(() => r([]), 3000))
  return (await Promise.race([all, timeout])).reduce((a, b) => a + b, 0)
}

// ------------------------------------------------------------------------------------------------ other tabs
export type SessionMessage = { type: 'signed-out'; notice: SignedOutNotice } | { type: 'signed-in' } | { type: 'extended' }
const CHANNEL = 'separe-session'
const STORAGE_EVENT_KEY = 'separe.sessionMessage'
let bc: BroadcastChannel | null | undefined
const getChannel = () => {
  if (bc === undefined) { try { bc = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null } catch { bc = null } }
  return bc
}
/** Tell the other tabs of this browser (BroadcastChannel; a storage event where it is missing). */
export function postSessionMessage(m: SessionMessage) {
  const ch = getChannel()
  if (ch) { ch.postMessage(m); return }
  try { localStorage.setItem(STORAGE_EVENT_KEY, JSON.stringify({ ...m, n: Math.random() })); localStorage.removeItem(STORAGE_EVENT_KEY) } catch { /* storage off */ }
}
export function onSessionMessage(fn: (m: SessionMessage) => void) {
  const ch = getChannel()
  if (ch) { const h = (e: MessageEvent) => fn(e.data as SessionMessage); ch.addEventListener('message', h); return () => ch.removeEventListener('message', h) }
  const h = (e: StorageEvent) => { if (e.key === STORAGE_EVENT_KEY && e.newValue) { try { fn(JSON.parse(e.newValue)) } catch { /* ignore */ } } }
  window.addEventListener('storage', h)
  return () => window.removeEventListener('storage', h)
}

// ------------------------------------------------------------------------------------------------ the monitor
const clockText = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
/** How often activity is reported while the person works: a twelfth of the idle window, 1 to 10 minutes. */
const beatEvery = (v: SessionView) => Math.min(600_000, Math.max(60_000, v.idleTimeoutMinutes * 60_000 / 12))
/** setTimeout cannot wait longer than ~24 days; long waits are re-checked every 6 hours. */
const MAX_WAIT = 6 * 3600e3

/**
 * Watches the signed-in session (mounted by AuthProvider while there is one). It never signs the tab out itself: an
 * ended session answers 401 and lib/api.ts reports it (onUnauthorized), which signs the tab out with the reason.
 * `onSignOut`: the dialog's Sign out button.
 */
export function SessionMonitor({ initial, onSignOut }: { initial: SessionView; onSignOut: () => void }) {
  const view = useRef(initial)
  const skew = useRef(Date.parse(initial.serverTime) - Date.now())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastBeat = useRef(Date.now())
  const busy = useRef(false)
  const [warning, setWarning] = useState<{ deadline: number; extendable: boolean } | null>(null)
  const warningRef = useRef(warning)
  warningRef.current = warning
  const [now, setNow] = useState(Date.now())

  const deadline = () => Date.parse(view.current.expiresAt) - skew.current
  const adopt = (v: SessionView) => { view.current = v; skew.current = Date.parse(v.serverTime) - Date.now() }

  const schedule = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    const left = deadline() - Date.now()
    const wait = Math.min(MAX_WAIT, Math.max(0, left - WARN_MS))
    timer.current = setTimeout(() => { void atWarn() }, wait)
  }, [])

  /** Ask the server (passive): a 401 signs the tab out through onUnauthorized. */
  const check = useCallback(async (): Promise<SessionView | null> => {
    try { const r = await api<{ session: SessionView }>('/v1/auth/session', { passive: true, tag: 'studio.session.check' }); adopt(r.session); return r.session } catch { return null }
  }, [])
  /** Count as activity now ("Stay signed in", the heartbeat). */
  const extend = useCallback(async () => {
    try {
      const r = await api<{ session: SessionView }>('/v1/auth/session', { method: 'POST', passive: false, tag: 'studio.session.extend' })
      adopt(r.session); lastBeat.current = Date.now(); return true
    } catch { return false }
  }, [])

  const atWarn = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    try {
      const v = await check()
      if (!v) return
      const left = deadline() - Date.now()
      if (left > WARN_MS + 5000) { setWarning(null); schedule(); return }
      const extendable = v.endsBy === 'idle'
      // Someone is working in this tab right now: no dialog, just say so to the server.
      if (extendable && !isIdle(WARN_MS)) { if (await extend()) { setWarning(null); schedule(); return } }
      setWarning({ deadline: deadline(), extendable })
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => { void check().then((s) => { if (s) { setWarning(null); schedule() } }) }, Math.max(0, left) + 1000)
    } finally { busy.current = false }
  }, [])

  const stay = useCallback(async () => {
    if (await extend()) { setWarning(null); schedule(); postSessionMessage({ type: 'extended' }) }
    else void check() // the session already ended: the 401 signs out
  }, [])

  useEffect(() => { adopt(initial); schedule(); return () => { if (timer.current) clearTimeout(timer.current) } }, [])

  // The countdown ticks only while the dialog is open.
  useEffect(() => {
    if (!warning) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [warning])

  // Heartbeat: activity in this tab keeps the idle clock fresh (at most every beatEvery).
  useEffect(() => onActivity(() => {
    if (warningRef.current || busy.current) return
    if (Date.now() - lastBeat.current < beatEvery(view.current)) return
    lastBeat.current = Date.now()
    void extend().then((ok) => { if (ok) schedule() })
  }), [])

  // Back to the tab (visible, focus, online): ask the server at once, at most every 5 seconds.
  useEffect(() => {
    let lastCheck = 0
    const again = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastCheck < 5000) return
      lastCheck = Date.now()
      void check().then((s) => { if (!s) return; if (deadline() - Date.now() > WARN_MS) setWarning(null); schedule() })
    }
    document.addEventListener('visibilitychange', again)
    window.addEventListener('focus', again)
    window.addEventListener('online', again)
    return () => { document.removeEventListener('visibilitychange', again); window.removeEventListener('focus', again); window.removeEventListener('online', again) }
  }, [])

  // Another tab chose "Stay signed in" (or a heartbeat there moved the deadline): look again.
  useEffect(() => onSessionMessage((m) => { if (m.type === 'extended' && warningRef.current) void check().then((s) => { if (s) { setWarning(null); schedule() } }) }), [])

  if (!warning) return null
  const left = warning.deadline - now
  return (
    <AlertDialog open onOpenChange={(o) => { if (!o && warning.extendable) void stay(); else if (!o) setWarning(null) }}>
      <AlertDialogContent data-testid="session-warning">
        <AlertDialogHeader>
          <AlertDialogTitle>{warning.extendable ? 'Are you still there?' : 'Your session is ending'}</AlertDialogTitle>
          <AlertDialogDescription>
            {warning.extendable
              ? <>You will be signed out in <span className="font-medium tabular-nums text-foreground" data-testid="session-countdown">{clockText(left)}</span> because of inactivity. Your work is saved.</>
              : <>Sessions last at most {durationWords(view.current.maxDays * 1440)}. You will be signed out in <span className="font-medium tabular-nums text-foreground" data-testid="session-countdown">{clockText(left)}</span>; sign in again to continue. Your work is saved.</>}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" onClick={() => { setWarning(null); onSignOut() }}>Sign out</Button>
          {warning.extendable
            ? <Button autoFocus onClick={() => void stay()} data-testid="session-stay">Stay signed in</Button>
            : <Button autoFocus onClick={() => setWarning(null)}>OK</Button>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

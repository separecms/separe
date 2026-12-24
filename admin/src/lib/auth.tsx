import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useLocation } from 'react-router'
import { api, ApiError, onUnauthorized, setCsrf } from './api'
import type { Me } from './types'
import { storage } from './hooks'
import { isSafePath } from './urls'
import { installActivityTracking } from './user-input'
import { SessionMonitor, noticeFromError, onSessionMessage, postSessionMessage, runSessionEnding, signedOutNotice, type SignedOutNotice } from './session' // TES-429

/** TES-537: the sign-in methods the sign-in screen offers, and how to recover when none works (GET /v1/auth/status). */
export interface SignInStatus { password: boolean; magicLink: boolean; /** TES-582: an organization of this server uses single sign-on */ sso?: boolean; recovery?: { message: string; hint: string; command: string } }
interface AuthCtx { me: Me | null; loading: boolean; status?: { needsSetup: boolean; sessions?: { idleMinutes: number; rememberDays: number }; signIn?: SignInStatus }; /** TES-537: GET /v1/auth/status is still loading */ statusLoading?: boolean; refresh: () => Promise<unknown>; logout: (opts?: LogoutOptions) => Promise<void> }
/**
 * TES-805: `returnTo` is a Studio path to come back to after the next sign-in (the consent screen's "Not you? Sign out"
 * keeps its request). The sign-in page checks it like every other return address (isSafePath, never a sign-in page).
 */
export interface LogoutOptions { returnTo?: string }
const Ctx = createContext<AuthCtx | null>(null)
export const useAuth = () => useContext(Ctx)!

const AUTH_PAGES = /^\/(login|setup|accept|forgot|reset|confirm-email|sign-in)/ // TES-537: sign-in/link

installActivityTracking() // TES-429: requests sent while nobody uses the tab are passive

/**
 * TES-398: after a site address change, the "Open the new address" link carries a one-time sign-in ticket in the
 * fragment (#handoff=…). Taken once when the Studio loads and removed from the address bar at once (history, bookmarks
 * and screenshots never keep it); redeemed before the first GET /v1/auth/me.
 */
let handoffTicket: string | null = (() => {
  try {
    const m = /(?:^#|&)handoff=([^&]+)/.exec(window.location.hash)
    if (!m) return null
    const rest = window.location.hash.replace(/(?:^#|&)handoff=[^&]+/, '').replace(/^&/, '')
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + (rest ? `#${rest}` : ''))
    return decodeURIComponent(m[1])
  } catch { return null }
})()
async function redeemHandoff() {
  const ticket = handoffTicket
  handoffTicket = null
  if (!ticket) return
  // An expired or used ticket is no error to show: the sign-in page follows, as without the link.
  try { await api('/v1/auth/handoff', { method: 'POST', body: { ticket } }) } catch { /* sign in as usual */ }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const loc = useLocation()
  const status = useQuery({ queryKey: ['auth-status'], queryFn: () => api('/v1/auth/status'), staleTime: 60_000 })
  const meQ = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        await redeemHandoff()
        const me = await api<Me>('/v1/auth/me')
        setCsrf(me.csrfToken)
        return me
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null
        throw e
      }
    },
    staleTime: 60_000,
  })
  const locRef = useRef(loc)
  locRef.current = loc
  // TES-429: one sign-out per session, however many requests notice it at once.
  const ending = useRef(false)
  useEffect(() => { if (meQ.data) ending.current = false }, [meQ.data])

  /**
   * The session ended (expired, revoked, or signed out in another tab): keep unsaved edits on this device, tell the
   * other tabs, and go to the sign-in page, which says why and returns here afterwards.
   */
  const endSession = useCallback(async (notice: SignedOutNotice, o: { broadcast: boolean }) => {
    if (ending.current) return
    ending.current = true
    const kept = await runSessionEnding(false)
    const l = locRef.current
    const here = l.pathname + l.search
    const onAuthPage = AUTH_PAGES.test(l.pathname)
    signedOutNotice.set({ ...notice, ...(kept ? { kept } : {}), ...(onAuthPage ? {} : { returnTo: here }) })
    if (o.broadcast) postSessionMessage({ type: 'signed-out', notice })
    setCsrf('')
    qc.setQueryData(['me'], null)
    if (!onAuthPage) { storage.set('returnTo', here); navigate('/login', { replace: true }) }
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' && q.queryKey[0] !== 'auth-status' })
  }, [qc, navigate])

  useEffect(() => onUnauthorized((err) => {
    if (!qc.getQueryData(['me']) && !ending.current) { qc.setQueryData(['me'], null); return } // not signed in: nothing to end
    void endSession(noticeFromError(err), { broadcast: true })
  }), [endSession])

  // Other tabs: a sign-out there signs this tab out; a sign-in there signs this tab in.
  useEffect(() => onSessionMessage((m) => {
    if (m.type === 'signed-out' && qc.getQueryData(['me'])) void endSession(m.notice, { broadcast: false })
    if (m.type === 'signed-in' && !qc.getQueryData(['me'])) void qc.invalidateQueries({ queryKey: ['me'] })
  }), [endSession])

  useEffect(() => {
    if (status.data?.needsSetup && loc.pathname !== '/setup') navigate('/setup', { replace: true })
  }, [status.data?.needsSetup])

  const logout = useCallback(async (opts: LogoutOptions = {}) => {
    const back = isSafePath(opts.returnTo) && !AUTH_PAGES.test(opts.returnTo) ? opts.returnTo : null
    ending.current = true
    await runSessionEnding(true) // the session still works: save pending edits first
    try { await api('/v1/auth/logout', { method: 'POST' }) } catch { /* ignore */ }
    postSessionMessage({ type: 'signed-out', notice: { reason: 'elsewhere', at: Date.now() } })
    signedOutNotice.clear()
    setCsrf('')
    qc.clear()
    qc.setQueryData(['me'], null)
    // A sign-in link opens in a new tab: it reads the stored return address; this tab reads the navigation state.
    if (back) storage.set('returnTo', back)
    navigate('/login', back ? { state: { from: back } } : undefined)
  }, [qc, navigate])

  const me = meQ.data ?? null
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: ['me'] }), [qc])
  // One value while nothing changes: this provider renders on every navigation (useLocation), its consumers need not.
  const value = useMemo<AuthCtx>(() => ({ me, loading: meQ.isLoading, status: status.data, statusLoading: status.isLoading, refresh, logout }), [me, meQ.isLoading, status.data, status.isLoading, refresh, logout])
  return (
    <Ctx.Provider value={value}>
      {children}
      {me?.session && <SessionMonitor key={me.session.id} initial={me.session} onSignOut={() => void logout()} />}
    </Ctx.Provider>
  )
}

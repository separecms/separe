// TES-582: a strip under the top bar when this session opens less than the person's whole account: it came from an
// organization's single sign-on, or an organization asks for its own. It says what is closed and offers the way there.
// Closing it lasts for this browser tab; the page of a closed organization has the same button.
// ClosedInSession (TES-1008): what a page says that is about the whole person, when its address is opened in such a session.
import { useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { Building2, X } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { goToSso } from '@/lib/sso'
import { Button } from '@/components/ui/button'
import { Notice } from '@/components/app/Notice'
import { StatePanel } from '@/components/app/StateScreen'

const KEY = 'separe.ssoNotice.closed'
const read = (): string[] => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as string[] } catch { return [] } }

/** Signs out to sign in with the person's own account; they come back to this page. */
export function SignInAnotherWay() {
  const { logout } = useAuth()
  const at = useLocation()
  return <Button size="sm" variant="outline" onClick={() => void logout({ returnTo: at.pathname + at.search })}>Sign in another way</Button>
}

export function ClosedInSession({ label, organization }: { label: string; organization: string }) {
  const { logout } = useAuth()
  const at = useLocation()
  return (
    <StatePanel data-testid="closed-in-session" icon={Building2} title={`Sign in with your own account to open ${label}`}
      description={`You signed in with the single sign-on of ${organization}, which opens only that organization. This page is about your whole account: sign in with your password or a link by email, and you come back here.`}
      actions={<Button size="sm" onClick={() => void logout({ returnTo: at.pathname + at.search })}>Sign in another way</Button>} />
  )
}

export function SsoNotice() {
  const { me, logout } = useAuth()
  const at = useLocation()
  const [closed, setClosed] = useState(read)
  const s = me?.sso
  if (!s || me?.seeAs) return null
  const close = (id: string) => { const next = [...closed, `${me.session?.id}:${id}`]; setClosed(next); try { sessionStorage.setItem(KEY, JSON.stringify(next)) } catch { /* only until the next page load */ } }
  const strip = (id: string, testId: string, text: ReactNode, action: string, go: () => void) => closed.includes(`${me.session?.id}:${id}`) ? null : (
    <Notice key={id} bar="top" tone="muted" icon={Building2} data-testid={testId} actions={<>
      <Button size="sm" variant="outline" onClick={go}>{action}</Button>
      <Button size="icon-sm" variant="ghost" aria-label="Close this note" onClick={() => close(id)}><X /></Button>
    </>}>{text}</Notice>
  )
  const again = 'Sign in another way', out = () => void logout()
  if (s.only) return strip('only', 'sso-session-notice', <>You signed in with the single sign-on of {s.only.name}, which opens only that organization{s.adminLeftOut ? ', not Server admin' : ''}.</>, again, out)
  return (
    <>
      {s.closed.filter((o) => !at.pathname.startsWith(`/organizations/${o.id}`)).map((o) => strip(o.id, 'sso-closed-notice', <>{o.name} opens with your work account.</>, 'Continue with single sign-on', () => goToSso(o.start, { returnTo: `/organizations/${o.id}` })))}
      {s.adminLeftOut && strip('admin', 'sso-admin-notice', 'Server admin needs your own second factor. Sign in with it to open Server admin.', again, out)}
    </>
  )
}

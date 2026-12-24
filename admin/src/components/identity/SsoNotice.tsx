// TES-582: a strip under the top bar when this session opens less than the person's whole account: it came from an
// organization's single sign-on, or an organization asks for its own. It says what is closed and offers the way there.
import { useLocation } from 'react-router'
import { Building2 } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { goToSso } from '@/lib/sso'
import { Button } from '@/components/ui/button'
import { Notice } from '@/components/app/Notice'

export function SsoNotice() {
  const { me, logout } = useAuth()
  const at = useLocation()
  const s = me?.sso
  if (!s || me?.seeAs) return null
  const here = at.pathname + at.search
  if (s.only) return (
    <Notice bar="top" tone="muted" icon={Building2} data-testid="sso-session-notice"
      actions={<Button size="sm" variant="outline" onClick={() => void logout()}>Sign in another way</Button>}>
      You signed in with the single sign-on of {s.only.name}, which opens only that organization{s.adminLeftOut ? ', not Server admin' : ''}.
    </Notice>
  )
  return (
    <>
      {s.closed.map((o) => (
        <Notice key={o.id} bar="top" tone="muted" icon={Building2} data-testid="sso-closed-notice" actions={<Button size="sm" variant="outline" onClick={() => goToSso(o.start, { returnTo: here })}>Continue with single sign-on</Button>}>
          {o.name} opens after you sign in with your work account.
        </Notice>
      ))}
      {s.adminLeftOut && (
        <Notice bar="top" tone="muted" icon={Building2} data-testid="sso-admin-notice" actions={<Button size="sm" variant="outline" onClick={() => void logout()}>Sign in another way</Button>}>
          Server admin needs your own second factor. Sign in with it to open Server admin.
        </Notice>
      )}
    </>
  )
}

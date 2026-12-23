// TES-993: the page a person sees when the server refuses their address (Server admin › Allowed addresses), on the
// sign-in page and in the middle of work. The Studio stays open underneath with its requests waiting
// (lib/address-gate.ts), so unsaved text is there again, and saved, after the return. It looks again by itself when the
// tab or the network comes back; it never says what is on the list.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { Loader2, MapPinOff, RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import { addressStore, allowAddress } from '@/lib/address-gate'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { AuthCard, AuthFrame, AuthIcon } from './AuthFrame'
import { ActionError, CopyButton } from './common'

export function AddressRefused() {
  const address = useSyncExternalStore(addressStore.subscribe, addressStore.refused, () => null)
  return address === null ? null : <Refused address={address} />
}

function Refused({ address }: { address: string }) {
  const { me } = useAuth()
  const [checking, setChecking] = useState(false)
  const [still, setStill] = useState(0)
  const [error, setError] = useState<unknown>(null)
  const button = useRef<HTMLButtonElement>(null)
  const busy = useRef(false)
  const check = useCallback(async (asked: boolean) => {
    if (busy.current) return
    busy.current = true
    if (asked) { setChecking(true); setError(null) }
    try {
      await api('/v1/auth/status', { probe: true })
      allowAddress()
    } catch (e) {
      if (asked) { if ((e as { code?: string }).code === 'address_not_allowed') setStill((n) => n + 1); else setError(e) }
    } finally { busy.current = false; if (asked) setChecking(false) }
  }, [])
  useEffect(() => {
    const look = () => { if (!document.hidden) void check(false) }
    window.addEventListener('online', look)
    window.addEventListener('focus', look)
    document.addEventListener('visibilitychange', look)
    return () => { window.removeEventListener('online', look); window.removeEventListener('focus', look); document.removeEventListener('visibilitychange', look) }
  }, [check])
  return (
    // A dialog, so an open one underneath neither keeps the focus nor takes the clicks. Only the server closes it.
    <DialogPrimitive.Root open>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content className="fixed inset-0 z-[90] overflow-y-auto bg-background outline-none" data-testid="address-refused" aria-describedby="address-refused-text"
          onEscapeKeyDown={(e) => e.preventDefault()} onInteractOutside={(e) => e.preventDefault()} onOpenAutoFocus={(e) => { e.preventDefault(); button.current?.focus() }}>
          <AuthFrame>
            <AuthCard className="p-6 sm:p-8">
              <AuthIcon tone="warning"><MapPinOff /></AuthIcon>
              <DialogPrimitive.Title asChild><h1 className="text-xl leading-snug font-semibold tracking-tight text-balance">You cannot use this server from here</h1></DialogPrimitive.Title>
              <p id="address-refused-text" className="mt-1.5 text-sm text-pretty text-muted-foreground">
                It accepts people only from chosen networks, such as an office or its VPN. Connect from one of them, or send your address to an administrator of this server and ask them to add it.
              </p>
              <div className="mt-6 space-y-2">
                <p id="address-refused-label" className="text-sm font-medium">Your address</p>
                <div className="flex items-center gap-2 rounded-lg border bg-muted/40 py-1.5 pr-1.5 pl-3" aria-labelledby="address-refused-label" role="group">
                  <code className="min-w-0 flex-1 font-mono text-sm break-all" data-testid="refused-address">{address}</code>
                  <CopyButton text={address} variant="ghost" ariaLabel="Copy your address" />
                </div>
              </div>
              {me && <p className="mt-4 text-sm text-pretty text-muted-foreground" data-testid="address-refused-kept">You are still signed in. Keep this tab open: what you were working on is still here, and unsaved changes are saved when you are back.</p>}
              {/* Not disabled while it asks: a disabled button drops the keyboard focus. */}
              <Button ref={button} className="mt-6 w-full" onClick={() => void check(true)} aria-busy={checking || undefined} data-testid="address-retry">{checking ? <Loader2 className="animate-spin" /> : <RefreshCw />}Try again</Button>
              <p className="mt-3 min-h-5 text-center text-sm text-muted-foreground" role="status">{!!still && !checking && !error && `${address} is still not allowed.`}</p>
              {error !== null && <ActionError error={error} />}
            </AuthCard>
          </AuthFrame>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

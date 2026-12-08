// TES-441: while a server restore runs, the API answers 503 `maintenance`. Every Studio tab that gets one shows this
// screen and waits: it asks /healthz every few seconds and reloads the page when the server is back (the data changed,
// and a restore may have replaced the sign-ins). The tab that runs the restore shows its own progress instead.
import { useEffect, useRef, useState } from 'react'
import { DatabaseBackup, Loader2, RefreshCw } from 'lucide-react'
import { onMaintenance, maintenanceUi } from '@/lib/api'
import { Button } from '@/components/ui/button'

export function MaintenanceOverlay() {
  const [message, setMessage] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => onMaintenance((err) => { if (!maintenanceUi.ownRestore) setMessage(err.message) }), [])
  const check = async () => {
    setChecking(true)
    try {
      const r = await fetch('/healthz', { cache: 'no-store' })
      const j = await r.json() as { ok?: boolean; maintenance?: { message: string } | null }
      if (r.ok && !j.maintenance) window.location.reload()
      else if (j.maintenance) setMessage(j.maintenance.message)
    } catch { /* restarting: not reachable yet */ } finally { setChecking(false) }
  }
  useEffect(() => {
    if (!message) return
    buttonRef.current?.focus()
    const t = setInterval(() => void check(), 3000)
    return () => clearInterval(t)
  }, [message])
  if (!message) return null
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-background/95 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="maintenance-title" aria-describedby="maintenance-text" data-testid="maintenance-overlay">
      <div className="w-full max-w-md space-y-4 rounded-xl border bg-card p-6 text-center shadow-lg">
        <DatabaseBackup className="mx-auto size-8 text-muted-foreground" aria-hidden />
        <h2 id="maintenance-title" className="text-lg font-semibold">Separe is being restored</h2>
        <p id="maintenance-text" className="text-sm text-muted-foreground">{message}</p>
        <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground" role="status" aria-live="polite"><Loader2 className="size-4 animate-spin" aria-hidden />This page reloads when the server is back.</p>
        <p className="text-xs text-muted-foreground">Changes made since the backup are replaced. You may have to sign in again.</p>
        <Button ref={buttonRef} variant="outline" onClick={() => void check()} disabled={checking}>{checking ? <Loader2 className="animate-spin" /> : <RefreshCw />}Check now</Button>
      </div>
    </div>
  )
}

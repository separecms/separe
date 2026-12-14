// TES-775: while the updater updates the server, every signed-in person sees a short notice at the top of the Studio:
// the server restarts once during the update, and saving may fail for a minute. It follows GET
// /v1/instance/updates/notice (every 5 seconds while an update runs) and goes away when the update has finished.
import { Loader2 } from 'lucide-react'
import { useUpdateNotice } from '@/lib/updates'

export function UpdateNotice() {
  const q = useUpdateNotice()
  const u = q.data?.update
  if (!u) return null
  return (
    <div role="status" aria-live="polite" data-testid="update-notice"
      className="fixed inset-x-0 top-0 z-[90] flex items-center justify-center gap-2 border-b border-amber-500/30 bg-amber-50 px-4 py-2 text-sm text-amber-950 shadow-sm dark:bg-amber-950 dark:text-amber-50">
      <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
      <span>
        Separe is being updated to <span className="font-mono">{u.version}</span>. The server restarts once: if saving fails, wait a minute and save again.
      </span>
    </div>
  )
}

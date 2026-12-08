// The status and the Pause / Resume button of a live list (Activity, Analytics › Requests); lib/live-stream.ts runs it.
import { Pause, Play } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { fmtCount } from '@/lib/analytics-filters'
import type { StreamMode } from '@/lib/live-stream'
import { cn } from '@/lib/utils'

/** `polling`: the status while it polls ("Live (checking every 5 s)"). Resume counts the rows that wait. */
export function LiveControls({ mode, paused, waiting, onPause, onResume, polling }: {
  mode: StreamMode; paused: boolean; waiting: number; onPause: () => void; onResume: () => void; polling: string
}) {
  const ok = mode === 'live' || mode === 'polling'
  return (
    <>
      <span className="inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-sm" role="status" aria-live="polite" data-testid="live-status" data-mode={paused ? 'paused' : mode}>
        <span className="relative flex size-2">
          {!paused && ok && <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-60 motion-reduce:hidden" />}
          <span className={cn('relative inline-flex size-2 rounded-full', paused ? 'bg-muted-foreground' : ok ? 'bg-emerald-500' : 'bg-amber-500')} />
        </span>
        {paused ? 'Paused' : mode === 'live' ? 'Live' : mode === 'polling' ? polling : mode === 'reconnecting' ? 'Reconnecting…' : 'Connecting…'}
      </span>
      {paused
        ? <Button size="sm" onClick={onResume}><Play />Resume{waiting > 0 && <span className="rounded-full bg-primary-foreground/20 px-1.5 text-[11px] tabular-nums">{fmtCount(waiting)} new</span>}</Button>
        : <Button size="sm" variant="outline" onClick={onPause}><Pause />Pause</Button>}
    </>
  )
}

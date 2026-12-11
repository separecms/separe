// TES-767: the bans of every scope beside Live traffic: target, reason, scope, when it ends and how many requests it
// refused; Unblock lifts one, Extend bans it again for 24 hours from now. GET /v1/instance/firewall/bans/all.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Ban, Clock, ShieldOff } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { securityApi, securityKeys, type Ban as BanRow } from '@/lib/security'
import { fullDate } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/app/layout'
import { ErrorState } from '@/components/app/common'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge } from '@/components/app/ToneBadge'

export const useBans = (enabled: boolean) => useQuery({ queryKey: securityKeys.of('bans'), queryFn: securityApi.bans, enabled, refetchInterval: 30_000 })

export function BansSheet({ open, onOpenChange, onClient }: { open: boolean; onOpenChange: (o: boolean) => void; onClient: (ip: string) => void }) {
  const q = useBans(open)
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto sm:max-w-md" data-testid="bans-sheet">
        <SheetHeader className="border-b">
          <SheetTitle>Bans</SheetTitle>
          <SheetDescription>Addresses and networks the firewall refuses for now, on the whole server or in one project. Signed-in people are never refused.</SheetDescription>
        </SheetHeader>
        <div className="space-y-2 p-4">
          {q.isLoading ? [1, 2, 3].map((i) => <Skeleton key={i} className="h-20" />)
            : q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
            : !q.data?.length ? <EmptyState icon={ShieldOff} title="No bans">Block an address from Sign-ins or Live traffic, or let the firewall's automatic bans catch repeated offenders.</EmptyState>
            : q.data.map((b) => <BanItem key={`${b.scope}-${b.target}`} b={b} onClient={onClient} />)}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function BanItem({ b, onClient }: { b: BanRow; onClient: (ip: string) => void }) {
  const qc = useQueryClient()
  const done = (msg: string) => { toast.success(msg); qc.invalidateQueries({ queryKey: securityKeys.all }) }
  const fail = (e: unknown) => toast.error(describeError(e).title, { description: describeError(e).description })
  const lift = useMutation({ mutationFn: () => securityApi.unblock({ target: b.target, scope: b.scope }), onSuccess: () => done(`Unblocked ${b.target}`), onError: fail })
  const extend = useMutation({ mutationFn: () => securityApi.block({ target: b.target, scope: b.scope, duration: '24h', reason: b.reason }), onSuccess: () => done(`${b.target} stays banned for 24 more hours`), onError: fail })
  const single = !b.target.includes('/')
  return (
    <div className="rounded-xl border bg-card p-3" data-testid="ban-item" data-target={b.target}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-1.5">
            <ToneBadge tone="bad" className="gap-1"><Ban className="size-3" aria-hidden />{b.auto ? 'Automatic' : 'Manual'}</ToneBadge>
            {single ? <button type="button" className="font-mono text-sm underline-offset-4 hover:underline" onClick={() => onClient(b.target)}>{b.target}</button> : <span className="font-mono text-sm">{b.target}</span>}
          </p>
          <p className="mt-1 text-sm">{b.reason}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span>{b.scope === 'instance' ? 'The whole server' : `Project ${b.scope}`}</span>
            <span title={fullDate(b.until)} className="inline-flex items-center gap-1"><Clock className="size-3" aria-hidden />ends <TimeAgo date={b.until} /></span>
            <span className="tabular-nums">{b.hits.toLocaleString('en')} refused</span>
          </p>
        </div>
      </div>
      <div className="mt-2 flex gap-2">
        <Button size="xs" variant="outline" disabled={lift.isPending} onClick={() => lift.mutate()} data-testid="ban-unblock">Unblock</Button>
        <Button size="xs" variant="ghost" disabled={extend.isPending} onClick={() => extend.mutate()}>Extend 24 hours</Button>
      </div>
    </div>
  )
}

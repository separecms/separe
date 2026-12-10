// TES-767: the one Block dialog (Sign-ins, Live traffic, the client sheet and Analytics › Requests). An address or its
// network, the server or one project, 1 hour, 24 hours, 7 days or for good, a reason, and before anything changes a
// preview from a dry run: what the target did in the last 24 hours, and whether the scope's firewall would stop it at
// all (off or monitor mode: turn it on with the block, or only record). POST /v1/instance/firewall/block; agents use
// block_client.
import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Ban, Loader2, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError, describeError } from '@/lib/api'
import { useDebounced } from '@/lib/hooks'
import { useProjects } from '@/lib/queries'
import { fullDate } from '@/lib/time'
import { securityApi, securityKeys, type BlockBody, type Duration } from '@/lib/security'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

const DURATIONS: { id: Duration; label: string; long: string }[] = [
  { id: '1h', label: '1 hour', long: 'for 1 hour' }, { id: '24h', label: '24 hours', long: 'for 24 hours' }, { id: '7d', label: '7 days', long: 'for 7 days' }, { id: 'permanent', label: 'Permanent', long: 'permanently' },
]

export interface BlockTarget { target: string; network?: string | null }

/** `useBlockDialog()`: `open(target, network)` and the dialog element to render once. */
export function useBlockDialog() {
  const [t, setT] = useState<BlockTarget | null>(null)
  const [open, setOpen] = useState(false)
  return {
    open: (target: string, network?: string | null) => { setT({ target, network }); setOpen(true) },
    element: <BlockDialog target={t} open={open} onOpenChange={setOpen} />,
  }
}

export function BlockDialog({ target, open, onOpenChange }: { target: BlockTarget | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const projects = useProjects(open)
  const [which, setWhich] = useState<'address' | 'network'>('address')
  const [scope, setScope] = useState('instance')
  const [duration, setDuration] = useState<Duration>('24h')
  const [reason, setReason] = useState('')
  const [mode, setMode] = useState<'enforce' | 'monitor' | null>(null)
  useEffect(() => { if (open) { setWhich('address'); setScope('instance'); setDuration('24h'); setReason(''); setMode(null) } }, [open, target?.target])
  const value = which === 'network' && target?.network ? target.network : target?.target ?? ''
  const body = useMemo<BlockBody>(() => ({ target: value, scope, duration, ...(mode ? { mode } : {}) }), [value, scope, duration, mode])
  const key = useDebounced(body, 150)
  const preview = useQuery({ queryKey: securityKeys.of('block-preview', key), queryFn: () => securityApi.block({ ...key, dryRun: true }), enabled: open && !!key.target, retry: false, staleTime: 10_000 })
  const run = useMutation({
    mutationFn: () => securityApi.block({ ...body, reason: reason.trim() || undefined }),
    onSuccess: (r) => {
      toast.success(`Blocked ${r.plan.target} ${DURATIONS.find((d) => d.id === r.plan.duration)?.long}${r.plan.scope === 'instance' ? '' : ` in ${projectName(r.plan.scope)}`}`, { description: r.effective ? undefined : r.warning })
      qc.invalidateQueries({ queryKey: securityKeys.all })
      onOpenChange(false)
    },
    onError: (e) => toast.error(describeError(e).title, { description: describeError(e).description }),
  })
  const projectName = (id: string) => projects.data?.find((p) => p.id === id)?.name ?? id
  const p = preview.data
  const err = preview.error instanceof ApiError ? preview.error : null
  const offered = p && !p.effective && !p.plan.modeChange
  const label = DURATIONS.find((d) => d.id === duration)!
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="block-dialog">
        <DialogHeader>
          <DialogTitle>Block a client</DialogTitle>
          <DialogDescription>Anonymous requests from it are refused. People who are signed in keep working, so a block never locks an admin out.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (p && !err) run.mutate() }}>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">What</legend>
            <RadioGroup value={which} onValueChange={(v) => setWhich(v as 'address' | 'network')} className="gap-2">
              <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="address" /><span>{target?.target.includes('/') ? 'This network' : 'This address'} <span className="font-mono text-xs">{target?.target}</span></span></label>
              {target?.network && target.network !== target.target && (
                <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="network" /><span>Its network <span className="font-mono text-xs">{target.network}</span></span></label>
              )}
            </RadioGroup>
          </fieldset>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="block-scope">Where</Label>
              <Select value={scope} onValueChange={setScope}>
                <SelectTrigger id="block-scope" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="instance">The whole server</SelectItem>
                  {(projects.data ?? []).map((pr) => <SelectItem key={pr.id} value={pr.id}>{pr.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="block-reason">Reason <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input id="block-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Password spraying" />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label id="block-duration">How long</Label>
            <ToggleGroup type="single" variant="outline" size="sm" value={duration} onValueChange={(v) => v && setDuration(v as Duration)} aria-labelledby="block-duration" className="w-full">
              {DURATIONS.map((d) => <ToggleGroupItem key={d.id} value={d.id} className="flex-1 text-xs" data-testid={`block-${d.id}`}>{d.label}</ToggleGroupItem>)}
            </ToggleGroup>
            <p className="text-xs text-muted-foreground">{duration === 'permanent' ? 'Added to the blocked-clients rule of the firewall; remove it there or with Unblock.' : 'A ban: it ends by itself, and Live traffic › Bans lifts or extends it.'}</p>
          </div>

          <section aria-live="polite" aria-label="Preview" className="rounded-lg border bg-muted/30 p-3 text-sm" data-testid="block-preview">
            {preview.isLoading || (!p && !err) ? <div className="space-y-2"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" /></div>
              : err ? <p className="text-destructive"><span className="font-medium">{err.message}</span>{err.hint && <span className="block text-xs text-muted-foreground">{err.hint}</span>}</p>
              : p && (
                <div className="space-y-1">
                  <p><span className="font-medium tabular-nums" data-testid="preview-events">{p.preview.securityEvents.toLocaleString('en')}</span> security event{p.preview.securityEvents === 1 ? '' : 's'}
                    {p.preview.requests !== null && <>, <span className="font-medium tabular-nums">{p.preview.requests.toLocaleString('en')}</span> logged request{p.preview.requests === 1 ? '' : 's'}</>} in the last 24 hours.</p>
                  <p className="text-xs text-muted-foreground">{p.plan.until ? `The ban ends ${fullDate(p.plan.until)}.` : `Blocked until someone removes it (rule ${p.plan.ruleId}).`}{p.preview.requests === null ? ' Requests are counted only where Analytics keeps full addresses.' : ''}</p>
                </div>
              )}
          </section>
          {(offered || mode) && (
            <Alert variant="default" className="border-amber-500/40" data-testid="block-mode">
              <TriangleAlert className="text-amber-600 dark:text-amber-400" />
              <AlertTitle>{(p?.plan.modeChange?.from ?? p?.mode) === 'monitor' ? 'The firewall only records here' : 'The firewall is off here'}</AlertTitle>
              <AlertDescription className="space-y-2">
                <p>{mode ? `It will be turned on in ${mode === 'enforce' ? 'enforce' : 'monitor'} mode with this block.` : 'Nothing is blocked until it enforces its rules.'}</p>
                <ToggleGroup type="single" variant="outline" size="sm" value={mode ?? 'keep'} onValueChange={(v) => v && setMode(v === 'keep' ? null : (v as 'enforce' | 'monitor'))} aria-label="Firewall mode">
                  <ToggleGroupItem value="enforce" className="px-2.5 text-xs">Turn on (enforce)</ToggleGroupItem>
                  <ToggleGroupItem value="monitor" className="px-2.5 text-xs">Monitor only</ToggleGroupItem>
                  <ToggleGroupItem value="keep" className="px-2.5 text-xs">Leave it</ToggleGroupItem>
                </ToggleGroup>
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="destructive" disabled={!p || !!err || run.isPending || preview.isFetching} data-testid="block-confirm">
              {run.isPending ? <Loader2 className="animate-spin" /> : <Ban />}Block {label.long}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

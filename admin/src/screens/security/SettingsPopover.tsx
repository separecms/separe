// TES-767: the security log's settings (an instance setting, not an environment variable): how many days events are
// kept (default 7; they hold full addresses), reverse DNS lookups, and whether traffic is recorded with the firewall
// module on. PATCH /v1/instance/security/settings; agents use update_settings { section: "security" }.
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Settings2 } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { securityApi, securityKeys, type SecuritySettings } from '@/lib/security'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'

const DAYS = [1, 3, 7, 14, 30, 60, 90]

export function SecuritySettingsButton({ traffic }: { traffic?: boolean }) {
  const [open, setOpen] = useState(false)
  const qc = useQueryClient()
  const q = useQuery({ queryKey: securityKeys.of('settings'), queryFn: securityApi.settings, enabled: open })
  const save = useMutation({
    mutationFn: (patch: Partial<SecuritySettings>) => securityApi.saveSettings(patch),
    onSuccess: (r) => { qc.setQueryData(securityKeys.of('settings'), r.settings); toast.success('Security log settings saved') },
    onError: (e) => toast.error(describeError(e).title, { description: describeError(e).description }),
  })
  const s = q.data
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button size="sm" variant="outline" data-testid="security-settings"><Settings2 />Settings</Button></PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-2rem))] space-y-4">
        <div>
          <p className="text-sm font-medium">Security log</p>
          <p className="text-xs text-muted-foreground">Sign-ins and Live traffic read it. Events keep full client addresses, so keep them only as long as you need.</p>
        </div>
        {!s ? <div className="space-y-2"><Skeleton className="h-8" /><Skeleton className="h-8" /></div> : (
          <>
            <div className="grid gap-1.5">
              <Label htmlFor="sec-retention">Keep events for</Label>
              <Select value={String(s.retentionDays)} onValueChange={(v) => save.mutate({ retentionDays: Number(v) })}>
                <SelectTrigger id="sec-retention" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{[...new Set([...DAYS, s.retentionDays])].sort((a, b) => a - b).map((d) => <SelectItem key={d} value={String(d)}>{d} day{d === 1 ? '' : 's'}{d === 7 ? ' (default)' : ''}</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">Older events are deleted every hour.</p>
            </div>
            <label className="flex items-start justify-between gap-3">
              <span><span className="block text-sm">Look up host names</span><span className="block text-xs text-muted-foreground">Reverse DNS of client addresses, cached for an hour.</span></span>
              <Switch checked={s.reverseDns} onCheckedChange={(v) => save.mutate({ reverseDns: v })} aria-label="Look up host names" />
            </label>
            {traffic && (
              <label className="flex items-start justify-between gap-3">
                <span><span className="block text-sm">Record traffic</span><span className="block text-xs text-muted-foreground">Firewall decisions, probes of secret paths, refused requests and bans.</span></span>
                <Switch checked={s.traffic} onCheckedChange={(v) => save.mutate({ traffic: v })} aria-label="Record traffic" />
              </label>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}

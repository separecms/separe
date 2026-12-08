// TES-281: project secrets for automations (GET/PUT/DELETE …/automation-secrets). Values are write-only: the Studio can
// add, replace and delete a secret but never read it back. Steps reference them as { "secret": "NAME" }.
// TES-450: each secret lists the hosts it may be sent to; changing them without the value needs project admin.
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { KeyRound, Loader2, Lock, Plus, RefreshCw, Trash2, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { automationsApi, autoKeys, useSecrets, type Automation, type SecretInfo } from '@/lib/automations'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Skeleton } from '@/components/ui/skeleton'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'

const NAME = /^[A-Z][A-Z0-9_]{0,63}$/
/** "hooks.slack.com, *.example.com" (commas, spaces or lines) → host list. */
const parseHosts = (text: string) => [...new Set(text.split(/[\s,]+/).map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/:].*$/, '')).filter(Boolean))]

/** Names of the secrets an automation references. */
export function secretsUsed(a: Pick<Automation, 'draft'>): string[] {
  const out = new Set<string>()
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') { if ('secret' in v && typeof (v as { secret: unknown }).secret === 'string') out.add((v as { secret: string }).secret); else Object.values(v).forEach(walk) }
  }
  a.draft.steps.forEach((s) => walk(s.with))
  return [...out]
}

export function SecretsTab({ pid, canWrite, canAdmin = false, automations }: { pid: string; canWrite: boolean; canAdmin?: boolean; automations?: Automation[] }) {
  const qc = useQueryClient()
  const q = useSecrets(pid, canWrite)
  const [dialog, setDialog] = useState<{ secret?: SecretInfo } | null>(null)
  const users = (name: string) => (automations ?? []).filter((a) => secretsUsed(a).includes(name))
  const remove = async (name: string) => {
    const used = users(name)
    const ok = await confirmDialog({
      title: `Delete the secret ${name}?`, confirmLabel: 'Delete secret', destructive: true,
      description: used.length ? <>Steps in {used.map((a) => `“${a.title}”`).join(', ')} use it and will fail until you add it again.</> : 'No automation uses it. This cannot be undone.',
    })
    if (!ok) return
    try { await automationsApi(pid).deleteSecret(name); toast.success('Secret deleted'); qc.invalidateQueries({ queryKey: autoKeys.secrets(pid) }) } catch (e) { toastError(e) }
  }
  if (!canWrite) return <EmptyState icon={Lock} title="Secrets need automations:write" variant="card">Ask a project admin to manage secrets, or to grant you the permission.</EmptyState>
  return (
    <div className="space-y-4" data-testid="secrets-tab">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-xl text-sm text-muted-foreground">Encrypted values such as webhook URLs and API keys. Steps reference them as <code className="text-xs whitespace-nowrap">{'{ "secret": "NAME" }'}</code>; run logs show <code className="text-xs">[secret:NAME]</code>. Values are never shown again after you save them.</p>
        {/* An empty list offers the button in its empty state: one Add secret at a time. */}
        {!!q.data?.length && <Button size="sm" onClick={() => setDialog({})}><Plus />Add secret</Button>}
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : q.isLoading ? <div className="space-y-2">{[0, 1].map((i) => <Skeleton key={i} className="h-14 rounded-lg" />)}</div>
        : !q.data?.length ? <EmptyState icon={KeyRound} title="No secrets yet" variant="card" action={<Button size="sm" onClick={() => setDialog({})}><Plus />Add secret</Button>}>Templates that call Slack, an ERP or another service list the secrets they need.</EmptyState>
        : (
          <ul className="divide-y rounded-xl border" aria-label="Secrets">
            {q.data.map((s) => {
              const used = users(s.name)
              return (
                <li key={s.name} className="flex flex-wrap items-center gap-3 p-3" data-secret={s.name}>
                  <KeyRound className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-sm">{s.name}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      <span aria-hidden>••••{s.hint ?? '••••'}</span><span className="sr-only">Value hidden{s.hint ? `, ends in ${s.hint}` : ''}</span>
                      {s.updatedAt && <> · updated <TimeAgo date={s.updatedAt} /></>}
                    </div>
                    {s.hosts?.length
                      ? <div className="truncate text-xs text-muted-foreground" data-testid="secret-hosts">Sent only to {s.hosts.join(', ')}</div>
                      : <div className="flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400" data-testid="secret-no-hosts"><TriangleAlert className="size-3.5 shrink-0" aria-hidden /><span className="min-w-0 truncate">No hosts: sent only to its own URL's host, if it is a URL</span></div>}
                  </div>
                  {used.length > 0 && <Badge variant="secondary" className="font-normal">Used by {used.length}</Badge>}
                  <div className="flex gap-1">
                    <Button size="sm" variant="outline" onClick={() => setDialog({ secret: s })} aria-label={`Replace ${s.name}`}><RefreshCw />Replace</Button>
                    <Button size="icon-sm" variant="ghost" onClick={() => remove(s.name)} aria-label={`Delete ${s.name}`}><Trash2 /></Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      <SecretDialog pid={pid} open={!!dialog} name={dialog?.secret?.name} hosts={dialog?.secret?.hosts} canAdmin={canAdmin} onOpenChange={(o) => !o && setDialog(null)} />
    </div>
  )
}

/** Add (no name) or replace (name given) a secret. Also opened from a step's secret picker. */
export function SecretDialog({ pid, open, name, hosts: current, canAdmin = false, suggested, onOpenChange, onSaved }: { pid: string; open: boolean; name?: string; hosts?: string[]; canAdmin?: boolean; suggested?: string; onOpenChange: (o: boolean) => void; onSaved?: (name: string) => void }) {
  const qc = useQueryClient()
  const [n, setN] = useState('')
  const [value, setValue] = useState('')
  const [hostsText, setHostsText] = useState('')
  const [busy, setBusy] = useState(false)
  const [touched, setTouched] = useState(false)
  const reset = () => { setN(suggested ?? ''); setValue(''); setHostsText((current ?? []).join(', ')); setTouched(false) }
  const finalName = name ?? n.trim()
  const nameError = !name && touched && !NAME.test(finalName) ? 'Upper case letters, digits and _; start with a letter (e.g. SLACK_WEBHOOK_URL).' : null
  const hosts = parseHosts(hostsText)
  const hostsChanged = hosts.join(',') !== (current ?? []).join(',')
  // TES-450: without a new value only an admin may change the hosts of a stored secret.
  const hostsOnly = !!name && !value && canAdmin && hostsChanged
  const submit = async () => {
    setTouched(true)
    if (!NAME.test(finalName) || (!value && !hostsOnly)) return
    setBusy(true)
    try {
      await automationsApi(pid).putSecret(finalName, value || undefined, hostsChanged || !name ? hosts : undefined)
      toast.success(hostsOnly ? 'Hosts saved' : name ? 'Secret replaced' : 'Secret added')
      qc.invalidateQueries({ queryKey: autoKeys.secrets(pid) })
      onSaved?.(finalName)
      onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (o) reset(); onOpenChange(o) }}>
      <DialogContent className="sm:max-w-md" onOpenAutoFocus={() => reset()}>
        <DialogHeader>
          <DialogTitle>{name ? `Replace ${name}` : 'Add secret'}</DialogTitle>
          <DialogDescription>The value is encrypted and write-only: nobody can read it back, including you.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit() }}>
          {!name && (
            <div className="space-y-1.5">
              <Label htmlFor="secret-name">Name</Label>
              <Input id="secret-name" value={n} onChange={(e) => setN(e.target.value.toUpperCase())} onBlur={() => setTouched(true)} className="font-mono" placeholder="SLACK_WEBHOOK_URL" autoComplete="off" aria-invalid={!!nameError || undefined} aria-describedby="secret-name-err" />
              {nameError && <p id="secret-name-err" className="text-xs text-destructive">{nameError}</p>}
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="secret-value">Value</Label>
            <Textarea id="secret-value" value={value} onChange={(e) => setValue(e.target.value)} rows={3} className="font-mono text-xs [-webkit-text-security:disc]" autoComplete="off" spellCheck={false} placeholder={name && canAdmin ? 'Paste a new value, or leave empty to change only the hosts' : 'Paste the value'} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="secret-hosts">Allowed hosts</Label>
            <Input id="secret-hosts" value={hostsText} onChange={(e) => setHostsText(e.target.value)} className="font-mono text-xs" placeholder="api.example.com, *.example.com" autoComplete="off" spellCheck={false} aria-describedby="secret-hosts-help" />
            <p id="secret-hosts-help" className="text-xs text-muted-foreground">Steps may send this secret only to these hosts. A URL value always goes to its own host. {name && !canAdmin ? 'Changing the hosts needs the value too.' : ''}</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy || (!value && !hostsOnly) || (!name && !finalName)}>{busy && <Loader2 className="animate-spin" />}{hostsOnly ? 'Save hosts' : name ? 'Replace secret' : 'Add secret'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

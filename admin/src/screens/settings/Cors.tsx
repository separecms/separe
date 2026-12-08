import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Globe, Loader2, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import type { CorsOrigin } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { DataTable, type Column } from '@/components/app/data-table'
import { EmptyState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { ReadOnlyNotice, SettingsHeader } from './shared'
import { toastError } from '@/lib/toast'

const ORIGIN_RE = /^https?:\/\/[^/\s]+$/

export function CorsSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['cors', p.pid], queryFn: () => p.papi.get<{ origins: CorsOrigin[] }>('/cors').then((r) => r.origins), enabled: p.can('admin') })
  const [origin, setOrigin] = useState('')
  const [cred, setCred] = useState(false)
  const [busy, setBusy] = useState(false)
  const ro = !p.can('admin')
  const clean = origin.trim().replace(/\/$/, '')
  const err = clean && clean !== '*' && !ORIGIN_RE.test(clean) ? 'Use an origin like https://www.example.com (no path), or *' : ''
  const reload = () => qc.invalidateQueries({ queryKey: ['cors', p.pid] })
  const add = async () => {
    setBusy(true)
    try { await p.papi.send('/cors', { body: { origin: clean, allowCredentials: cred } }); toast.success(`${clean} allowed`); setOrigin(''); setCred(false); reload() } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const remove = async (o: CorsOrigin) => {
    if (!(await confirmDialog({ title: `Remove ${o.origin}?`, description: 'Browsers on this origin can no longer call the project API.', confirmLabel: 'Remove origin', destructive: true }))) return
    try { await p.papi.send(`/cors/${o.id}`, { method: 'DELETE' }); reload() } catch (e) { toastError(e) }
  }
  return (
    <div className="space-y-6">
      <SettingsHeader title="CORS origins" description={<>Browsers on these origins may call the project API. <code className="text-xs">*</code> allows anonymous reads from anywhere; credentials need an explicit origin.</>} />
      <ReadOnlyNotice />
      {!ro && (
        <form onSubmit={(e) => { e.preventDefault(); if (!err && clean) add() }} className="space-y-2 rounded-xl border p-4">
          <div className="flex flex-wrap items-center gap-3">
            <Input value={origin} onChange={(e) => setOrigin(e.target.value)} placeholder="https://www.example.com" aria-label="Origin" aria-invalid={!!err} className="min-w-60 flex-1 font-mono" />
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={cred} onCheckedChange={(v) => setCred(v === true)} />Allow credentials</label>
            <Button disabled={busy || !clean || !!err}>{busy ? <Loader2 className="animate-spin" /> : <Plus />}Add origin</Button>
          </div>
          {err && <p className="text-sm text-destructive">{err}</p>}
        </form>
      )}
      {!ro && (
        <DataTable label="CORS origins" rows={q.data} rowKey={(o) => o.id} maxHeight={null} hidePager loading={q.isLoading} error={q.error} onRetry={() => q.refetch()}
          empty={<EmptyState icon={Globe} title="No origins">Add your website's origin to call the API from the browser.</EmptyState>}
          columns={[
            { id: 'origin', header: 'Origin', className: 'font-mono text-sm [overflow-wrap:anywhere]', cell: (o) => o.origin },
            { id: 'credentials', header: 'Credentials', cell: (o) => (o.allowCredentials ? <Badge variant="outline" className="border-amber-500/40 text-amber-700 dark:text-amber-400">Allowed</Badge> : <span className="text-sm text-muted-foreground">No</span>) },
            { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (o) => <Button variant="ghost" size="icon-sm" aria-label={`Remove ${o.origin}`} onClick={() => remove(o)}><Trash2 /></Button> },
          ] satisfies Column<CorsOrigin>[]} />
      )}
    </div>
  )
}

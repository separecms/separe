// Moving a project to another organization, from the organization's project list and from the project's own
// Settings › General. One dialog: pick the organization, preview (a dry run), then transfer.
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight, ArrowRightLeft, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { describeError } from '@/lib/api'
import { canCreateIn, orgApi, orgKeys, quotaMessage, useOrganizations, type TransferResult } from '@/lib/organizations'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { EmptyState } from '@/components/app/common'
import { QuotaAlert } from './QuotaAlert'
import { confirmDialog } from '@/components/app/confirm'

function ErrorAlert({ error }: { error: unknown }) {
  if (!error) return null
  if (quotaMessage(error)) return <QuotaAlert error={error} />
  const d = describeError(error)
  return <Alert variant="destructive" role="alert"><AlertTitle>{d.title}</AlertTitle>{d.description && <AlertDescription>{d.description}</AlertDescription>}</Alert>
}

export function TransferDialog({ project, from, onClose, onDone }: { project: { id: string; name: string } | null; from: { id: string; name: string }; onClose: () => void; onDone?: () => void }) {
  const oid = from.id
  const org = from
  const qc = useQueryClient()
  const { refresh } = useAuth()
  const { orgs, superadmin } = useOrganizations()
  const targets = orgs.filter((o) => o.id !== oid && canCreateIn(o, superadmin))
  const [target, setTarget] = useState<string>('')
  const [preview, setPreview] = useState<TransferResult | null>(null)
  const [busy, setBusy] = useState<'preview' | 'transfer' | null>(null)
  const [error, setError] = useState<unknown>(null)
  const reset = () => { setTarget(''); setPreview(null); setError(null); setBusy(null) }
  const close = () => { reset(); onClose() }
  const targetOrg = targets.find((o) => o.id === target)
  const runPreview = async () => {
    if (!project || !target) return
    setBusy('preview'); setError(null); setPreview(null)
    try { setPreview(await orgApi.transfer(project.id, target, true)) } catch (e) { setError(e) } finally { setBusy(null) }
  }
  const run = async () => {
    if (!project || !targetOrg) return
    if (!(await confirmDialog({ title: `Transfer “${project.name}” to ${targetOrg.name}?`, confirmLabel: 'Transfer project',
      description: `The project leaves ${org.name}. From now on, ${targetOrg.name}'s administrators, modules and quotas apply to it.` }))) return
    setBusy('transfer'); setError(null)
    try {
      await orgApi.transfer(project.id, target, false)
      toast.success(`“${project.name}” moved to ${targetOrg.name}`)
      await Promise.all([refresh(), qc.invalidateQueries({ queryKey: ['organization'] }), qc.invalidateQueries({ queryKey: orgKeys.list }), qc.invalidateQueries({ queryKey: ['projects'] }), qc.invalidateQueries({ queryKey: ['project', project.id] })])
      close()
      onDone?.()
    } catch (e) { setError(e); setBusy(null) }
  }
  return (
    <Dialog open={!!project} onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg" data-testid="transfer-dialog">
        <DialogHeader><DialogTitle>Transfer {project?.name}</DialogTitle><DialogDescription>Move the project to another organization. You need to be a developer or administrator there.</DialogDescription></DialogHeader>
        {targets.length === 0 ? (
          <EmptyState icon={ArrowRightLeft} title="No organization to transfer to">You are not a developer or administrator in another organization.</EmptyState>
        ) : (
          <div className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="transfer-target">To organization</Label>
              <Select value={target} onValueChange={(v) => { setTarget(v); setPreview(null); setError(null) }}>
                <SelectTrigger id="transfer-target" className="w-full" data-testid="transfer-target"><SelectValue placeholder="Pick an organization" /></SelectTrigger>
                <SelectContent>{targets.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {preview && (
              <section aria-labelledby="transfer-preview" className="space-y-3 rounded-lg border bg-muted/30 p-4 text-sm" data-testid="transfer-preview">
                <h3 id="transfer-preview" className="font-medium">Preview (nothing changed yet)</h3>
                <p className="flex flex-wrap items-center gap-2"><span className="font-medium">{preview.from?.name ?? org.name}</span><ArrowRight className="size-4 text-muted-foreground" aria-label="to" /><span className="font-medium">{preview.to?.name ?? targetOrg?.name}</span></p>
                {!!preview.effects?.length && <ul className="list-disc space-y-1 pl-5 text-muted-foreground">{preview.effects.map((e, i) => <li key={i}>{e}</li>)}</ul>}
                {!!preview.warnings?.length && <ul className="space-y-1">{preview.warnings.map((w, i) => <li key={i} className="text-warning">{w.message}</li>)}</ul>}
              </section>
            )}
            <ErrorAlert error={error} />
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>Cancel</Button>
          {targets.length > 0 && (preview
            ? <Button onClick={run} disabled={busy !== null} data-testid="transfer-confirm">{busy === 'transfer' && <Loader2 className="animate-spin" />}Transfer project</Button>
            : <Button onClick={runPreview} disabled={!target || busy !== null} data-testid="transfer-preview-button">{busy === 'preview' && <Loader2 className="animate-spin" />}Preview transfer</Button>)}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

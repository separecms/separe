// The dry-run review dialog (changes + impact) before a live schema save.
import { AlertTriangle, DatabaseZap, Loader2 } from 'lucide-react'
import { kindsText } from '@/lib/integrity'
import type { SchemaSaveResult } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type Column } from '@/components/app/data-table'
import { ToneBadge } from '@/components/app/ToneBadge'

type Change = SchemaSaveResult['changes'][number] & { n: number }

/** TES-149: force is needed only when a breaking change makes existing documents fail (servers before 0.6: derived). */
export function needsForce(r: SchemaSaveResult | null): boolean {
  if (!r) return false
  if (typeof r.forceRequired === 'boolean') return r.forceRequired
  return r.breaking && Object.values(r.impact).some((i) => i.wouldFail > 0)
}

export function ReviewDialog({ result, onOpenChange, onConfirm, saving }: { result: SchemaSaveResult | null; onOpenChange: (o: boolean) => void; onConfirm: () => void; saving: boolean }) {
  const impact = Object.entries(result?.impact ?? {})
  const failing = impact.reduce((n, [, i]) => n + i.wouldFail, 0)
  const breaking = result?.changes.filter((c) => c.breaking).length ?? 0
  const force = needsForce(result)
  const di = result?.dataIntegrity // TES-514
  return (
    <Dialog open={!!result} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85svh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Review schema changes</DialogTitle>
          <DialogDescription>{result?.changes.length} change{result?.changes.length === 1 ? '' : 's'} · {breaking} breaking · saving creates version {(result?.version ?? 0) + 1}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
          {result?.breaking && (force ? (
            <Alert variant="destructive" data-testid="schema-review-force">
              <AlertTriangle />
              <AlertTitle>Breaking changes affect existing documents</AlertTitle>
              <AlertDescription>{`${failing} existing document${failing === 1 ? '' : 's'} would fail validation. They stay readable and appear in the invalid-documents report, but can't be published until fixed. Saving needs force.`}</AlertDescription>
            </Alert>
          ) : (
            <Alert className="border-amber-500/40 text-amber-800 dark:text-amber-300 [&>svg]:text-amber-600" data-testid="schema-review-warning">
              <AlertTriangle />
              <AlertTitle>Contains breaking changes</AlertTitle>
              <AlertDescription>No existing document fails with the new schema, so it saves without force. Website code that reads the changed fields may need an update.</AlertDescription>
            </Alert>
          ))}
          {di && di.added.issues > 0 && (
            <Alert className="border-amber-500/40 text-amber-800 dark:text-amber-300 [&>svg]:text-amber-600" data-testid="schema-review-data">
              <DatabaseZap />
              <AlertTitle>This change leaves {kindsText(di.addedKinds)} in stored documents</AlertTitle>
              <AlertDescription className="space-y-1">
                <p>After saving, {di.documents} stored document {di.documents === 1 ? 'version holds' : 'versions hold'} data this schema does not describe{Object.keys(di.types).length ? ` (${Object.entries(di.types).map(([t, x]) => `${t}: ${x.documents}`).join(', ')})` : ''}. Drafts and published versions count separately.</p>
                <p>Nothing is removed by saving: the values stay in the documents. Review and clean them up afterwards in the type's <strong className="font-medium">Data check</strong> tab, or rename a field instead of removing it to keep its values.</p>
              </AlertDescription>
            </Alert>
          )}
          {di && di.added.issues === 0 && di.documents > 0 && (
            <p className="text-sm text-muted-foreground" data-testid="schema-review-data-unchanged">{di.documents} stored document {di.documents === 1 ? 'version already holds' : 'versions already hold'} data the schema does not describe ({kindsText(di.kinds)}). This change adds none.</p>
          )}
          {result?.warnings?.filter((w) => w.code === 'fields_removed_with_data').map((w) => (
            <Alert key={w.code} className="border-amber-500/40 text-amber-800 dark:text-amber-300 [&>svg]:text-amber-600" data-testid="schema-review-removed">
              <AlertTriangle />
              <AlertTitle>Removed fields still hold values</AlertTitle>
              <AlertDescription>{w.counts
                ? `${Object.entries(w.counts).map(([path, n]) => `${path}: ${n} document${n === 1 ? '' : 's'}`).join(' · ')}. The values stay in the documents, but they are no longer in the form or the schema.`
                : w.message}</AlertDescription>
            </Alert>
          ))}
          <DataTable label="Schema changes" rows={(result?.changes ?? []).map((c, n) => ({ ...c, n }))} rowKey={(c) => String(c.n)} maxHeight={null} hidePager dense
            rowProps={(c) => ({ className: c.breaking ? 'bg-destructive/5' : undefined })}
            columns={[
              { id: 'impact', header: 'Impact', width: '6rem', cell: (c) => c.breaking ? <Badge variant="destructive">breaking</Badge> : <ToneBadge tone="ok">safe</ToneBadge> },
              { id: 'path', header: 'Path', className: 'font-mono text-xs [overflow-wrap:anywhere]', cell: (c) => c.path },
              { id: 'change', header: 'Change', className: 'text-muted-foreground', cell: (c) => c.kind.replace(/_/g, ' ') },
            ] satisfies Column<Change>[]} />
          {impact.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold">Impact on existing documents</h3>
              <DataTable label="Impact on existing documents" rows={impact} rowKey={([t]) => t} maxHeight={null} hidePager dense
                columns={[
                  { id: 'type', header: 'Type', className: 'font-medium', cell: ([t]) => t },
                  { id: 'documents', header: 'Documents', align: 'right', className: 'tabular-nums', cell: ([, i]) => i.documents },
                  { id: 'fail', header: 'Would fail', align: 'right', cell: ([, i]) => <span className={i.wouldFail ? 'font-medium text-destructive tabular-nums' : 'tabular-nums text-muted-foreground'}>{i.wouldFail}</span> },
                  { id: 'sample', header: 'Sample', showFrom: 'lg', className: 'max-w-56 truncate font-mono text-xs text-muted-foreground', cell: ([, i]) => <span title={i.sample.join(', ')}>{i.sample.join(', ') || '—'}</span> },
                ] satisfies Column<(typeof impact)[number]>[]} />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant={force ? 'destructive' : 'default'} disabled={saving} onClick={onConfirm}>{saving && <Loader2 className="animate-spin" />}{force ? 'Save anyway (force)' : 'Save schema'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

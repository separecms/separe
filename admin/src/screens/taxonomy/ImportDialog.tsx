// CSV / JSON import: pick or paste a file, server-side dry run → preview table + per-row error report → import.
import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CircleAlert, Download, FileUp, Loader2, Upload } from 'lucide-react'
import { describeError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type Column } from '@/components/app/data-table'
import { cn } from '@/lib/utils'
import type { ImportReport, TermTree, taxonomyApi } from '@/components/taxonomy/api'
import { saveBlob } from '@/lib/download'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'

type PreviewRow = ImportReport['rows'][number]

const ACTION: Record<string, { label: string; tone: Tone }> = {
  create: { label: 'New', tone: 'ok' },
  update: { label: 'Update', tone: 'info' },
  unchanged: { label: 'Same', tone: 'plain' },
  skip: { label: 'Skip', tone: 'bad' },
}

export function ImportDialog({ open, onOpenChange, tapi, tree, locales, canPublish, onImported }: {
  open: boolean; onOpenChange: (o: boolean) => void; tapi: ReturnType<typeof taxonomyApi>; tree?: TermTree
  locales: string[]; canPublish: boolean; onImported: (r: ImportReport) => void
}) {
  const [text, setText] = useState('')
  const [fileName, setFileName] = useState('')
  const [report, setReport] = useState<ImportReport | null>(null)
  const [publish, setPublish] = useState(canPublish)
  const [skipErrors, setSkipErrors] = useState(false)
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [drag, setDrag] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (!open) { setText(''); setFileName(''); setReport(null); setError(null); setSkipErrors(false) } }, [open])

  const body = (src = text) => {
    const trimmed = src.trim()
    if (trimmed.startsWith('[')) { try { return { rows: JSON.parse(trimmed) } } catch { /* fall through: treat as CSV */ } }
    return { csv: src }
  }
  const preview = async (src = text) => {
    if (!src.trim()) return
    setBusy('preview'); setError(null)
    try { setReport(await tapi.import({ ...body(src), dryRun: true, publish })) } catch (e) { setError(e); setReport(null) } finally { setBusy(null) }
  }
  const run = async () => {
    setBusy('import'); setError(null)
    try {
      const r = await tapi.import({ ...body(), publish, skipErrors })
      if (r.errors.length && !skipErrors) { setReport(r); return }
      onImported(r); onOpenChange(false)
    } catch (e) {
      // TES-744: an import that wrote nothing answers 422 terms_import_failed with the report: show its rows.
      const rep = (e as { code?: string; details?: ImportReport }).code === 'terms_import_failed' ? (e as { details?: ImportReport }).details : undefined
      if (rep?.rows) setReport(rep)
      setError(e)
    } finally { setBusy(null) }
  }
  const readFile = async (file: File) => {
    const t = await file.text()
    setText(t); setFileName(file.name); setReport(null)
    preview(t)
  }
  const template = () => {
    const tax = tree?.taxonomy
    const loc = (b: string) => (locales.length > 1 ? locales.map((l) => `${b}.${l}`) : [b])
    const header = ['code', 'slug', ...loc('title'), ...(tax?.hierarchical ? ['parent'] : []), ...loc('description'), 'order', ...(tax?.fields ?? [])]
    saveBlob('﻿' + header.join(',') + '\r\n', `${tax?.name ?? 'terms'}-template.csv`, 'text/csv')
  }
  const toWrite = report ? report.created + report.updated : 0
  const errorRows = new Set(report?.errors.map((e) => e.row))

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90svh] flex-col gap-4 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Import {tree?.taxonomy.title ?? 'terms'}</DialogTitle>
          <DialogDescription>
            CSV (comma, semicolon or tab) or a JSON array. Terms are matched by <code>code</code>, then <code>slug</code>: matches are updated, the rest created.
            Columns: <code>code</code>, <code>slug</code>, <code>title</code>{locales.length > 1 && <> or <code>title.{locales[0]}</code>, <code>title.{locales[1]}</code>…</>}{tree?.taxonomy.hierarchical && <>, <code>parent</code> (parent code or slug)</>}, <code>description</code>, <code>order</code>{tree?.taxonomy.fields.length ? <>, {tree.taxonomy.fields.map((f) => <code key={f} className="mr-1">{f}</code>)}</> : null}.
          </DialogDescription>
        </DialogHeader>

        {!report ? (
          <div className="space-y-3">
            <div onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)}
              onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) readFile(f) }}
              className={cn('flex flex-col items-center gap-2 rounded-xl border border-dashed p-6 text-center transition-colors', drag && 'border-foreground/40 bg-accent/40')}>
              <div className="flex size-10 items-center justify-center rounded-xl border bg-muted/50"><FileUp className="size-5 text-muted-foreground" /></div>
              <p className="text-sm font-medium">{fileName || 'Drop a .csv or .json file'}</p>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}><Upload />Choose file</Button>
                <Button size="sm" variant="ghost" onClick={template}><Download />Template</Button>
              </div>
              <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,.json,text/csv,application/json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) readFile(f); e.target.value = '' }} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="imp-text" className="text-xs">…or paste</Label>
              <Textarea id="imp-text" rows={6} className="font-mono text-xs" placeholder={`code,title,parent\nEU,Europe,\nSK,Slovakia,EU`} value={text} onChange={(e) => { setText(e.target.value); setFileName('') }} />
            </div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <ToneBadge tone="ok">{report.created} new</ToneBadge>
              <ToneBadge tone="info">{report.updated} updated</ToneBadge>
              <Badge variant="outline">{report.unchanged} unchanged</Badge>
              {report.skipped > 0 && <ToneBadge tone="bad">{report.skipped} with errors</ToneBadge>}
              {fileName && <span className="ml-auto truncate text-xs text-muted-foreground">{fileName}</span>}
            </div>
            {report.errors.length > 0 && (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertTitle>{report.errors.length} problem{report.errors.length === 1 ? '' : 's'} found</AlertTitle>
                <AlertDescription>
                  <ul className="mt-1 max-h-36 space-y-0.5 overflow-y-auto">
                    {report.errors.map((e, i) => <li key={i}><span className="font-mono text-xs">{e.row ? `row ${e.row}` : 'file'}{e.column ? ` · ${e.column}` : ''}</span> — {e.message}</li>)}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
            {report.warnings.length > 0 && (
              <Alert>
                <AlertTriangle />
                <AlertTitle>{report.warnings.length} warning{report.warnings.length === 1 ? '' : 's'}</AlertTitle>
                <AlertDescription><ul className="mt-1 max-h-24 space-y-0.5 overflow-y-auto">{report.warnings.map((w, i) => <li key={i}><span className="font-mono text-xs">{w.row ? `row ${w.row}` : 'file'}{w.column ? ` · ${w.column}` : ''}</span> — {w.message}</li>)}</ul></AlertDescription>
              </Alert>
            )}
            <DataTable label="Import preview" rows={report.rows} rowKey={(r) => String(r.row)} maxHeight={null} hidePager dense
              rowProps={(r) => ({ className: errorRows.has(r.row) ? 'bg-destructive/5' : undefined })}
              columns={[
                { id: 'row', header: 'Row', width: '3.5rem', align: 'right', className: 'font-mono text-xs text-muted-foreground tabular-nums', cell: (r) => r.row },
                { id: 'action', header: 'Action', width: '5rem', cell: (r) => <ToneBadge tone={ACTION[r.action].tone} className="h-5 px-1.5 text-[10px]">{ACTION[r.action].label}</ToneBadge> },
                { id: 'code', header: 'Code', className: 'font-mono text-xs', cell: (r) => r.code ?? '—' },
                { id: 'title', header: 'Title', className: 'max-w-56 truncate', cell: (r) => r.title || <span className="text-muted-foreground italic">untitled</span> },
                ...(tree?.taxonomy.hierarchical ? [{ id: 'parent', header: 'Parent', className: 'max-w-40 truncate font-mono text-xs text-muted-foreground', cell: (r) => r.parent ?? '—' } satisfies Column<PreviewRow>] : []),
              ] satisfies Column<PreviewRow>[]} />
          </div>
        )}

        {!!error && <Alert variant="destructive"><AlertDescription>{describeError(error).title}{describeError(error).description && <span className="block text-xs opacity-80">{describeError(error).description}</span>}</AlertDescription></Alert>}
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {canPublish && <Label className="flex items-center gap-2 font-normal"><Switch checked={publish} onCheckedChange={(v) => { setPublish(v); setReport(null) }} />Publish terms right away</Label>}
          {report && report.errors.length > 0 && <Label className="flex items-center gap-2 font-normal"><Switch checked={skipErrors} onCheckedChange={setSkipErrors} />Import valid rows, skip the rest</Label>}
        </div>
        <DialogFooter>
          {report ? <Button variant="outline" onClick={() => setReport(null)}>Back</Button> : <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>}
          {!report ? <Button disabled={!text.trim() || !!busy} onClick={() => preview()}>{busy === 'preview' && <Loader2 className="animate-spin" />}Preview</Button>
            : <Button disabled={!!busy || toWrite === 0 || (report.errors.length > 0 && !skipErrors)} onClick={run}>{busy === 'import' && <Loader2 className="animate-spin" />}{toWrite === 0 ? 'Nothing to import' : `Import ${toWrite} term${toWrite === 1 ? '' : 's'}`}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

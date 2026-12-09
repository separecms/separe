// TES-489: import a CSV file into a document type. Pick or drop the file → the server's dry run maps the columns
// (automatically by field name or title) and checks every row → change the mapping, the match field (update rows that
// exist), how references are found and whether to publish → check again → import. Everything runs on the server
// (POST /p/:pid/v1/data/upsert/:dataset with csv): one transaction through the write pipeline, with the person's permissions.
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Loader2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { api, ApiError } from '@/lib/api'
import { namedType } from '@/lib/schema'
import type { FieldDef, TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { csvImportStore } from './store'

interface Column { column: string; field: string | null; auto: boolean }
interface RowResult { row: number; id: string | null; action: 'create' | 'update' | 'error'; key: unknown; errors?: { column?: string; field?: string; code: string; message: string; hint?: string }[] }
interface Report { dryRun: boolean; columns: Column[]; total: number; created: number; updated: number; failed: number; rows: RowResult[]; preview?: Record<string, unknown>[] }

const MAX_BYTES = 10 * 1024 * 1024
const SKIP = '__skip__'
const BY_ID = '__id__'

/** The header row of CSV text (the delimiter the server detects: the most frequent of , ; and tab outside quotes). */
export function csvHeader(text: string): string[] {
  const line = text.replace(/^﻿/, '').split(/\r?\n/, 1)[0] ?? ''
  const count = (d: string) => { let n = 0, q = false; for (const ch of line) { if (ch === '"') q = !q; else if (ch === d && !q) n++ } return n }
  const delim = [',', ';', '\t'].reduce((best, d) => (count(d) > count(best) ? d : best), ',')
  const out: string[] = []
  let cell = '', q = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (q) { if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++ } else if (ch === '"') q = false; else cell += ch }
    else if (ch === '"' && !cell) q = true
    else if (ch === delim) { out.push(cell.trim()); cell = '' }
    else cell += ch
  }
  out.push(cell.trim())
  return out.filter(Boolean)
}

const rules = (f: FieldDef) => (f.validation == null ? [] : Array.isArray(f.validation) ? f.validation : [f.validation]) as { unique?: boolean }[]
/** Fields documents can be matched by (as the server checks them): `unique: true`, or a slug. */
export const uniqueFields = (t: TypeDef) => t.fields.filter((f) => !f.localized && f.hidden !== true && (f.type === 'slug' ? !rules(f).some((r) => r.unique === false) : ['string', 'text', 'email', 'url', 'number'].includes(f.type) && rules(f).some((r) => r.unique === true)))

export default function CsvImportDialog() {
  const state = csvImportStore.use()
  const p = useProject()
  const typeDef = state ? namedType(p.schema, state.type) : undefined
  return <Dialog open={!!state && !!typeDef} onOpenChange={(o) => { if (!o) csvImportStore.set(null) }}>{state && typeDef ? <ImportBody key={state.type} typeDef={typeDef} /> : null}</Dialog>
}

function ImportBody({ typeDef }: { typeDef: TypeDef }) {
  const p = useProject()
  const qc = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<{ name: string; text: string } | null>(null)
  const [drag, setDrag] = useState(false)
  const [mapping, setMapping] = useState<Record<string, string | null>>({})
  const [matchBy, setMatchBy] = useState<string>('')
  const [refs, setRefs] = useState<Record<string, string>>({})
  const [publish, setPublish] = useState(false)
  const [skipErrors, setSkipErrors] = useState(false)
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState<'check' | 'import' | null>(null)
  const unique = useMemo(() => uniqueFields(typeDef), [typeDef])
  const targets = useMemo(() => typeDef.fields.filter((f) => f.hidden !== true && f.readOnly !== true && f.type !== 'message' && f.type !== 'inverse').flatMap((f) => (f.localized
    ? [{ id: f.name, label: `${f.title ?? f.name} (${p.defaultLocale})` }, ...p.locales.filter((l) => l.id !== p.defaultLocale).map((l) => ({ id: `${f.name}.${l.id}`, label: `${f.title ?? f.name} (${l.id})` }))]
    : [{ id: f.name, label: f.title ?? f.name }])), [typeDef, p.locales, p.defaultLocale])
  const body = (dryRun: boolean) => ({
    type: typeDef.name, csv: file!.text, mapping, matchBy: matchBy || undefined, publish, skipErrors, dryRun,
    references: Object.fromEntries(Object.entries(refs).filter(([, v]) => v && v !== BY_ID)),
  })
  const url = `${p.papi.base}/data/upsert/${encodeURIComponent(p.ds)}`

  const check = async () => {
    if (!file) return
    setBusy('check'); setError(null)
    // A failed check keeps the last answer on screen, so the mapping can still be changed.
    try { setReport(await api<Report>(url, { body: body(true), tag: 'studio.csv.check' })) } catch (e) { setError(e) } finally { setBusy(null) }
  }
  // Check as soon as a file is picked and after every change of the options.
  useEffect(() => { if (file) void check() }, [file, JSON.stringify(mapping), matchBy, JSON.stringify(refs)]) // eslint-disable-line react-hooks/exhaustive-deps

  const pick = async (f?: File) => {
    if (!f) return
    if (f.size > MAX_BYTES) { toast.error('The file is too large', { description: 'Import at most 10 MB (1,000 rows) at a time.' }); return }
    setMapping({}); setRefs({}); setReport(null)
    setFile({ name: f.name, text: await f.text() })
  }
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDrag(false); void pick(e.dataTransfer.files?.[0]) }

  const run = async () => {
    setBusy('import'); setError(null)
    try {
      const r = await api<Report>(url, { body: body(false), tag: 'studio.csv.import' })
      toast.success(`Imported ${r.created + r.updated} ${r.created + r.updated === 1 ? 'row' : 'rows'}`, { description: [r.created && `${r.created} created`, r.updated && `${r.updated} updated`, r.failed && `${r.failed} skipped`].filter(Boolean).join(', ') || undefined })
      await qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds] })
      csvImportStore.set(null)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'csv_import_failed') { setError(e); void check() } else toastError(e)
    } finally { setBusy(null) }
  }

  // Before the first answer (or when the file maps to nothing yet): the header row, as the server will read it.
  const header = useMemo(() => (file ? csvHeader(file.text) : []), [file])
  const columns: Column[] = report?.columns ?? header.map((c) => ({ column: c, field: mapping[c] ?? null, auto: false }))
  const refFields = columns.map((c) => typeDef.fields.find((f) => f.name === c.field?.split('.')[0])).filter((f): f is FieldDef => !!f && (f.type === 'reference' || (f.type === 'array' && !!f.of?.every((m) => m.type === 'reference'))))
  const errorRows = report?.rows.filter((r) => r.action === 'error') ?? []
  const ok = report ? report.total - report.failed : 0
  return (
    <DialogContent className="flex max-h-[calc(100svh-2rem)] flex-col gap-4 sm:max-w-2xl" data-testid="csv-import-dialog">
      <DialogHeader>
        <DialogTitle>Import CSV into {typeDef.title ?? typeDef.name}</DialogTitle>
        <DialogDescription>Each row becomes a document. Columns map to fields by name; check the result before you import. Empty cells leave a field as it is.</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
        <div onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)} onDrop={onDrop}
          className={cn('flex flex-col items-center gap-2 rounded-lg border border-dashed p-4 text-center text-sm', drag && 'border-primary bg-primary/5')}>
          <FileSpreadsheet className="size-5 text-muted-foreground" />
          {file ? <p><span className="font-medium">{file.name}</span>{report && <span className="text-muted-foreground"> · {report.total} {report.total === 1 ? 'row' : 'rows'}</span>}</p> : <p className="text-muted-foreground">Drop a .csv file here (comma, semicolon or tab separated, header row first)</p>}
          <Button variant="outline" size="sm" onClick={() => input.current?.click()} data-testid="csv-import-pick"><Upload />{file ? 'Choose another file' : 'Choose a file'}</Button>
          <input ref={input} type="file" accept=".csv,text/csv,text/plain" hidden data-testid="csv-import-input" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = '' }} />
        </div>

        {error && !(error instanceof ApiError && error.code === 'csv_import_failed') ? (
          <p className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" /><span>{error instanceof ApiError ? <>{error.message}{error.hint ? <span className="block text-xs opacity-80">{error.hint}</span> : null}</> : String(error)}</span>
          </p>
        ) : null}

        {file && columns.length > 0 && (
          <>
            <section className="space-y-2">
              <h3 className="text-sm font-medium">Columns</h3>
              <ul className="divide-y rounded-lg border" data-testid="csv-import-columns">
                {columns.map((c) => (
                  <li key={c.column} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">{c.column}</span>
                    <span className="text-muted-foreground" aria-hidden>→</span>
                    <Select value={c.field ?? SKIP} onValueChange={(v) => setMapping((m) => ({ ...m, [c.column]: v === SKIP ? null : v }))}>
                      <SelectTrigger size="sm" className="w-48" aria-label={`Field for the column ${c.column}`}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={SKIP}><span className="text-muted-foreground">Skip this column</span></SelectItem>
                        <SelectItem value="_id">Document id</SelectItem>
                        {targets.map((t) => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </li>
                ))}
              </ul>
            </section>

            <section className="grid gap-3 sm:grid-cols-2">
              {/* TES-742: the whole row, so "Update the document with the same <field>" is not cut off. */}
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="csv-match">Rows that exist</Label>
                <Select value={matchBy || '__create__'} onValueChange={(v) => setMatchBy(v === '__create__' ? '' : v)}>
                  <SelectTrigger id="csv-match" size="sm" className="w-full" data-testid="csv-import-match"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__create__">Create every row as a new document</SelectItem>
                    {unique.map((f) => <SelectItem key={f.name} value={f.name}>Update the document with the same {f.title ?? f.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                {!unique.length && <p className="text-xs text-muted-foreground">To update existing documents, give a field "unique" in the schema (an email, a code).</p>}
              </div>
              {refFields.map((f) => {
                const target = namedType(p.schema, (f.to ?? f.of?.[0]?.to)?.[0]?.type ?? '')
                const options = target?.fields.filter((x) => ['string', 'email', 'slug', 'number', 'url'].includes(x.type) && !x.localized) ?? []
                return (
                  <div key={f.name} className="space-y-1.5">
                    <Label htmlFor={`csv-ref-${f.name}`}>{f.title ?? f.name}: cells name the {target?.title ?? 'document'} by</Label>
                    <Select value={refs[f.name] || BY_ID} onValueChange={(v) => setRefs((r) => ({ ...r, [f.name]: v }))}>
                      <SelectTrigger id={`csv-ref-${f.name}`} size="sm" className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={BY_ID}>Document id</SelectItem>
                        {options.map((x) => <SelectItem key={x.name} value={x.name}>{x.title ?? x.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                )
              })}
            </section>

            {report && <section className="space-y-2" aria-live="polite" data-testid="csv-import-check">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                {busy === 'check' ? <span className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="size-4 animate-spin" />Checking…</span>
                  : <span className="flex items-center gap-1.5"><CheckCircle2 className={cn('size-4', report.failed ? 'text-muted-foreground' : 'text-emerald-600')} />{report.created} new, {report.updated} updated</span>}
                {report.failed > 0 && <span className="flex items-center gap-1.5 text-destructive"><AlertTriangle className="size-4" />{report.failed} {report.failed === 1 ? 'row has' : 'rows have'} errors</span>}
              </div>
              {errorRows.length > 0 && (
                <ul className="max-h-48 space-y-1 overflow-y-auto rounded-lg border p-2 text-xs" data-testid="csv-import-errors">
                  {errorRows.slice(0, 100).map((r) => (
                    <li key={r.row}><span className="font-medium tabular-nums">Row {r.row}:</span> {r.errors?.map((e) => (e.field && !e.column ? `${e.field}: ${e.message}` : e.message)).join('; ')}</li>
                  ))}
                  {errorRows.length > 100 && <li className="text-muted-foreground">…and {errorRows.length - 100} more</li>}
                </ul>
              )}
              {report.preview && report.preview.length > 0 && (
                <details className="rounded-lg border text-xs">
                  <summary className="cursor-pointer px-3 py-2 text-sm">Preview of the first rows</summary>
                  <pre className="max-h-56 overflow-auto border-t bg-muted/30 p-3">{JSON.stringify(report.preview.slice(0, 5), null, 2)}</pre>
                </details>
              )}
            </section>}

            <section className="space-y-2">
              {p.can('content:publish') && <label className="flex items-center gap-2 text-sm"><Checkbox checked={publish} onCheckedChange={(v) => setPublish(v === true)} />Publish the imported documents</label>}
              {(report?.failed ?? 0) > 0 && <label className="flex items-center gap-2 text-sm"><Checkbox checked={skipErrors} onCheckedChange={(v) => setSkipErrors(v === true)} data-testid="csv-import-skip" />Skip the rows with errors and import the others</label>}
            </section>
          </>
        )}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={() => csvImportStore.set(null)}>Cancel</Button>
        <Button onClick={run} disabled={!report || busy !== null || ok === 0 || (report.failed > 0 && !skipErrors)} data-testid="csv-import-run">
          {busy === 'import' && <Loader2 className="animate-spin" />}Import {ok > 0 ? `${ok} ${ok === 1 ? 'row' : 'rows'}` : ''}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}

// TES-514: what the open document holds that the schema does not describe, the way Sanity's form shows it. A panel
// under the form lists the unknown fields (path and stored value) with Remove per field, Remove all and "Move to
// field…" (to an empty field that accepts the value), and the values that do not fit their field (wrong type, a value
// outside the options, a list item of a type the list no longer allows, a missing reference) with Reset value or
// Remove item. A field with such a value also says so in place (fields/InvalidValue.tsx).
// Every action is an ordinary edit of the draft: it goes through the editor's autosave, shows in History and can be
// restored. Nothing is removed until a person asks for it.
// Data: POST /data/integrity/:dataset/check with the document as the editor holds it, when the document or the schema
// version changes. Issues whose value has gone or changed since are dropped at once, without asking again.
import { useMemo, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, ChevronDown, CircleAlert, Crosshair, Trash2, TriangleAlert, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { fieldTitle } from '@/lib/schema'
import type { TypeDef } from '@/lib/types'
import { changedFields, integrityApi, integrityKeys, KIND_INFO, topOf, valueAt, valuePreview, withoutPaths, type IntegrityIssue } from '@/lib/integrity'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'

type AnyDoc = Record<string, any>
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (!!v && typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)

export interface DocumentIntegrity {
  /** Values the schema has no field for. */
  unknown: IntegrityIssue[]
  /** Values that do not fit their field, and list items their list does not allow. */
  invalid: IntegrityIssue[]
  /** Per unknown field (keyed path): the empty top-level fields that accept its value. */
  moveTargets: Record<string, string[]>
  /** The invalid values a field shows in place, by index path. */
  byPath: Map<string, IntegrityIssue>
}

const NONE: DocumentIntegrity = { unknown: [], invalid: [], moveTargets: {}, byPath: new Map() }

/**
 * The integrity issues of the document the editor holds. Asked once per stored revision and schema version; an issue
 * disappears as soon as its value is removed or edited in the form.
 */
export function useDocumentIntegrity(id: string, doc: AnyDoc | null, rev: string | undefined, enabled: boolean): DocumentIntegrity {
  const p = useProject()
  const held = useRef(doc)
  held.current = doc
  const q = useQuery({
    queryKey: integrityKeys.document(p.pid, p.ds, id, p.schemaVersion, rev ?? ''), enabled: enabled && !!doc, staleTime: 60_000, refetchOnWindowFocus: false, retry: false,
    queryFn: async () => {
      const sent = held.current
      if (!sent) return null
      return (await integrityApi(p.pid).check(p.ds, [sent])).results[0] ?? null
    },
  })
  const found = q.data
  return useMemo(() => {
    if (!found || !doc) return NONE
    const live = found.issues.filter((i) => {
      if (!i.fix || i.kind === 'missing_key') return false // keys are assigned by the next save
      const now = valueAt(doc, i.keyedPath)
      if (now === undefined) return false
      return i.valueTruncated || i.value === undefined || JSON.stringify(now) === JSON.stringify(i.value)
    })
    const unknown = live.filter((i) => i.kind === 'unknown_field')
    const invalid = live.filter((i) => i.kind !== 'unknown_field')
    return { unknown, invalid, moveTargets: found.moveTargets ?? {}, byPath: new Map(invalid.filter((i) => i.fix === 'unset').map((i) => [i.path, i])) }
  }, [found, doc])
}

/** The stored value of an issue: a short text inline, anything longer or structured as a scrollable block. */
export function StoredValue({ issue, className }: { issue: Pick<IntegrityIssue, 'value' | 'valueType' | 'valueTruncated'>; className?: string }) {
  if (issue.value === undefined) return null
  const structured = typeof issue.value === 'object' && issue.value !== null
  return (
    <pre data-testid="integrity-value" className={cn('max-h-32 overflow-auto rounded-md border bg-background/70 px-2 py-1.5 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-foreground/90', className)}>
      {valuePreview(issue.value, structured)}{issue.valueTruncated ? '\n… (cut)' : ''}
    </pre>
  )
}

const PATH = 'font-mono text-xs font-medium break-all'

export function DataIntegrityPanel({ typeDef, doc, integrity, readOnly, onField, onJump, className }: {
  typeDef: TypeDef; doc: AnyDoc; integrity: DocumentIntegrity; readOnly: boolean
  onField: (name: string, v: unknown) => void
  /** Scroll to a field of the form. */
  onJump: (path: string) => void
  className?: string
}) {
  const { unknown, invalid, moveTargets } = integrity
  if (!unknown.length && !invalid.length) return null

  /** Apply a new version of the document as edits of its top-level fields. */
  const commit = (next: AnyDoc) => { for (const [name, v] of changedFields(doc, next)) onField(name, v) }
  const remove = (issues: IntegrityIssue[], done: string) => {
    commit(withoutPaths(doc, issues.map((i) => i.keyedPath)))
    toast.success(done, { description: 'Saved with the draft. History keeps the previous version.' })
  }
  const removeAll = async () => {
    const n = unknown.length
    const ok = await confirmDialog({
      title: n === 1 ? 'Remove the unknown field?' : `Remove ${n} unknown fields?`, confirmLabel: n === 1 ? 'Remove' : `Remove ${n} values`, destructive: true,
      description: (
        <div className="space-y-2">
          <p>These values are removed from the draft. The published version changes when you publish, and History keeps the version before.</p>
          <ul className="max-h-40 space-y-0.5 overflow-y-auto rounded-md border bg-muted/40 p-2 font-mono text-xs" data-testid="unknown-fields-preview">{unknown.map((i) => <li key={i.keyedPath} className="break-all">{i.path}</li>)}</ul>
        </div>
      ),
    })
    if (ok) remove(unknown, n === 1 ? `Removed ${unknown[0].path}` : `Removed ${n} unknown fields`)
  }
  const move = (issue: IntegrityIssue, to: string) => {
    const next = withoutPaths(doc, [issue.keyedPath])
    next[to] = valueAt(doc, issue.keyedPath)
    commit(next)
    const target = typeDef.fields.find((f) => f.name === to)
    toast.success(`Moved ${issue.path} to ${target ? fieldTitle(target) : to}`, { description: 'Saved with the draft. History keeps the previous version.' })
    onJump(to)
  }
  const targetsOf = (issue: IntegrityIssue) => (moveTargets[issue.keyedPath] ?? []).filter((name) => isEmpty(doc[name]) && name !== topOf(issue.path))
    .map((name) => ({ name, title: fieldTitle(typeDef.fields.find((f) => f.name === name) ?? { name }) }))

  return (
    <div className={cn('space-y-4', className)} data-testid="data-integrity">
      {unknown.length > 0 && (
        <section aria-labelledby="unknown-fields-title" className="rounded-lg border border-amber-500/40 bg-amber-500/5" data-testid="unknown-fields">
          <header className="flex flex-wrap items-start gap-x-3 gap-y-2 px-3 py-3 sm:px-4">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
            <div className="min-w-0 flex-1 basis-56">
              <h3 id="unknown-fields-title" className="text-sm font-semibold">{unknown.length === 1 ? 'Unknown field found' : 'Unknown fields found'}</h3>
              <p className="mt-0.5 text-sm text-muted-foreground">This document holds {unknown.length === 1 ? 'a value' : `${unknown.length} values`} the schema has no field for. {unknown.length === 1 ? 'It is' : 'They are'} kept until you remove {unknown.length === 1 ? 'it' : 'them'}.</p>
            </div>
            {!readOnly && unknown.length > 1 && <Button type="button" variant="outline" size="sm" onClick={() => void removeAll()} data-testid="unknown-fields-remove-all"><Trash2 />Remove all</Button>}
          </header>
          <details className="group/info border-t border-amber-500/20 px-3 py-2 text-xs text-muted-foreground sm:px-4">
            <summary className="flex cursor-pointer list-none items-center gap-1 rounded font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-details-marker]:hidden"><ChevronDown className="size-3.5 -rotate-90 transition-transform group-open/info:rotate-0" aria-hidden />Developer info</summary>
            <div className="mt-1.5 space-y-1 pl-4.5">
              <p>{unknown.length === 1 ? 'This field is' : 'These fields are'} not defined in the schema of <code className="font-mono">{typeDef.name}</code>. Usually a field was removed or renamed, or the document was written with a schema that is not deployed here.</p>
              <p>If the data is still needed, add the field back to the schema. A renamed field keeps its data when it is renamed with <code className="font-mono">rename_field</code> instead of removed and added.</p>
            </div>
          </details>
          <ul className="divide-y divide-amber-500/20 border-t border-amber-500/20">
            {unknown.map((i) => {
              const targets = targetsOf(i)
              return (
                <li key={i.keyedPath} className="space-y-2 px-3 py-3 sm:px-4" data-testid="unknown-field" data-path={i.path}>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                    <code className={cn(PATH, 'min-w-0 flex-1 basis-40')}>{i.path}</code>
                    {i.valueType && <Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal text-muted-foreground">{i.valueType}</Badge>}
                    {!readOnly && (
                      <div className="flex flex-wrap gap-1.5">
                        {targets.length > 0 ? (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild><Button type="button" variant="outline" size="xs" data-testid="unknown-field-move"><ArrowRight />Move to field…</Button></DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="max-h-72 w-60 overflow-y-auto">
                              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Empty fields that accept this value</DropdownMenuLabel>
                              {targets.map((t) => <DropdownMenuItem key={t.name} onSelect={() => move(i, t.name)}><span className="min-w-0 flex-1 truncate">{t.title}</span><code className="font-mono text-[11px] text-muted-foreground">{t.name}</code></DropdownMenuItem>)}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : (
                          <Tooltip>
                            <TooltipTrigger asChild><span tabIndex={0} className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/60"><Button type="button" variant="outline" size="xs" disabled data-testid="unknown-field-move"><ArrowRight />Move to field…</Button></span></TooltipTrigger>
                            <TooltipContent className="max-w-64">No empty field of this type accepts the value.</TooltipContent>
                          </Tooltip>
                        )}
                        <Button type="button" variant="outline" size="xs" onClick={() => remove([i], `Removed ${i.path}`)} data-testid="unknown-field-remove" aria-label={`Remove ${i.path}`}><Trash2 />Remove</Button>
                      </div>
                    )}
                  </div>
                  <StoredValue issue={i} />
                </li>
              )
            })}
          </ul>
          {readOnly && <p className="border-t border-amber-500/20 px-3 py-2 text-xs text-muted-foreground sm:px-4">This document is read-only here, so the values cannot be removed.</p>}
        </section>
      )}

      {invalid.length > 0 && (
        <section aria-labelledby="invalid-values-title" className="rounded-lg border border-destructive/30 bg-destructive/5" data-testid="invalid-values">
          <header className="flex items-start gap-3 px-3 py-3 sm:px-4">
            <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
            <div className="min-w-0 flex-1">
              <h3 id="invalid-values-title" className="text-sm font-semibold">{invalid.length === 1 ? 'Invalid value' : 'Invalid values'}</h3>
              <p className="mt-0.5 text-sm text-muted-foreground">{invalid.length === 1 ? 'A stored value does' : `${invalid.length} stored values do`} not fit the schema. Set a valid value in the field, or reset it here.</p>
            </div>
          </header>
          <ul className="divide-y divide-destructive/15 border-t border-destructive/15">
            {invalid.map((i) => {
              const item = i.fix === 'remove_item'
              return (
                <li key={`${i.kind}:${i.keyedPath}`} className="space-y-2 px-3 py-3 sm:px-4" data-testid="invalid-value" data-path={i.path} data-kind={i.kind}>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                    <div className="min-w-0 flex-1 basis-40">
                      <code className={PATH}>{i.path}</code>
                      <p className="mt-0.5 text-xs text-muted-foreground">{KIND_INFO[i.kind].label}: {i.message}</p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <Button type="button" variant="ghost" size="xs" onClick={() => onJump(i.path)}><Crosshair />Show field</Button>
                      {!readOnly && <Button type="button" variant="outline" size="xs" data-testid="invalid-value-reset" aria-label={`${item ? 'Remove item' : 'Reset value'} ${i.path}`}
                        onClick={() => remove([i], item ? `Removed ${i.path}` : `Reset ${i.path}`)}>{item ? <Trash2 /> : <Undo2 />}{item ? 'Remove item' : 'Reset value'}</Button>}
                    </div>
                  </div>
                  <StoredValue issue={i} />
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </div>
  )
}

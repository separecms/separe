// TES-985: "Set a field…" on a field that names people or documents (a user field, a byline, a reference): replace one with
// another and keep the rest. "Replace" offers who the selected documents name now, so somebody who left can be picked too.
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useProject } from '@/lib/project'
import { useProjectMembers } from '@/lib/queries'
import { useLinkDocs } from '@/lib/links'
import { plural } from '@/lib/format'
import type { FieldDef } from '@/lib/types'
import { PropertyInput } from '@/fields/properties'
import { ErrorState } from '@/components/app/StateScreen'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'

export const canReplaceIn = (f: FieldDef | undefined) => !!f && (f.type === 'user' || f.type === 'byline' || f.type === 'reference')
/** What the field names, as the server's replace takes it: user ids, or document ids. */
const idsIn = (f: FieldDef, v: any): string[] => (Array.isArray(v) ? v : v ? [v] : [])
  .map((x: any) => (f.type === 'user' ? x?.id : f.type === 'byline' ? x?.person?._ref : x?._ref)).filter((x: unknown): x is string => typeof x === 'string')

export interface Replacement { from: string; with: unknown; out: boolean }
export const NO_REPLACEMENT: Replacement = { from: '', with: undefined, out: false }
/** The request's `replace`, or null while something is missing. */
export function replaceParam(f: FieldDef, r: Replacement): { from: string; with: string | null } | null {
  if (!r.from) return null
  if (r.out) return { from: r.from, with: null }
  const to = idsIn({ ...f, type: f.type === 'user' ? 'user' : 'reference' } as FieldDef, r.with)[0]
  return to && to !== r.from ? { from: r.from, with: to } : null
}

export function ReplacePerson({ field, ids, value, onChange }: { field: FieldDef; ids: string[]; value: Replacement; onChange: (r: Replacement) => void }) {
  const p = useProject()
  const people = field.type !== 'reference'
  const q = useQuery({
    queryKey: ['bulk-named', p.pid, p.ds, field.name, ids],
    // The draft counts when there is one: it is what the change edits.
    queryFn: () => p.papi.query<Record<string, any>[]>(p.ds, `*[_id in $ids]{_id, "v": ${field.name}}`, { ids: ids.flatMap((id) => { const b = id.replace(/^drafts\./, ''); return [b, `drafts.${b}`] }) }, 'raw'),
  })
  const found = useMemo(() => {
    const docs = new Map<string, any>()
    for (const d of q.data ?? []) { const b = String(d._id).replace(/^drafts\./, ''); if (d._id !== b || !docs.has(b)) docs.set(b, field.localized ? d.v?.[p.defaultLocale] : d.v) }
    const n = new Map<string, number>()
    for (const v of docs.values()) for (const id of new Set(idsIn(field, v))) n.set(id, (n.get(id) ?? 0) + 1)
    return [...n].sort((a, b) => b[1] - a[1])
  }, [q.data, field, p.defaultLocale])
  const members = useProjectMembers(p.pid)
  const links = useLinkDocs(field.type === 'user' ? [] : found.map(([id]) => id))
  const name = (id: string) => field.type === 'user'
    ? (() => { const m = members.data?.find((x) => x.id === id); return m?.name || m?.email || 'Somebody who left the project' })()
    : links.docs.get(id)?.title ?? 'A document you may not open'
  const target = { ...field, name: 'with', title: 'With', type: field.type === 'user' ? 'user' : 'reference', localized: false, multiple: false, options: field.type === 'user' ? { ...(field.options ?? {}), multiple: false } : field.options, required: false } as FieldDef
  if (q.error) return <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
  if (q.isLoading || (links.loading && found.length > 0)) return <Skeleton className="h-9 rounded-lg" role="status" aria-label="Loading who is there now" />
  if (!found.length) return <p className="text-sm text-muted-foreground" data-testid="bulk-replace-none">The selected documents name {people ? 'nobody' : 'nothing'} here yet.</p>
  return (
    <div className="grid gap-3" data-testid="bulk-replace">
      <div className="grid gap-1.5">
        <Label htmlFor="bulk-replace-from">Replace</Label>
        <Select value={value.from} onValueChange={(from) => onChange({ ...value, from })}>
          <SelectTrigger id="bulk-replace-from" className="w-full" data-testid="bulk-replace-from"><SelectValue placeholder={people ? 'Pick who is there now' : 'Pick what is there now'} /></SelectTrigger>
          <SelectContent>{found.map(([id, n]) => <SelectItem key={id} value={id}>{name(id)} <span className="text-muted-foreground">in {plural(n, 'document')}</span></SelectItem>)}</SelectContent>
        </Select>
      </div>
      {!value.out && (
        <div className="grid gap-1.5">
          <Label>With</Label>
          <div className="rounded-lg border border-input px-1 py-0.5 shadow-xs" data-testid="bulk-replace-with"><PropertyInput field={target} value={value.with} onChange={(w) => onChange({ ...value, with: w })} doc={{ _id: 'bulk' }} /></div>
        </div>
      )}
      <label className="flex items-center gap-2 text-sm"><Switch checked={value.out} onCheckedChange={(out) => onChange({ ...value, out })} data-testid="bulk-replace-out" />{people ? 'Take the person out instead' : 'Take it out instead'}</label>
    </div>
  )
}

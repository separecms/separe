// TES-522 (0.77): the panel of a linked view (the `databaseView` block of rich text): pick a database (a document type
// you can read) and one of its shared views. The block stores the view's id only ({ view }); the type is read back from
// the view. Personal views are not offered: other readers of the page could not see them.
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ErrorState } from '@/components/app/common'
import { linkedViewKey, useViews, viewsApi } from '@/screens/pages/api'
import { LAYOUTS } from '@/screens/pages/model'
import type { WidgetProps } from './context'

interface LinkedViewValue { _type?: string; _key?: string; view?: string; [k: string]: unknown }
const DEFAULT_ID = /^default\.([a-z][a-zA-Z0-9]{0,63})\.(table|board)$/

export function DatabaseViewInput({ value, onChange, id, readOnly }: WidgetProps<LinkedViewValue>) {
  const p = useProject()
  const current = typeof value?.view === 'string' ? value.view : ''
  const types = useMemo(() => p.schema.types.filter((t) => t.type === 'document' && !t.singleton && !t.name.startsWith('separe.') && p.canReadType(t.name))
    .sort((a, b) => (a.title || a.name).localeCompare(b.title || b.name)), [p.schema]) // eslint-disable-line react-hooks/exhaustive-deps
  // The type of the view the block names: in a default view's id, else read with the view.
  const fromId = DEFAULT_ID.exec(current)?.[1]
  const viewQ = useQuery({ queryKey: linkedViewKey(p.pid, p.ds, current), queryFn: () => viewsApi(p).get(current), enabled: !!current, staleTime: 30_000, retry: false })
  const [type, setType] = useState<string>(fromId ?? '')
  useEffect(() => { if (!type && viewQ.data?.type) setType(viewQ.data.type) }, [viewQ.data?.type]) // eslint-disable-line react-hooks/exhaustive-deps
  const known = types.some((t) => t.name === type)
  const viewsQ = useViews(p, type, known)
  const listedShared = (viewsQ.data ?? []).filter((v) => !v.personal)
  // The block's view stays a choice also when the type no longer lists it (a default view once the type has shared views).
  const kept = viewQ.data && viewQ.data.type === type && !viewQ.data.personal && !listedShared.some((v) => v.id === current) ? [viewQ.data] : []
  const shared = [...listedShared, ...kept]
  const gone = !!current && !fromId && viewQ.error instanceof ApiError && viewQ.error.status === 404
  const layout = (k: string) => LAYOUTS.find((l) => l.id === k)?.label ?? k
  const pickType = (name: string) => {
    setType(name)
    // TES-522: the block's own filters and sort belong to the old type's fields: they go with its view.
    if (current || value?.filter || value?.sort) { const { view: _old, filter: _f, sort: _s, filterMode: _m, ...rest } = value ?? {}; onChange(rest) }
  }
  return (
    <div className="space-y-4" data-testid="linked-view-input">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-type`}>Database</Label>
        <Select value={known ? type : ''} onValueChange={pickType} disabled={readOnly}>
          <SelectTrigger id={`${id}-type`} className="w-full" data-testid="linked-view-type"><SelectValue placeholder="Choose a document type" /></SelectTrigger>
          <SelectContent>{types.map((t) => <SelectItem key={t.name} value={t.name}>{t.title || t.name}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-view`}>View</Label>
        {!known ? <p className="text-sm text-muted-foreground">{current && viewQ.isLoading ? <><Loader2 className="mr-1.5 inline size-3.5 animate-spin" />Loading…</> : 'Choose a database first.'}</p>
          : viewsQ.error ? <ErrorState size="compact" error={viewsQ.error} onRetry={() => viewsQ.refetch()} />
          : viewsQ.isLoading ? <p className="text-sm text-muted-foreground"><Loader2 className="mr-1.5 inline size-3.5 animate-spin" />Loading the views…</p>
          : (
            <Select value={shared.some((v) => v.id === current) ? current : ''} onValueChange={(v) => onChange({ ...value, _type: value?._type ?? 'databaseView', view: v })} disabled={readOnly}>
              <SelectTrigger id={`${id}-view`} className="w-full" data-testid="linked-view-view"><SelectValue placeholder="Choose a view" /></SelectTrigger>
              <SelectContent>{shared.map((v) => <SelectItem key={v.id} value={v.id}>{v.name} <span className="text-muted-foreground">· {layout(v.kind)}</span></SelectItem>)}</SelectContent>
            </Select>
          )}
        {gone && <p className="text-xs text-destructive" role="alert">The view this block showed is not available any more: choose another.</p>}
      </div>
      <p className="text-xs text-muted-foreground">The block shows the view's rows in its layout, with a link to the full view. Everyone reads it with their own access: people who cannot read the database see a placeholder. Only shared views are listed. Filter and Sort in the block's header change this block only (“This page” is the page it sits in); change the view's own filters and columns in the database itself.</p>
    </div>
  )
}

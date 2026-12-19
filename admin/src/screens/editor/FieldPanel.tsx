// A panel of the editor layout (the `editor` option's `panels`, src/editor/layout.ts): a titled group of fields that folds,
// in the sidebar (compact: a heading row and the fields under it, like Gutenberg's sidebar panels) or below the article
// or the form (a section in the reading column). Whether it is open is remembered per browser, per type and panel; the
// schema's `collapsed` is where it starts. A jump to one of its fields (the issues list, a link) opens it, and the
// header counts the errors inside while it is closed.
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import type { FieldDef, TypeDef } from '@/lib/types'
import { pathSegments } from '@/lib/schema'
import { storage } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import { useForm, issuesUnder } from '@/fields/context'
import { FieldGrid, Reveal } from '@/fields/Field'

export interface PanelView { name: string; title: string; description?: string; collapsed: boolean; position: 'sidebar' | 'below'; fields: FieldDef[] }

/**
 * A choice remembered per browser, stored only when the person makes it: until then the default applies (a schema's
 * `collapsed` that changes later still counts for everyone who never folded the panel).
 */
export function useChoice<T>(key: string, initial: T) {
  const [v, setV] = useState<T>(() => storage.get(key, initial))
  const set = useCallback((next: T) => { setV(next); storage.set(key, next) }, [key])
  return [v, set] as const
}

/** Open or closed, remembered per browser; a jump to a field inside opens it. */
export function usePanelOpen(typeName: string, panel: { name: string; collapsed: boolean; fields: { name: string }[] }) {
  const f = useForm()
  const [open, setOpen] = useChoice(`editor.panel.${typeName}.${panel.name}`, !panel.collapsed)
  const names = panel.fields.map((x) => x.name).join(',')
  useEffect(() => {
    const top = f.focus ? String(pathSegments(f.focus.path)[0] ?? '') : ''
    if (top && names.split(',').includes(top)) setOpen(true)
  }, [f.focus?.n]) // eslint-disable-line react-hooks/exhaustive-deps
  return [open, setOpen] as const
}

export function FieldPanel({ typeDef, panel, doc, onField, testId, after }: {
  typeDef: TypeDef; panel: PanelView; doc: Record<string, any>; onField: (name: string, v: unknown) => void; testId?: string
  /** Shown under the fields while open. */
  after?: ReactNode
}) {
  const f = useForm()
  const id = useId()
  const [open, setOpen] = usePanelOpen(typeDef.name, panel)
  const errors = useMemo(() => panel.fields.flatMap((x) => issuesUnder(f.issueMap, x.name)).filter((i) => i.level === 'error').length, [f.issueMap, panel.fields])
  const side = panel.position === 'sidebar'
  return (
    <section aria-labelledby={`${id}-h`} data-testid={testId ?? `editor-panel-${panel.name}`} data-panel={panel.name} data-position={panel.position} data-open={open || undefined}
      className={side ? 'border-b last:border-b-0' : 'rounded-lg border bg-card'}>
      <h3 id={`${id}-h`} className="m-0">
        <button type="button" aria-expanded={open} aria-controls={`${id}-c`} onClick={() => setOpen(!open)} data-testid="editor-panel-toggle"
          className={cn('flex w-full items-center gap-2 text-left font-medium outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
            side ? 'h-11 px-4 text-sm' : 'h-12 rounded-lg px-4 text-sm')}>
          <span className="min-w-0 flex-1 truncate">{panel.title}</span>
          {!open && errors > 0 && <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-destructive text-[10px] text-white" aria-label={`${errors} ${errors === 1 ? 'error' : 'errors'}`}>{errors}</span>}
          <ChevronRight aria-hidden className={cn('size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
        </button>
      </h3>
      <Reveal show={open}>
        <div id={`${id}-c`} className={side ? 'space-y-5 px-4 pt-1 pb-5' : 'space-y-6 border-t px-4 pt-4 pb-5 sm:px-5'}>
          {panel.description && <p className="text-xs text-muted-foreground">{panel.description}</p>}
          <FieldGrid fields={panel.fields} value={doc} path="" top fieldsets={typeDef.fieldsets} onFieldChange={onField} />
          {after}
        </div>
      </Reveal>
    </section>
  )
}

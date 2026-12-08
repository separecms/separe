// TES-482 (N2): a rollup or a formula in the editor: read-only. The document holds no value for it; the value is
// read with one query through the reader's own query path (so a rollup counts only what this person may read), with
// the compiled expression the resolved schema carries (`groq`). It refreshes when the document saves (the key holds
// its revision) and when related documents change through the links cache (linksKey). A tooltip says how it is
// computed and that it is changed in the schema, not here. Form mode shows a bordered box, a Notion-style page a
// property row (`variant="property"`).
import { useQuery } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import { computedKey } from '@/lib/links'
import { baseId, fieldTitle } from '@/lib/schema'
import type { FieldDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useForm, type WidgetProps } from './context'
import { ComputedValue, computedExplanation } from './properties/computed'

export function ComputedInput({ field, id, variant }: WidgetProps) {
  const f = useForm()
  const def = field as FieldDef
  const own = baseId(String(f.doc?._id ?? ''))
  const rev = String(f.doc?._rev ?? f.doc?._updatedAt ?? '')
  const groq = typeof def.groq === 'string' && def.groq ? def.groq : null
  const q = useQuery({
    queryKey: computedKey(f.pid, f.ds, own, def.name, rev, groq ?? ''), enabled: !!own && !!groq,
    queryFn: () => f.papi.query<{ v?: unknown } | null>(f.ds, `*[_id == $id][0]{"v": ${groq}}`, { id: own }, 'drafts', 'studio.editor.computed'),
  })
  const property = variant === 'property'
  const title = fieldTitle(def)
  const fieldsOf = (name: string) => { const x = f.typeDef?.fields?.find((y) => y.name === name); return x ? fieldTitle(x) : name }
  const how = computedExplanation(def, fieldsOf)
  const body = !groq ? <span className="text-sm text-destructive" role="alert">This {def.type} does not compute: fix it in Schema.</span>
    : !own ? <span className="text-sm text-muted-foreground/70">Shown once the document is saved</span>
    : q.isLoading ? <Skeleton className="h-5 w-16" aria-label={`Computing ${title}`} />
    : q.error ? <span className="text-sm text-destructive" role="alert">Could not compute {title.toLowerCase()}.</span>
    : <ComputedValue field={def} value={q.data?.v ?? null} empty={property ? 'Empty' : 'No value'} />
  const info = (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" aria-label={`How ${title} is computed`} data-testid="computed-info"
          className="shrink-0 rounded-sm p-0.5 text-muted-foreground/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
          <Info className="size-3.5" aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-72 text-left" data-testid="computed-tooltip">
        <div className="space-y-1">
          <p className="font-medium break-words">{how}</p>
          <p className="opacity-80">Computed when it is read, from {def.type === 'rollup' ? 'the related documents you can see' : 'this document\'s fields'}. It cannot be edited here; change how it is computed in Schema.</p>
        </div>
      </TooltipContent>
    </Tooltip>
  )
  return (
    <div id={id} data-testid="computed-input" data-computed={def.name} aria-readonly="true"
      className={cn('flex min-w-0 items-center gap-1.5', property ? 'min-h-8 px-2' : 'min-h-10 rounded-lg border bg-muted/20 px-2.5 py-2')}>
      <div className="min-w-0 flex-1 text-sm">{body}</div>
      {info}
    </div>
  )
}

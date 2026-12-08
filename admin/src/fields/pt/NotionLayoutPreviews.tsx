// TES-723: how the layout blocks look while editing rich text (src/schema/fields/types/notion-layout.ts on the server):
// columns side by side (stacked when the text column is narrow, as on the website), an equation rendered (KaTeX, loaded
// on demand), a button as the reader sees it with where it goes, and a breadcrumb as the page's trail in its page tree.
// Columns are edited in the side panel (each column is rich text of its own); the others too, with a double click or Edit.
import type { CSSProperties } from 'react'
import { ChevronRight, Columns3, Pencil, Sigma } from 'lucide-react'
import { Button, buttonVariants } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { documentTypes } from '@/lib/schema'
import { useTreeTrail } from '@/components/tree/EditorTree'
import type { TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useForm } from '../context'
import { useRefDocs } from '../properties/refs'
import { ReadOnlyText } from './NotionBlockPreviews'
import { useMath } from './math'
import { buttonStyle, columnsOf } from './notion'

type Obj = Record<string, any>
/** Clicks on these controls stay with them (the block's own double click opens its panel). */
const own = { onMouseDown: (e: React.MouseEvent) => e.stopPropagation(), onDoubleClick: (e: React.MouseEvent) => e.stopPropagation() }

// ------------------------------------------------------------------------------------------------ columns

export function ColumnsBlock({ value, onEdit, readOnly, title }: { value: Obj; onEdit: () => void; readOnly?: boolean; title: string }) {
  const cols = columnsOf(value)
  return (
    <div className="@container rounded-lg p-1 pr-24" data-testid="pt-columns-preview" data-columns={cols.length}>
      <div className="grid gap-3 @lg:[grid-template-columns:repeat(var(--cols),minmax(0,1fr))]" style={{ '--cols': Math.max(cols.length, 1) } as CSSProperties}>
        {cols.map((c, i) => {
          const body: Obj[] = Array.isArray(c?.body) ? c.body : []
          return (
            <div key={String(c?._key ?? i)} className="min-w-0 rounded-md border border-dashed border-border/70 p-2.5" data-testid="pt-column" aria-label={`Column ${i + 1}`} role="group">
              {body.length ? <ReadOnlyText blocks={body} /> : <p className="text-sm text-muted-foreground">Empty column</p>}
            </div>
          )
        })}
      </div>
      {cols.length === 0 && <p className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground"><Columns3 className="size-4" aria-hidden />{title}: no columns yet.</p>}
      {!readOnly && <Button type="button" size="sm" variant="ghost" className="mt-1 h-7 text-muted-foreground" onClick={onEdit} data-testid="pt-columns-edit" {...own}><Pencil />Edit columns</Button>}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ equation

/** An equation as MathML (KaTeX), its source when it cannot be read, a prompt when it is empty. */
export function MathView({ latex, className }: { latex: string; className?: string }) {
  const m = useMath(latex)
  if (m.state === 'empty') return <p className={cn('flex items-center gap-2 text-sm text-muted-foreground', className)}><Sigma className="size-4" aria-hidden />Empty equation</p>
  if (m.state === 'loading') return <Skeleton className={cn('mx-auto h-10 w-48', className)} aria-label="Loading the equation" />
  if (m.state === 'error') return (
    <div className={cn('space-y-1', className)} data-testid="pt-equation-error">
      <pre className="overflow-x-auto font-mono text-[13px] whitespace-pre-wrap">{latex}</pre>
      <p className="text-xs text-destructive" role="alert">{m.message}</p>
    </div>
  )
  // KaTeX writes the markup and escapes the source (trust: false): no HTML from the text gets through.
  return <div className={cn('overflow-x-auto overflow-y-hidden py-1 text-center text-lg [&_math]:mx-auto', className)} data-testid="pt-equation-math" dangerouslySetInnerHTML={{ __html: m.html }} />
}

export function EquationBlock({ value, onEdit, readOnly }: { value: Obj; onEdit: () => void; readOnly?: boolean }) {
  const latex = typeof value?.latex === 'string' ? value.latex : ''
  return (
    <div className="rounded-lg px-3 py-3 pr-24" data-testid="pt-equation-preview">
      {latex.trim() || readOnly ? <MathView latex={latex} /> : (
        <button type="button" onClick={onEdit} {...own} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
          <Sigma className="size-4" aria-hidden />Add a TeX equation
        </button>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ button

/** Where a button's link goes, for people: a page's title, a URL, an address. */
function useLinkTarget(link: Obj | undefined): string {
  const f = useForm()
  const ref: string | undefined = link?.kind === 'internal' || link?.kind === 'file' ? link?.reference?._ref : undefined
  const docs = useRefDocs(ref && link?.kind === 'internal' ? [ref] : [], documentTypes(f.schema), f.locale)
  if (!link || typeof link !== 'object') return ''
  if (link.kind === 'internal' && ref) return `${docs.docs.get(ref)?.title ?? (docs.loading ? '…' : ref)}${link.anchor ? ` #${link.anchor}` : ''}`
  if (link.kind === 'file') return ref ? 'A file from the library' : ''
  if (link.kind === 'anchor') return link.anchor ? `#${link.anchor}` : ''
  return typeof link.href === 'string' ? link.href : ''
}

export function ButtonBlock({ value, onEdit, readOnly }: { value: Obj; onEdit: () => void; readOnly?: boolean }) {
  const label = typeof value?.label === 'string' ? value.label.trim() : ''
  const style = buttonStyle(value?.style)
  const target = useLinkTarget(value?.link)
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg px-1 py-1.5 pr-24" data-testid="pt-button-preview" data-style={style.value}>
      <span className={cn(buttonVariants({ variant: style.variant }), 'pointer-events-none max-w-full')} aria-hidden={!label}>
        <span className="truncate">{label || 'Button'}</span>
      </span>
      <span className={cn('min-w-0 truncate text-xs', target ? 'text-muted-foreground' : 'text-destructive')}>
        {target ? <>Goes to <span className="font-medium text-foreground/80">{target}</span></> : 'No link yet'}
      </span>
      {!label && !readOnly && <Button type="button" size="sm" variant="ghost" className="h-7 text-muted-foreground" onClick={onEdit} {...own}><Pencil />Set the label</Button>}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ breadcrumb

/** The open page's trail in its page tree (the same the website projects with separe::ancestors). */
export function BreadcrumbBlock() {
  const f = useForm()
  const typeDef: TypeDef | undefined = f?.typeDef
  const id = typeof f?.doc?._id === 'string' ? f.doc._id.replace(/^drafts\./, '') : ''
  const lang = typeof f?.doc?._lang === 'string' ? f.doc._lang : undefined
  const tree = !!typeDef?.tree && !!id
  const trail = useTreeTrail(typeDef ?? ({ name: '' } as TypeDef), id, tree ? lang : null)
  const current = typeof f?.doc?.title === 'string' && f.doc.title.trim() ? f.doc.title.trim() : 'This page'
  return (
    <nav aria-label="Breadcrumb" className="rounded-lg px-2 py-1.5 pr-24" data-testid="pt-breadcrumb-preview">
      {!tree ? (
        <p className="text-sm text-muted-foreground">Breadcrumb: shows the page's place in its page tree. This type has no page tree, so only the page shows.</p>
      ) : trail.q.isLoading ? (
        <Skeleton className="h-5 w-56" aria-label="Loading the page's place" />
      ) : (
        <ol className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
          {trail.ancestors.map((a) => (
            <li key={a.id} className="flex min-w-0 items-center gap-1"><span className="max-w-48 truncate">{a.title || 'Untitled'}</span><ChevronRight className="size-3.5 shrink-0" aria-hidden /></li>
          ))}
          <li aria-current="page" className="max-w-56 truncate font-medium text-foreground">{current}</li>
          {trail.ancestors.length === 0 && <li className="text-xs">(a top-level page: the trail grows when it moves under another page)</li>}
        </ol>
      )}
    </nav>
  )
}

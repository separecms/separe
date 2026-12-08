// Settings › Structure, Checks tab: the validator's problems and warnings for the Structure in use (or the edited one)
// and its coverage: the document types editors can reach from Content and the ones they cannot.
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Braces, ChevronRight, CircleCheck, Inbox, Layers, Settings2, TriangleAlert } from 'lucide-react'
import { useProject } from '@/lib/project'
import { namedType } from '@/lib/schema'
import { typeIcon } from '@/lib/icons'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'
import type { StructureCoverage, StructureIssue } from '@/components/structure/api'
import { StructureProblems } from '@/components/structure/Problems'

type Unreached = StructureCoverage['unreached'][number]

export function StructureChecks({ coverage, issues, loading, onShowJson }: { coverage: StructureCoverage | undefined; issues: StructureIssue[]; loading: boolean; onShowJson: (path: string) => void }) {
  if (loading && !coverage) return <div className="space-y-3"><Skeleton className="h-20 w-full" /><Skeleton className="h-40 w-full" /></div>
  return (
    <div className="space-y-6" data-testid="structure-checks">
      <section aria-labelledby="checks-validation" className="space-y-2">
        <h3 id="checks-validation" className="text-sm font-semibold">Validation</h3>
        {issues.length
          ? <StructureProblems problems={issues} title={`${issues.length} problem${issues.length === 1 ? '' : 's'} or warning${issues.length === 1 ? '' : 's'}`} />
          : <p className="flex items-center gap-2 rounded-lg border px-3 py-2.5 text-sm text-muted-foreground"><CircleCheck className="size-4 text-emerald-600" />No problems: every item is valid against the current schema.</p>}
      </section>
      {coverage && <Coverage coverage={coverage} onShowJson={onShowJson} />}
    </div>
  )
}

function Coverage({ coverage, onShowJson }: { coverage: StructureCoverage; onShowJson: (path: string) => void }) {
  const p = useProject()
  const [open, setOpen] = useState(false)
  const singletons = coverage.unreached.filter((u) => u.singleton)
  const forms = coverage.unreached.filter((u) => !u.singleton && u.form)
  const other = coverage.unreached.filter((u) => !u.singleton && !u.form)
  const reached = coverage.reached.length
  return (
    <section aria-labelledby="checks-coverage" className="space-y-3" data-testid="structure-coverage">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="checks-coverage" className="text-sm font-semibold">Coverage</h3>
        <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground tabular-nums">{reached}</span> of {coverage.documentTypes} document types are reachable from Content</p>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden><div className="h-full rounded-full bg-primary" style={{ width: `${coverage.documentTypes ? (reached / coverage.documentTypes) * 100 : 100}%` }} /></div>
      {!coverage.unreached.length && <p className="flex items-center gap-2 text-sm text-muted-foreground"><CircleCheck className="size-4 text-emerald-600" />Every document type has a place in Content.</p>}
      {other.length > 0 && (
        <Group icon={TriangleAlert} tone="warning" title={`Not in the Structure (${other.length})`}
          hint={<>Editors cannot open these from Content (only from search or a direct link). Add <code>S.documentTypeListItem('…')</code> or <code>...S.documentTypeListItems()</code>, or leave them out on purpose.</>}
          items={other} />
      )}
      {singletons.length > 0 && (
        <Group icon={Settings2} tone="warning" title={`Singletons not in the Structure (${singletons.length})`}
          hint={<>One document each; add <code>S.document().schemaType('…')</code> so editors find them.</>} items={singletons} />
      )}
      {forms.length > 0 && (
        <Group icon={Inbox} tone="muted" title={`Form submissions (${forms.length})`}
          hint={<>Submissions are read in <Link className="underline underline-offset-4" to={p.to('submissions')}>Submissions</Link>. The default Structure leaves form types out; a custom one may list them.</>} items={forms} />
      )}
      {reached > 0 && (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger className="flex items-center gap-1 rounded text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
            <ChevronRight className={cn('size-4 transition-transform', open && 'rotate-90')} />Reachable types and the items that list them ({reached})
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="mt-2 divide-y rounded-lg border">
              {coverage.reached.map((r) => (
                <li key={r.type} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                  <TypeLink type={r.type} />
                  <span className="ml-auto flex flex-wrap gap-1">
                    {r.paths.map((path) => (
                      <button key={path} type="button" onClick={() => onShowJson(path)} className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
                        <Braces className="size-3" />{path}
                      </button>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
    </section>
  )
}

function Group({ icon: Icon, tone, title, hint, items }: { icon: typeof Layers; tone: 'warning' | 'muted'; title: string; hint: ReactNode; items: Unreached[] }) {
  return (
    <div className="rounded-lg border">
      <div className="flex gap-2.5 border-b px-3 py-2.5">
        <Icon className={cn('mt-0.5 size-4 shrink-0', tone === 'warning' ? 'text-amber-600' : 'text-muted-foreground')} />
        <div className="min-w-0 space-y-0.5"><p className="text-sm font-medium">{title}</p><p className="text-xs text-muted-foreground">{hint}</p></div>
      </div>
      <ul className="flex flex-wrap gap-1.5 p-3">
        {items.map((u) => <li key={u.type}><TypeLink type={u.type} title={u.title} badge={u.singleton ? 'singleton' : undefined} /></li>)}
      </ul>
    </div>
  )
}

function TypeLink({ type, title, badge }: { type: string; title?: string; badge?: string }) {
  const p = useProject()
  const Icon = typeIcon(namedType(p.schema, type))
  return (
    <Link to={p.to('schema', type)} title={`Open ${type} in Schema`} data-testid={`coverage-type-${type}`}
      className="inline-flex min-w-0 items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50">
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{title ?? type}</span>
      {title && <code className="font-mono text-[11px] text-muted-foreground">{type}</code>}
      {badge && <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">{badge}</Badge>}
    </Link>
  )
}

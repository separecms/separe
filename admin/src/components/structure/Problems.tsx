// TES-343: Structure problems listed one by one (path, message, hint) with a link to the docs on fixing them in code.
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { BookOpen, CircleAlert, TriangleAlert } from 'lucide-react'
import { useProject } from '@/lib/project'
import { docSlug } from '@/lib/docs'
import { cn } from '@/lib/utils'
import type { StructureIssue } from './api'

export const STRUCTURE_DOCS_ANCHOR = 'problems-and-stale-items'

/** Link to the Structure guide's section on problems (served in Help). */
export function StructureDocsLink({ className, children = 'How to fix the Structure', anchor = STRUCTURE_DOCS_ANCHOR }: { className?: string; children?: ReactNode; /** heading anchor in the guide; '' for the top */ anchor?: string }) {
  const p = useProject()
  return (
    <Link className={cn('inline-flex items-center gap-1 underline underline-offset-4', className)} to={`${p.to('help')}/${docSlug('guides/structure.md')}${anchor ? `#${anchor}` : ''}`}>
      <BookOpen className="size-3.5" />{children}
    </Link>
  )
}

export function StructureProblems({ problems, title, className }: { problems: StructureIssue[]; title?: ReactNode; className?: string }) {
  if (!problems.length) return null
  const errors = problems.filter((i) => i.level !== 'warning')
  return (
    <section aria-label="Structure problems" data-testid="structure-problems-list" className={cn('rounded-lg border bg-background', className)}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <CircleAlert className={cn('size-4', errors.length ? 'text-destructive' : 'text-amber-600')} />
          {title ?? `${problems.length} problem${problems.length === 1 ? '' : 's'} in the Structure`}
        </h3>
        <StructureDocsLink className="ml-auto text-xs text-muted-foreground" />
      </header>
      <ul className="divide-y">
        {problems.map((i, n) => {
          const warn = i.level === 'warning'
          const Icon = warn ? TriangleAlert : CircleAlert
          return (
            <li key={`${i.path}-${n}`} className="flex gap-2.5 px-3 py-2 text-sm">
              <Icon className={cn('mt-0.5 size-4 shrink-0', warn ? 'text-amber-600' : 'text-destructive')} aria-label={warn ? 'Warning' : 'Error'} />
              <div className="min-w-0 flex-1 space-y-0.5">
                <code className="block truncate text-xs text-muted-foreground" title={i.path || '(root)'}>{i.path || '(root)'}</code>
                <p className="break-words">{i.message}</p>
                {i.hint && <p className="text-xs text-muted-foreground">{i.hint}</p>}
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

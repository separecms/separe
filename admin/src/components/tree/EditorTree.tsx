// 0.37 (K1, TES-375): the editor of a tree page: its ancestors for the header breadcrumbs, and the child pages list at
// the bottom of the form ("Add child page" creates one under it and opens it). Both read the type's page tree (one
// cached request shared with the desk tree view; for large trees the open page's ancestors and its level). TES-412: a
// translatable tree type reads the tree of the open document's language.
import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CornerDownRight, FileText, Loader2, Plus } from 'lucide-react'
import { useProject } from '@/lib/project'
import type { TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { statusDot } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { createDocument } from '@/screens/desk/actions'
import { invalidateDesk } from '@/components/structure/api'
import { indexPages, invalidatePageTree, newPageAttributes, pageTreeKey, treeApi, usePageTree, type PageNode } from './api'
import { toastError } from '@/lib/toast'
import { ErrorState } from '@/components/app/StateScreen' // TES-808

/**
 * The open page's place in its tree: ancestors (root first), its node and its child pages. Empty for other types.
 * `lang`: the document's language in a translatable tree type (null while it loads; undefined for other types).
 */
export function useTreeTrail(typeDef: TypeDef, id: string, lang?: string | null) {
  const p = useProject()
  const q = usePageTree(p, lang === null ? undefined : typeDef, { lang: lang ?? undefined, focus: id })
  const node = q.idx.byId.get(id) ?? q.byId.get(id)
  const ancestors = (node?.path ?? []).map((a) => q.idx.byId.get(a) ?? q.byId.get(a)).filter((x): x is PageNode => !!x)
  return { enabled: !!typeDef.tree, node, ancestors, children: q.idx.children.get(id) ?? [], q, idx: q.idx }
}

/** TES-482 (N1): a template's pages are in no page tree; its editor reads the tree of the type's templates. */
function useTemplateTree(typeDef: TypeDef, id: string, enabled: boolean) {
  const p = useProject()
  const q = useQuery({ queryKey: [...pageTreeKey(p.pid, p.ds, typeDef.name), 'templates'], enabled: enabled && !!typeDef.tree, staleTime: 10_000,
    queryFn: () => treeApi(p.papi, p.ds, typeDef.name).tree({ templates: 'true', fullUpTo: 5000 }) })
  const idx = useMemo(() => indexPages(q.data?.nodes ?? []), [q.data])
  return { node: idx.byId.get(id), children: idx.children.get(id) ?? [], q }
}

export function ChildPages({ typeDef, id, lang, hrefFor, canWrite, template = false, wide = false }: { typeDef: TypeDef; id: string; lang?: string | null; hrefFor: (id: string) => string; canWrite: boolean; /** TES-482: the open document is a template */ template?: boolean; /** Under a Notion-style page: as wide as the page's column. */ wide?: boolean }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const pages = useTreeTrail(typeDef, id, template ? null : lang)
  const tpl = useTemplateTree(typeDef, id, template)
  const { node, children, q } = template ? tpl : pages
  const [busy, setBusy] = useState(false)
  if (!typeDef.tree) return null
  const maxDepth = typeDef.tree.maxDepth ?? null
  const canAdd = canWrite && !!node && (!maxDepth || node.depth + 1 < maxDepth)
  const add = async () => {
    setBusy(true)
    try {
      const childId = await createDocument(p, typeDef.name, { ...newPageAttributes(typeDef, children, id, '', p.defaultLocale, lang ?? undefined, p.site), ...(template ? { _template: true } : {}) })
      await invalidatePageTree(qc, p.pid, p.ds, typeDef.name)
      invalidateDesk(qc, p.pid, p.ds)
      navigate(hrefFor(childId))
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <section aria-labelledby="child-pages-title" className={cn('mx-auto w-full px-4 pb-24', wide ? 'max-w-[61rem] sm:px-10' : 'max-w-3xl sm:px-8')} data-testid="child-pages">
      <div className="flex items-center gap-2 border-t pt-6">
        <h2 id="child-pages-title" className="flex-1 text-sm font-semibold">Child pages{children.length > 0 && <span className="ml-2 font-normal text-muted-foreground tabular-nums">{children.length}</span>}</h2>
        {canAdd && <Button size="sm" variant="outline" onClick={add} disabled={busy} data-testid="add-child-page">{busy ? <Loader2 className="animate-spin" /> : <Plus />}Add child page</Button>}
      </div>
      {q.isLoading ? <div className="mt-3 space-y-2">{[0, 1].map((i) => <Skeleton key={i} className="h-8 w-full" />)}</div>
        : q.error ? <ErrorState size="compact" className="mt-3" title="Could not load the child pages" error={q.error} onRetry={() => q.refetch()} />
        : children.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">{canAdd ? 'No child pages yet. Add one to nest a page under this one.' : maxDepth && node && node.depth + 1 >= maxDepth ? `This page is at the deepest level (${maxDepth}).` : 'No child pages.'}</p>
        : (
          <ul className="mt-3 divide-y rounded-lg border" aria-label="Child pages">
            {children.map((c) => (
              <li key={c.id}>
                <Link to={hrefFor(c.id)} className="flex items-center gap-2.5 px-3 py-2 text-sm transition-colors outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">
                  <FileText className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{c.title || <span className="text-muted-foreground italic">Untitled</span>}</span>
                  {c.children > 0 && <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums"><CornerDownRight className="size-3" aria-hidden />{c.children}<span className="sr-only"> child pages</span></span>}
                  {c.status && <span className={cn('size-1.5 shrink-0 rounded-full', statusDot(c.status))} aria-label={c.status} />}
                </Link>
              </li>
            ))}
          </ul>
        )}
    </section>
  )
}

// TES-551 (M6): Settings › AI › Agents › From a recipe. A workflow recipe is a ready team of custom agents (and, for some,
// an automation that runs them in turn): the dialog lists them with what the project has already, and Install creates the
// rest, the agents off and the automation as a draft (POST /v1/projects/:pid/ai/recipes/:id/install).
import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Check, Loader2, Workflow } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { ROLE_LABEL, recipesApi, type Recipe } from '@/lib/ai-agents'
import { instructionKeys } from '@/lib/instructions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { toastError } from '@/lib/toast'

export function RecipesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const key = ['ai-recipes', p.pid] as const
  const q = useQuery({ queryKey: key, queryFn: () => recipesApi(p.pid).list(), enabled: open, retry: false })
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const install = async (r: Recipe) => {
    setBusy(r.id); setError(null)
    try {
      const out = await recipesApi(p.pid).install(r.id)
      const made = out.agents.filter((a) => a.status === 'created').length
      await qc.invalidateQueries({ queryKey: instructionKeys.agents(p.pid) })
      void qc.invalidateQueries({ queryKey: key })
      toast.success(`${r.title} installed`, { description: `${made} new agent${made === 1 ? '' : 's'}, off${out.automation?.status === 'created' ? ', and a draft automation' : ''}. ${out.next[0] ?? ''}` })
    } catch (e) { if (e instanceof ApiError) setError(e); else toastError(e) } finally { setBusy(null) }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) { onClose(); setError(null) } }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl" data-testid="recipes-dialog">
        <DialogHeader>
          <DialogTitle>Add agents from a recipe</DialogTitle>
          <DialogDescription>A recipe is a ready team of agents. Installing it adds the agents this project does not have, turned off, and its automation as a draft. Agents you have already stay as they are.</DialogDescription>
        </DialogHeader>
        {q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
          : !q.data ? <div className="space-y-2" aria-busy="true" aria-label="Loading recipes"><Skeleton className="h-28" /><Skeleton className="h-28" /></div>
          : q.data.length === 0 ? <EmptyState size="compact" icon={Bot} title="No recipes" />
          : (
            <ul className="grid gap-3" aria-label="Recipes">
              {q.data.map((r) => {
                const done = r.agents.every((a) => a.exists) && (!r.automation || r.automation.exists)
                return (
                  <li key={r.id} className="min-w-0 rounded-lg border px-3 py-3" data-testid="recipe" data-recipe={r.id}>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                      <div className="min-w-0 flex-1 space-y-1">
                        <h3 className="text-sm font-semibold">{r.title}</h3>
                        <p className="text-xs text-muted-foreground">{r.description}</p>
                      </div>
                      <Button size="sm" variant={done ? 'outline' : 'default'} onClick={() => install(r)} disabled={!!busy || done} data-testid="recipe-install">
                        {busy === r.id ? <Loader2 className="animate-spin" /> : done ? <Check /> : null}{done ? 'Installed' : 'Install'}
                      </Button>
                    </div>
                    <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-xs text-muted-foreground">{r.steps.map((s) => <li key={s}>{s}</li>)}</ol>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {r.agents.map((a) => (
                        <Badge key={a.slug} variant={a.exists ? 'secondary' : 'outline'} className="h-5 px-1.5 text-[11px] font-normal" title={a.exists ? 'This project has an agent with this slug; it is kept as it is' : a.description}>
                          {a.name} · {ROLE_LABEL[a.role]}{a.exists ? ' · exists' : ''}
                        </Badge>
                      ))}
                      {r.automation && <Badge variant={r.automation.exists ? 'secondary' : 'outline'} className="h-5 gap-1 px-1.5 text-[11px] font-normal"><Workflow className="size-3" aria-hidden />Automation{r.automation.exists ? ' · exists' : ''}</Badge>}
                    </div>
                    {done && r.automation && <p className="mt-2 text-xs"><Link className="underline underline-offset-2" to={p.to('automations', r.automation.id)}>Open the automation</Link></p>}
                  </li>
                )
              })}
            </ul>
          )}
        {error && (
          <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm" data-testid="recipe-error" data-code={error.code}>
            <p className="font-medium text-destructive [overflow-wrap:anywhere]">{error.message}</p>{error.hint && <p className="text-xs text-muted-foreground">{error.hint}</p>}
          </div>
        )}
        <DialogFooter><Button variant="outline" onClick={() => { onClose(); setError(null) }} disabled={!!busy}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

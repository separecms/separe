// TES-817: Start from a template. A sheet with one card per starting dashboard, each built for this project by the
// server (GET /v1/dashboards/project/<id>/templates): its title, one line, a Suggested badge on the one of the
// project's purpose, a miniature of its sections and tiles (no data loaded) and what it would leave out. Replace and
// Add below run the dry run first and show the changes ("adds 6 widgets, removes 3"); the admin confirms, then it is
// applied. A dashboard managed in code offers Copy as code instead (defineDashboard for separe.config.ts).
// Opened from Edit dashboard, from the empty dashboard and from the Managed in code popover.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Code2, Loader2, Plus, Replace } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { dashboardApi, dashboardKey, type DashboardTemplate, type TemplateApplied } from '@/lib/dashboards'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { ErrorState } from '@/components/app/common'
import { copy } from '@/components/app/StateScreen'

const PURPOSE: Record<string, string> = { website: 'a website', workspace: 'a workspace', knowledge: 'a knowledge base', leads: 'forms and leads', general: 'nothing in particular yet' }
/** Tile widths of the miniature (Tailwind needs the class names written out). */
const SPAN: Record<number, string> = { 3: 'col-span-3', 4: 'col-span-4', 5: 'col-span-5', 6: 'col-span-6', 7: 'col-span-7', 8: 'col-span-8', 9: 'col-span-9', 10: 'col-span-10', 11: 'col-span-11', 12: 'col-span-12' }
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** "Adds 6 widgets, removes 3": the change list of a dry run in one line. */
export function changeSummary(r: Pick<TemplateApplied, 'changes'>): string {
  const n = (kind: string) => r.changes.filter((c) => c.kind === kind).length
  const parts = [
    n('tab_added') && `adds ${plural(n('tab_added'), 'tab')}`,
    n('widget_added') && `adds ${plural(n('widget_added'), 'widget')}`,
    n('widget_removed') && `removes ${plural(n('widget_removed'), 'widget')}`,
    (n('widget_changed') + n('widget_moved')) && `changes or moves ${plural(n('widget_changed') + n('widget_moved'), 'widget')}`,
  ].filter(Boolean) as string[]
  const text = parts.join(', ') || 'changes nothing'
  return text[0].toUpperCase() + text.slice(1)
}

export function TemplateGallery({ open, onOpenChange, dirty, onApplied, tab }: {
  open: boolean; onOpenChange: (open: boolean) => void
  /** TES-817 (K2): the tab of a dashboard with several that the template goes to (its title in the confirmation). */
  tab?: { key: string; title: string }
  /** The editor has unsaved changes (the confirmation says they are discarded). */
  dirty?: boolean
  /** After a template was applied (the editor reloads the definition). */
  onApplied?: () => void
}) {
  const p = useProject()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['dashboard-templates', p.pid, p.ds], queryFn: () => dashboardApi.templates(p.pid, p.ds), enabled: open, staleTime: 0 })
  const cat = useQuery({ queryKey: ['dashboard-catalog', p.pid, p.ds], queryFn: () => dashboardApi.catalog(p.pid, p.ds), enabled: open, staleTime: 60_000 })
  const [busy, setBusy] = useState<string | null>(null)
  const [plan, setPlan] = useState<{ template: DashboardTemplate; mode: 'replace' | 'append'; dry: TemplateApplied } | null>(null)
  const titleOf = (id: string) => cat.data?.widgets.find((w) => w.id === id)?.title ?? id
  const code = q.data?.dashboard.owner === 'code'

  const preview = async (t: DashboardTemplate, mode: 'replace' | 'append') => {
    setBusy(`${t.id}:${mode}`)
    try { setPlan({ template: t, mode, dry: await dashboardApi.applyTemplate(p.pid, t.id, { mode, dryRun: true, ...(tab ? { tab: tab.key } : {}) }, p.ds) }) } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const apply = async () => {
    if (!plan) return
    setBusy('apply')
    try {
      await dashboardApi.applyTemplate(p.pid, plan.template.id, { mode: plan.mode, ...(tab ? { tab: tab.key } : {}) }, p.ds)
      await Promise.all([
        qc.invalidateQueries({ queryKey: dashboardKey('project', p.pid) }), qc.invalidateQueries({ queryKey: ['dashboard-definition', p.pid] }),
        qc.invalidateQueries({ queryKey: ['dashboard-widget-data', 'project', p.pid] }), qc.invalidateQueries({ queryKey: ['dashboard-templates', p.pid] }),
      ])
      toast.success(plan.mode === 'replace' ? `${tab ? `The ${tab.title} tab` : 'The dashboard'} starts from ${plan.template.title} now` : `Added the sections of ${plan.template.title}`)
      setPlan(null)
      onOpenChange(false)
      onApplied?.()
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const copyCode = async (t: DashboardTemplate) => {
    setBusy(`${t.id}:code`)
    try { await copy(await dashboardApi.templateCode(p.pid, t.id, p.ds), 'Copied. Add it to separe.config.ts as dashboard and run separe schema deploy') } catch (e) { toastError(e) } finally { setBusy(null) }
  }

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="right" className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-2xl" data-testid="dashboard-templates">
          <SheetHeader className="border-b">
            <SheetTitle>Start from a template</SheetTitle>
            <SheetDescription>
              {q.data ? <>This project looks like {PURPOSE[q.data.purposes.primary]}{q.data.purposes.purposes.length ? <> ({q.data.purposes.purposes[0].signals.join(', ')})</> : null}. Each template is built from its types, views and modules.</> : 'Starting dashboards, each built for this project.'}
              {code && ' The dashboard is managed in code: copy a template as code for separe.config.ts.'}
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-4 p-4">
            {q.error ? <ErrorState error={q.error} onRetry={() => { void q.refetch() }} />
              : !q.data ? <div className="space-y-4" aria-busy="true" aria-label="Loading the templates">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-48 rounded-xl" />)}</div>
              : (
                <ul className="space-y-4" aria-label="Templates">
                  {[...q.data.templates].sort((a, b) => Number(b.recommended) - Number(a.recommended)).map((t) => (
                    <li key={t.id}>
                      <TemplateCard t={t} titleOf={titleOf} code={code} busy={busy} includes={(t.includes ?? []).map((id) => q.data!.templates.find((x) => x.id === id)?.title ?? id)}
                        onReplace={() => void preview(t, 'replace')} onAppend={() => void preview(t, 'append')} onCode={() => void copyCode(t)} />
                    </li>
                  ))}
                </ul>
              )}
          </div>
        </SheetContent>
      </Sheet>

      <AlertDialog open={!!plan} onOpenChange={(v) => !v && setPlan(null)}>
        <AlertDialogContent data-testid="dashboard-template-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{plan?.mode === 'append' ? `Add the sections of ${plan.template.title}${tab ? ` to ${tab.title}` : ''}?` : tab ? `Replace the ${tab.title} tab with ${plan?.template.title}?` : `Replace the dashboard with ${plan?.template.title}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {plan && <>{changeSummary(plan.dry)}. {tab ? `Whoever sees the ${tab.title} tab sees the change` : 'Everyone in the project sees the new dashboard'}; each person sees the widgets their role allows.{dirty ? ' Your unsaved changes in the editor are discarded.' : ''}</>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {plan && !!plan.dry.skipped.length && (
            <p className="text-xs text-muted-foreground">Left out: {plan.dry.skipped.map((s) => s.title).join(', ')}.</p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); void apply() }} disabled={busy === 'apply'} data-testid="dashboard-template-apply">
              {busy === 'apply' && <Loader2 className="animate-spin" />}{plan?.mode === 'append' ? 'Add sections' : tab ? 'Replace tab' : 'Replace dashboard'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function TemplateCard({ t, titleOf, code, busy, includes, onReplace, onAppend, onCode }: {
  t: DashboardTemplate; titleOf: (id: string) => string; code: boolean; busy: string | null; includes: string[]
  onReplace: () => void; onAppend: () => void; onCode: () => void
}) {
  const heading = `template-${t.id}-title`
  return (
    <section aria-labelledby={heading} className={cn('space-y-3 rounded-xl border bg-card p-4', t.recommended && 'border-primary/50')} data-testid={`dashboard-template-${t.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={heading} className="text-sm font-semibold">{t.title}</h3>
        {t.recommended && <Badge data-testid="dashboard-template-suggested">Suggested</Badge>}
        {includes.length > 0 && <span className="text-xs text-muted-foreground">with {new Intl.ListFormat('en', { type: 'conjunction' }).format(includes)}</span>}
      </div>
      <p className="text-sm text-muted-foreground">{t.description}</p>
      <Miniature t={t} titleOf={titleOf} />
      {t.skipped.length > 0 && (
        <p className="text-xs text-muted-foreground" data-testid="dashboard-template-skipped">
          Leaves out {t.skipped.map((s, i) => <span key={`${s.widget}-${i}`}>{i ? '; ' : ''}<span className="font-medium text-foreground/80">{s.title}</span> ({s.reason})</span>)}.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {code ? (
          <Button size="sm" variant="outline" onClick={onCode} disabled={!!busy || !t.applicable} data-testid="dashboard-template-code">
            {busy === `${t.id}:code` ? <Loader2 className="animate-spin" /> : <Code2 />}Copy as code
          </Button>
        ) : <>
          <Button size="sm" variant={t.recommended ? 'default' : 'outline'} onClick={onReplace} disabled={!!busy || !t.applicable} data-testid="dashboard-template-replace">
            {busy === `${t.id}:replace` ? <Loader2 className="animate-spin" /> : <Replace />}Replace
          </Button>
          <Button size="sm" variant="ghost" onClick={onAppend} disabled={!!busy || !t.applicable} data-testid="dashboard-template-append">
            {busy === `${t.id}:append` ? <Loader2 className="animate-spin" /> : <Plus />}Add below
          </Button>
        </>}
        {!t.applicable && <span className="text-xs text-muted-foreground">It places nothing in this project.</span>}
      </div>
    </section>
  )
}

/** The template's sections and tiles at their widths, without data: what the dashboard would look like. */
function Miniature({ t, titleOf }: { t: DashboardTemplate; titleOf: (id: string) => string }) {
  if (!t.definition.sections.length) return null
  return (
    <div className="space-y-2 rounded-lg bg-muted/40 p-3" aria-label={`Preview of ${t.title}: ${t.widgets} widgets`} role="img" data-testid="dashboard-template-preview">
      {t.definition.sections.map((s) => (
        <div key={s.key} className="space-y-1">
          {s.title && <p className="text-[11px] font-medium text-muted-foreground">{s.title}</p>}
          <div className="grid grid-cols-12 gap-1">
            {s.widgets.map((w) => (
              <div key={w.key} className={cn('truncate rounded border bg-background px-1.5 py-1 text-[11px] leading-tight', SPAN[w.width] ?? 'col-span-6')} title={w.title || titleOf(w.widget)}>
                {w.title || titleOf(w.widget)}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

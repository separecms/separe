// TES-817: Start from a template. A wide dialog with a grid of cards, one per starting dashboard, each built for this
// dashboard by the server (GET /v1/dashboards/<scope>/<id>/templates): its title, one line, a Suggested badge on the one
// of the project's purpose, a miniature of its sections and tiles (no data loaded; capped, with Show all sections) and
// what it would leave out. Replace and Add below run the dry run first and show the changes ("adds 6 widgets, removes
// 3"); the admin confirms, then it is applied. A dashboard managed in code offers Copy as code instead (defineDashboard
// for separe.config.ts). TES-817 (K3): the organization's saved templates follow (Saved; its administrators delete
// them), on a project dashboard and on the organization dashboard (whose built-in template is the default).
// Opened from Edit dashboard, from the empty dashboard and from the Managed in code popover.
import { useLayoutEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Code2, Loader2, Plus, Replace, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { dashboardApi, dashboardKey, targetKey, type DashboardTarget, type DashboardTemplate, type TemplateApplied } from '@/lib/dashboards'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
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

export function TemplateGallery({ target, open, onOpenChange, dirty, onApplied, tab }: {
  target: DashboardTarget
  open: boolean; onOpenChange: (open: boolean) => void
  /** TES-817 (K2): the tab of a dashboard with several that the template goes to (its title in the confirmation). */
  tab?: { key: string; title: string }
  /** The editor has unsaved changes (the confirmation says they are discarded). */
  dirty?: boolean
  /** After a template was applied (the editor reloads the definition). */
  onApplied?: () => void
}) {
  const qc = useQueryClient()
  const org = target.scope === 'organization'
  const q = useQuery({ queryKey: ['dashboard-templates', ...targetKey(target)], queryFn: () => dashboardApi.templates(target), enabled: open, staleTime: 0 })
  const cat = useQuery({ queryKey: ['dashboard-catalog', ...targetKey(target)], queryFn: () => dashboardApi.catalog(target), enabled: open, staleTime: 60_000 })
  const [busy, setBusy] = useState<string | null>(null)
  const [plan, setPlan] = useState<{ template: DashboardTemplate; mode: 'replace' | 'append'; dry: TemplateApplied } | null>(null)
  const [removing, setRemoving] = useState<DashboardTemplate | null>(null)
  const titleOf = (id: string) => cat.data?.widgets.find((w) => w.id === id)?.title ?? id
  const code = q.data?.dashboard.owner === 'code'
  const everyone = org ? 'Everyone in the organization' : 'Everyone in the project'

  const preview = async (t: DashboardTemplate, mode: 'replace' | 'append') => {
    setBusy(`${t.id}:${mode}`)
    try { setPlan({ template: t, mode, dry: await dashboardApi.applyTemplate(target, t.id, { mode, dryRun: true, ...(tab ? { tab: tab.key } : {}) }) }) } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const refresh = () => Promise.all([
    qc.invalidateQueries({ queryKey: dashboardKey(target.scope, target.id) }), qc.invalidateQueries({ queryKey: ['dashboard-definition', target.scope, target.id] }),
    qc.invalidateQueries({ queryKey: ['dashboard-widget-data', target.scope, target.id] }), qc.invalidateQueries({ queryKey: ['dashboard-templates', target.scope, target.id] }),
  ])
  const apply = async () => {
    if (!plan) return
    setBusy('apply')
    try {
      await dashboardApi.applyTemplate(target, plan.template.id, { mode: plan.mode, ...(tab ? { tab: tab.key } : {}) })
      await refresh()
      toast.success(plan.mode === 'replace' ? `${tab ? `The ${tab.title} tab` : 'The dashboard'} starts from ${plan.template.title} now` : `Added the sections of ${plan.template.title}`)
      setPlan(null)
      onOpenChange(false)
      onApplied?.()
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const remove = async () => {
    if (!removing) return
    setBusy('remove')
    try {
      await dashboardApi.deleteTemplate(target, removing.id)
      await qc.invalidateQueries({ queryKey: ['dashboard-templates', target.scope, target.id] })
      toast.success(`Deleted the template ${removing.title}`)
      setRemoving(null)
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const copyCode = async (t: DashboardTemplate) => {
    setBusy(`${t.id}:code`)
    try { await copy(await dashboardApi.templateCode(target.id, t.id, target.dataset), 'Copied. Add it to separe.config.ts as dashboard and run separe schema deploy') } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const ordered = q.data ? [...q.data.templates].sort((a, b) => Number(b.recommended) - Number(a.recommended) || Number(!!a.saved) - Number(!!b.saved)) : []

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-5xl" data-testid="dashboard-templates">
          <DialogHeader>
            <DialogTitle>Start from a template</DialogTitle>
            <DialogDescription>
              {!q.data ? 'Starting dashboards, each built for this dashboard.'
                : org ? 'The built-in organization dashboard and the ones the organization saved, each built for what you may see.'
                : <>This project looks like {PURPOSE[q.data.purposes.primary]}{q.data.purposes.purposes.length ? <> ({q.data.purposes.purposes[0].signals.join(', ')})</> : null}. Each template is built from its types, views and modules.</>}
              {code && ' The dashboard is managed in code: copy a template as code for separe.config.ts.'}
            </DialogDescription>
          </DialogHeader>
          {q.error ? <ErrorState error={q.error} onRetry={() => { void q.refetch() }} />
            : !q.data ? <div className="grid gap-4 md:grid-cols-2" aria-busy="true" aria-label="Loading the templates">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-64 rounded-xl" />)}</div>
            : (
              <ul className="grid gap-4 md:grid-cols-2" aria-label="Templates">
                {ordered.map((t) => (
                  <li key={t.id} className="min-w-0">
                    <TemplateCard t={t} titleOf={titleOf} code={code} busy={busy} includes={(t.includes ?? []).map((id) => q.data!.templates.find((x) => x.id === id)?.title ?? id)}
                      onReplace={() => void preview(t, 'replace')} onAppend={() => void preview(t, 'append')} onCode={() => void copyCode(t)}
                      onDelete={q.data!.saveable && t.saved ? () => setRemoving(t) : undefined} />
                  </li>
                ))}
              </ul>
            )}
          {q.data?.saveable && !q.data.templates.some((t) => t.saved) && (
            <p className="text-xs text-muted-foreground" data-testid="dashboard-templates-save-hint">
              To offer a dashboard of your own here, arrange it and choose More › Save as template in the editor. The organization keeps up to {q.data.limit} templates.
            </p>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!plan} onOpenChange={(v) => !v && setPlan(null)}>
        <AlertDialogContent data-testid="dashboard-template-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{plan?.mode === 'append' ? `Add the sections of ${plan.template.title}${tab ? ` to ${tab.title}` : ''}?` : tab ? `Replace the ${tab.title} tab with ${plan?.template.title}?` : `Replace the dashboard with ${plan?.template.title}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {plan && <>{changeSummary(plan.dry)}. {tab ? `Whoever sees the ${tab.title} tab sees the change` : `${everyone} sees the new dashboard`}; each person sees the widgets their role allows.{dirty ? ' Your unsaved changes in the editor are discarded.' : ''}</>}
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

      <AlertDialog open={!!removing} onOpenChange={(v) => !v && setRemoving(null)}>
        <AlertDialogContent data-testid="dashboard-template-delete-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the template {removing?.title}?</AlertDialogTitle>
            <AlertDialogDescription>The organization&apos;s projects no longer offer it. Dashboards that started from it stay as they are.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={(e) => { e.preventDefault(); void remove() }} disabled={busy === 'remove'} data-testid="dashboard-template-delete-ok">
              {busy === 'remove' && <Loader2 className="animate-spin" />}Delete template
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function TemplateCard({ t, titleOf, code, busy, includes, onReplace, onAppend, onCode, onDelete }: {
  t: DashboardTemplate; titleOf: (id: string) => string; code: boolean; busy: string | null; includes: string[]
  onReplace: () => void; onAppend: () => void; onCode: () => void
  /** A saved template the person may delete. */
  onDelete?: () => void
}) {
  const heading = `template-${t.id}-title`
  return (
    <section aria-labelledby={heading} className={cn('flex h-full flex-col gap-3 rounded-xl border bg-card p-4', t.recommended && 'border-primary/50')} data-testid={`dashboard-template-${t.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={heading} className="text-sm font-semibold">{t.title}</h3>
        {t.recommended && <Badge data-testid="dashboard-template-suggested">Suggested</Badge>}
        {t.saved && <Badge variant="outline" data-testid="dashboard-template-saved">Saved</Badge>}
        {includes.length > 0 && <span className="text-xs text-muted-foreground">with {new Intl.ListFormat('en', { type: 'conjunction' }).format(includes)}</span>}
      </div>
      {t.description && <p className="text-sm text-muted-foreground">{t.description}</p>}
      <Miniature t={t} titleOf={titleOf} />
      {t.skipped.length > 0 && (
        <p className="text-xs text-muted-foreground" data-testid="dashboard-template-skipped">
          Leaves out {t.skipped.map((s, i) => <span key={`${s.widget}-${i}`}>{i ? '; ' : ''}<span className="font-medium text-foreground/80">{s.title}</span> ({s.reason})</span>)}.
        </p>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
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
        {!t.applicable && <span className="text-xs text-muted-foreground">It places nothing here.</span>}
        {onDelete && (
          <Button size="sm" variant="ghost" className="ml-auto text-muted-foreground hover:text-destructive" onClick={onDelete} disabled={!!busy} aria-label={`Delete the template ${t.title}`} data-testid="dashboard-template-delete">
            <Trash2 />
          </Button>
        )}
      </div>
    </section>
  )
}

/**
 * The template's sections and tiles at their widths, without data: what the dashboard would look like. Capped at about
 * 220 px with a fade, so the cards can be compared and their actions stay in view; Show all sections opens it.
 */
function Miniature({ t, titleOf }: { t: DashboardTemplate; titleOf: (id: string) => string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [all, setAll] = useState(false)
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const check = () => setOverflows(el.scrollHeight > el.clientHeight + 1)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [t])
  if (!t.definition.sections.length) return null
  const id = `template-${t.id}-preview`
  return (
    <div className="space-y-1">
      <div className="relative">
        <div ref={ref} id={id} className={cn('space-y-2 overflow-hidden rounded-lg bg-muted/40 p-3', !all && 'max-h-[220px]')} aria-label={`Preview of ${t.title}: ${t.widgets} widgets`} role="img" data-testid="dashboard-template-preview">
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
        {!all && overflows && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 rounded-b-lg bg-gradient-to-t from-card to-transparent" aria-hidden />}
      </div>
      {(overflows || all) && (
        <Button type="button" variant="link" size="sm" className="h-auto px-0 text-xs" aria-expanded={all} aria-controls={id} onClick={() => setAll((v) => !v)} data-testid="dashboard-template-more">
          <ChevronDown className={cn('transition-transform', all && 'rotate-180')} />{all ? 'Show less' : t.definition.sections.length > 1 ? `Show all ${t.definition.sections.length} sections` : `Show all ${t.widgets} widgets`}
        </Button>
      )}
    </div>
  )
}

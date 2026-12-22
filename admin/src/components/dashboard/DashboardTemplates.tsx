// TES-817: Start from a template: the Studio's template gallery (components/app/TemplateGallery.tsx) with a card per starting dashboard, each built for this
// dashboard by the server (GET /v1/dashboards/<scope>/<id>/templates): its title, one line, a Suggested badge on the one
// of the project's use case, a miniature of its sections and tiles (no data loaded; capped, with Show all sections) and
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
import { confirmDialog } from '@/components/app/confirm'
import { TemplateFact, TemplateGallery, type TemplateCard } from '@/components/app/TemplateGallery'
import { copy } from '@/components/app/StateScreen'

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

export function DashboardTemplates({ target, open, onOpenChange, dirty, onApplied, tab }: {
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
  const titleOf = (id: string) => cat.data?.widgets.find((w) => w.id === id)?.title ?? id
  const code = q.data?.dashboard.owner === 'code'
  const everyone = org ? 'Everyone in the organization' : 'Everyone in the project'

  const refresh = () => Promise.all([
    qc.invalidateQueries({ queryKey: dashboardKey(target.scope, target.id) }), qc.invalidateQueries({ queryKey: ['dashboard-definition', target.scope, target.id] }),
    qc.invalidateQueries({ queryKey: ['dashboard-widget-data', target.scope, target.id] }), qc.invalidateQueries({ queryKey: ['dashboard-templates', target.scope, target.id] }),
  ])
  const apply = async (t: DashboardTemplate, mode: 'replace' | 'append') => {
    const at = tab ? { tab: tab.key } : {}
    let dry: TemplateApplied
    setBusy(`${t.id}:${mode}`)
    try { dry = await dashboardApi.applyTemplate(target, t.id, { mode, dryRun: true, ...at }) } catch (e) { toastError(e); return } finally { setBusy(null) }
    const applied = await confirmDialog({
      title: mode === 'append' ? `Add the sections of ${t.title}${tab ? ` to ${tab.title}` : ''}?` : tab ? `Replace the ${tab.title} tab with ${t.title}?` : `Replace the dashboard with ${t.title}?`,
      description: <>
        {changeSummary(dry)}. {tab ? `Whoever sees the ${tab.title} tab sees the change` : `${everyone} sees the new dashboard`}; each person sees the widgets their role allows.{dirty ? ' Your unsaved changes in the editor are discarded.' : ''}
        {!!dry.skipped.length && <p className="mt-3 text-xs">Left out: {dry.skipped.map((s) => s.title).join(', ')}.</p>}
      </>,
      confirmLabel: mode === 'append' ? 'Add sections' : tab ? 'Replace tab' : 'Replace dashboard',
      testId: 'dashboard-template-confirm', confirmTestId: 'dashboard-template-apply',
      run: async () => {
        await dashboardApi.applyTemplate(target, t.id, { mode, ...at })
        await refresh()
        toast.success(mode === 'replace' ? `${tab ? `The ${tab.title} tab` : 'The dashboard'} starts from ${t.title} now` : `Added the sections of ${t.title}`)
      },
    })
    if (applied) { onOpenChange(false); onApplied?.() }
  }
  const remove = (t: DashboardTemplate) => confirmDialog({
    title: `Delete the template ${t.title}?`, description: "The organization's projects no longer offer it. Dashboards that started from it stay as they are.",
    confirmLabel: 'Delete template', destructive: true, testId: 'dashboard-template-delete-confirm', confirmTestId: 'dashboard-template-delete-ok',
    run: async () => {
      await dashboardApi.deleteTemplate(target, t.id)
      await qc.invalidateQueries({ queryKey: ['dashboard-templates', target.scope, target.id] })
      toast.success(`Deleted the template ${t.title}`)
    },
  })
  const copyCode = async (t: DashboardTemplate) => {
    setBusy(`${t.id}:code`)
    try { await copy(await dashboardApi.templateCode(target.id, t.id, target.dataset), 'Copied. Add it to separe.config.ts as dashboard and run separe schema deploy') } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const ordered = q.data ? [...q.data.templates].sort((a, b) => Number(b.recommended) - Number(a.recommended) || Number(!!a.saved) - Number(!!b.saved)) : undefined

  const uses = q.data?.useCases
  const card = (t: DashboardTemplate): TemplateCard => {
    const includes = (t.includes ?? []).map((id) => q.data!.templates.find((x) => x.id === id)?.title ?? id)
    const spin = (what: string) => busy === `${t.id}:${what}`
    return {
      id: t.id, title: t.title, description: t.description, suggested: t.recommended, testId: `dashboard-template-${t.id}`,
      preview: <Miniature t={t} titleOf={titleOf} />,
      facts: t.saved || includes.length || t.skipped.length ? <>
        {t.saved && <TemplateFact data-testid="dashboard-template-saved">Saved</TemplateFact>}
        {includes.length > 0 && <span>With {new Intl.ListFormat('en', { type: 'conjunction' }).format(includes)}</span>}
        {t.skipped.length > 0 && (
          <p data-testid="dashboard-template-skipped">
            Leaves out {t.skipped.map((s, i) => <span key={`${s.widget}-${i}`}>{i ? '; ' : ''}<span className="font-medium text-foreground/80">{s.title}</span> ({s.reason})</span>)}.
          </p>
        )}
      </> : undefined,
      actions: <>
        {code ? (
          <Button size="sm" variant="outline" onClick={() => void copyCode(t)} disabled={!!busy || !t.applicable} data-testid="dashboard-template-code">{spin('code') ? <Loader2 className="animate-spin" /> : <Code2 />}Copy as code</Button>
        ) : <>
          <Button size="sm" variant={t.recommended ? 'default' : 'outline'} onClick={() => void apply(t, 'replace')} disabled={!!busy || !t.applicable} data-testid="dashboard-template-replace">{spin('replace') ? <Loader2 className="animate-spin" /> : <Replace />}Replace</Button>
          <Button size="sm" variant="ghost" onClick={() => void apply(t, 'append')} disabled={!!busy || !t.applicable} data-testid="dashboard-template-append">{spin('append') ? <Loader2 className="animate-spin" /> : <Plus />}Add below</Button>
        </>}
        {!t.applicable && <span className="text-xs text-muted-foreground">It places nothing here.</span>}
        {q.data!.saveable && t.saved && (
          <Button size="sm" variant="ghost" className="ml-auto text-muted-foreground hover:text-destructive" onClick={() => void remove(t)} disabled={!!busy} aria-label={`Delete the template ${t.title}`} data-testid="dashboard-template-delete"><Trash2 /></Button>
        )}
      </>,
    }
  }

  return (
    <TemplateGallery open={open} onOpenChange={onOpenChange} testId="dashboard-templates" title="Start from a template" query={q} columns={2} groups={ordered && [{ cards: ordered.map(card) }]}
      description={<>
        {!uses ? 'Starting dashboards, each built for this dashboard.'
          : org ? 'The built-in organization dashboard and the ones the organization saved, each built for what you may see.'
          : <>This project looks like {uses.looksLike}{uses.matches.length ? <> ({uses.matches[0].signals.join(', ')})</> : null}. Each template is built from its types, views and modules.</>}
        {code && ' The dashboard is managed in code: copy a template as code for separe.config.ts.'}
      </>}
      footer={q.data?.saveable && !q.data.templates.some((t) => t.saved) && (
        <p className="text-xs text-muted-foreground" data-testid="dashboard-templates-save-hint">
          To offer a dashboard of your own here, arrange it and choose More › Save as template in the editor. The organization keeps up to {q.data.limit} templates.
        </p>
      )} />
  )
}

/**
 * The template's sections and tiles at their widths, without data: what the dashboard would look like. Capped at about
 * 180 px with a fade, so the cards can be compared and their actions stay in view; Show all sections opens it.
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
        <div ref={ref} id={id} className={cn('space-y-2 overflow-hidden rounded-lg bg-muted/40 p-3', !all && 'max-h-[180px]')} aria-label={`Preview of ${t.title}: ${t.widgets} widgets`} role="img" data-testid="dashboard-template-preview">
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

// TES-844: Settings › AI › Agents › New agent › From a template: the agent template gallery, a wide dialog like
// Automations › From a template (components/automations/TemplateGallery.tsx). Cards to compare: the ready agents (built
// in, src/ai/agent-gallery.ts: what each does, its role, autonomy and what it may write) and the organization's own
// templates (TES-551, copied as they are). A built-in card opens its form: its params with this project's options and
// defaults, the name and slug, and a live dry run of the agent it creates (POST …/agents/from-template { dryRun }); an
// organization template asks only the name and slug. Create saves the agent off and opens its page. The dialog fits the
// window (1280 × 720 too): its header and footer stay, the cards or the form scroll between them.
import { useId, useState } from 'react'
import { useNavigate } from 'react-router'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft, Bot, CalendarClock, Copy, Image, Languages, Link2, Loader2, Lock, Plus, SearchCheck, SpellCheck, type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { useDebounced } from '@/lib/hooks'
import {
  AUTONOMY_HINT, AUTONOMY_LABEL, ROLE_LABEL, agentTemplateKeys, agentTemplatesApi, aiAgentKeys,
  type AgentGalleryParam, type AgentGalleryTemplate, type AgentTemplate,
} from '@/lib/ai-agents'
import { AbilityList } from './Abilities'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { ActionError, EmptyState, ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'

const ICON: Record<string, LucideIcon> = { 'search-check': SearchCheck, 'spell-check': SpellCheck, languages: Languages, 'calendar-clock': CalendarClock, 'link-2': Link2, image: Image }
/** The part of the dialog between its header and footer that scrolls. */
const SCROLL = '-mx-6 min-h-0 flex-1 overflow-y-auto px-6'
type Picked = { kind: 'built-in'; t: AgentGalleryTemplate } | { kind: 'organization'; t: AgentTemplate }

export function AgentGalleryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const p = useProject()
  const [picked, setPicked] = useState<Picked | null>(null)
  const close = () => { setPicked(null); onClose() }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent className="flex max-h-[min(88dvh,56rem)] flex-col gap-4 sm:max-w-5xl" data-testid="agent-gallery">
        <DialogHeader>
          <DialogTitle>{picked ? (picked.kind === 'built-in' ? picked.t.title : picked.t.name) : 'Add an agent from a template'}</DialogTitle>
          <DialogDescription>{picked ? (picked.t.description || 'Your organization\'s template, copied as it is.') : 'A ready agent for this project. Pick one, check what it will do, and add it: it starts off, so you can try it before you turn it on.'}</DialogDescription>
        </DialogHeader>
        {!open ? null : picked ? <PickedForm key={`${picked.kind}/${picked.t.id}`} pid={p.pid} picked={picked} onBack={() => setPicked(null)} onDone={close} />
          : <Gallery pid={p.pid} onPick={setPicked} onCancel={close} />}
      </DialogContent>
    </Dialog>
  )
}

function Gallery({ pid, onPick, onCancel }: { pid: string; onPick: (x: Picked) => void; onCancel: () => void }) {
  const q = useQuery({ queryKey: agentTemplateKeys.gallery(pid), queryFn: () => agentTemplatesApi.project(pid).gallery(), retry: false })
  return (
    <>
      <div className={cn(SCROLL, 'space-y-5')} data-testid="agent-gallery-cards">
        {q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
          : !q.data ? <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading templates">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-44" />)}</div>
          : (
            <>
              {q.data.templates.length > 0 && (
                <section className="space-y-2" aria-labelledby="gallery-org">
                  <h3 id="gallery-org" className="text-xs font-medium text-muted-foreground">Your organization's templates</h3>
                  <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {q.data.templates.map((t) => (
                      <Card key={t.id} testId="agent-gallery-org" slug={t.slug} icon={Bot} title={t.name} description={t.description || 'No description.'}
                        badges={<>
                          <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal">{ROLE_LABEL[t.role]}</Badge>
                          <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">{AUTONOMY_LABEL[t.autonomy]}</Badge>
                          {t.instructionsLocked && <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[11px] font-normal" title="The copy keeps the organization's instructions"><Lock className="size-3" aria-hidden />Locked</Badge>}
                        </>}
                        onUse={() => onPick({ kind: 'organization', t })} />
                    ))}
                  </ul>
                </section>
              )}
              <section className="space-y-2" aria-labelledby="gallery-built-in">
                <h3 id="gallery-built-in" className="text-xs font-medium text-muted-foreground">Ready agents</h3>
                {q.data.builtIn.length === 0 ? <EmptyState size="compact" icon={Bot} title="No templates" /> : (
                  <ul className="grid gap-3 pb-1 sm:grid-cols-2 lg:grid-cols-3">
                    {q.data.builtIn.map((t) => (
                      <Card key={t.id} testId="agent-gallery-template" slug={t.id} icon={ICON[t.icon] ?? Bot} title={t.title} description={t.description} steps={t.steps}
                        badges={t.agent ? <>
                          <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal">{ROLE_LABEL[t.agent.role]}</Badge>
                          <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal" title={AUTONOMY_HINT[t.agent.autonomy]}>{AUTONOMY_LABEL[t.agent.autonomy]}</Badge>
                          <span className="text-[11px] text-muted-foreground">{!t.agent.writes.length ? 'Only reads' : t.agent.writes.includes('*') ? 'Writes any type' : <>Writes <span className="font-mono">{t.agent.writes.join(', ')}</span></>}</span>
                        </> : <span className="text-[11px] text-muted-foreground">Pick its settings first</span>}
                        onUse={() => onPick({ kind: 'built-in', t })} />
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
      </div>
      <DialogFooter><Button type="button" variant="outline" onClick={onCancel}>Cancel</Button></DialogFooter>
    </>
  )
}

function Card({ testId, slug, icon: Icon, title, description, steps, badges, onUse }: {
  testId: string; slug: string; icon: LucideIcon; title: string; description: string; steps?: string[]; badges: React.ReactNode; onUse: () => void
}) {
  return (
    <li className="flex min-w-0 flex-col rounded-lg border bg-card px-3 py-3" data-testid={testId} data-slug={slug}>
      <div className="flex items-start gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground" aria-hidden><Icon className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-semibold [overflow-wrap:anywhere]">{title}</h4>
          <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
        </div>
      </div>
      {steps && <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-xs text-muted-foreground">{steps.map((s) => <li key={s}>{s}</li>)}</ol>}
      <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-3">
        {badges}
        <span className="flex-1" />
        <Button size="sm" variant="outline" onClick={onUse} data-testid="agent-gallery-use">Use</Button>
      </div>
    </li>
  )
}

function PickedForm({ pid, picked, onBack, onDone }: { pid: string; picked: Picked; onBack: () => void; onDone: () => void }) {
  const uid = useId()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const p = useProject()
  const builtIn = picked.kind === 'built-in' ? picked.t : null
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries((builtIn?.params ?? []).map((x) => [x.name, x.value])))
  const [name, setName] = useState(builtIn ? builtIn.title : (picked.t as AgentTemplate).name)
  const [slug, setSlug] = useState(builtIn ? '' : (picked.t as AgentTemplate).slug)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const debounced = useDebounced(values, 350)
  const preview = useQuery({
    queryKey: [...agentTemplateKeys.gallery(pid), 'preview', picked.t.id, debounced],
    queryFn: () => agentTemplatesApi.project(pid).fromBuiltIn({ template: picked.t.id, params: clean(debounced), dryRun: true }),
    enabled: !!builtIn, placeholderData: keepPreviousData, retry: false, staleTime: 30_000,
  })
  const pErr = preview.error instanceof ApiError ? preview.error : null
  const issues: { param: string; message: string }[] = pErr?.code === 'invalid_template_params' ? pErr.details?.issues ?? [] : []
  const agent = pErr ? undefined : preview.data?.agent
  const create = async () => {
    setBusy(true); setError(null)
    try {
      const o = { slug: slug.trim() || undefined, name: name.trim() || undefined }
      const a = builtIn
        ? (await agentTemplatesApi.project(pid).fromBuiltIn({ template: builtIn.id, params: clean(values), ...o })).agent
        : await agentTemplatesApi.project(pid).copy({ template: picked.t.id, ...o })
      await qc.invalidateQueries({ queryKey: aiAgentKeys.list(pid) })
      toast.success(`${a.name} added`, { description: 'It starts off: check what it may do and its budget, then turn it on.' })
      onDone()
      navigate(p.to('settings', 'ai', 'agents', a.slug))
    } catch (e) { if (e instanceof ApiError) setError(e); else toastError(e) } finally { setBusy(false) }
  }
  return (
    <form className="flex min-h-0 flex-1 flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void create() }} data-testid="agent-gallery-form" data-template={picked.t.id}>
      <div className={cn(SCROLL, 'space-y-4')}>
        <div className={cn('grid gap-4', builtIn && 'md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]')}>
          <fieldset className="space-y-3" aria-label="Agent settings">
            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-name`}>Name</Label>
              <Input id={`${uid}-name`} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoComplete="off" data-testid="agent-gallery-name" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${uid}-slug`}>Slug</Label>
              <Input id={`${uid}-slug`} value={slug} maxLength={40} onChange={(e) => setSlug(e.target.value)} autoComplete="off" spellCheck={false} className="font-mono"
                placeholder={agent?.slug ?? ''} aria-describedby={`${uid}-slug-help`} data-testid="agent-gallery-slug" />
              <p id={`${uid}-slug-help`} className="text-xs text-muted-foreground">{builtIn ? 'Empty: the template\'s, or the next free one.' : 'How tools and automations name it.'}</p>
            </div>
            {(builtIn?.params ?? []).map((x) => <ParamField key={x.name} uid={uid} param={x} value={x.name in values ? values[x.name] : x.value} issue={issues.find((i) => i.param === x.name)?.message}
              onChange={(v) => setValues((cur) => ({ ...cur, [x.name]: v }))} />)}
          </fieldset>
          {builtIn && (
            <section className="min-w-0 space-y-3 rounded-lg border bg-muted/20 p-3" aria-label="Preview" aria-busy={preview.isFetching || undefined} data-testid="agent-gallery-preview">
              <div className="flex items-center gap-2">
                <h4 className="flex-1 text-sm font-medium">The agent it adds</h4>
                {preview.isFetching && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Updating the preview" />}
              </div>
              {pErr && pErr.code !== 'invalid_template_params' ? <ActionError error={pErr} />
                : issues.length ? <p className="text-xs text-muted-foreground">Fix the settings on the left to see the agent.</p>
                : !agent ? <div className="space-y-2" aria-busy="true"><Skeleton className="h-8" /><Skeleton className="h-16" /><Skeleton className="h-8" /></div>
                : (
                  <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
                    <dt className="text-xs text-muted-foreground">Role</dt><dd>{agent.role ? ROLE_LABEL[agent.role] : '—'}</dd>
                    <dt className="text-xs text-muted-foreground">On its own</dt><dd>{AUTONOMY_LABEL[agent.autonomy]} <span className="block text-xs text-muted-foreground">{AUTONOMY_HINT[agent.autonomy]}</span></dd>
                    {agent.abilities && <dd className="sm:col-span-2"><AbilityList abilities={agent.abilities} /></dd>}
                    <dt className="text-xs text-muted-foreground">Tools</dt><dd className="font-mono text-xs">{agent.tools.toolsets.join(', ')}{agent.tools.deny?.length ? <span className="block font-sans text-muted-foreground">Never: {agent.tools.deny.join(', ')}</span> : null}</dd>
                    <dt className="text-xs text-muted-foreground">Writes</dt><dd className="text-xs">{agent.role === 'viewer' ? 'Nothing: it only reads' : agent.scope?.types?.write?.length ? <span className="font-mono">{agent.scope.types.write.join(', ')}</span> : 'Every type its role allows'}</dd>
                    <dt className="text-xs text-muted-foreground">Instructions</dt><dd className="text-xs whitespace-pre-wrap text-muted-foreground" data-testid="agent-gallery-instructions">{agent.instructions}</dd>
                  </dl>
                )}
              <p className="text-xs text-muted-foreground">A dry run: nothing is saved until you add it. You change the rest on its page afterwards.</p>
            </section>
          )}
        </div>
        {error && <ActionError error={error} data-testid="agent-gallery-error" />}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onBack}><ArrowLeft />All templates</Button>
        <Button type="submit" disabled={busy || !!issues.length} data-testid="agent-gallery-create">{busy ? <Loader2 className="animate-spin" /> : builtIn ? <Plus /> : <Copy />}Add agent</Button>
      </DialogFooter>
    </form>
  )
}

function ParamField({ uid, param: x, value: v, issue, onChange }: { uid: string; param: AgentGalleryParam; value: unknown; issue?: string; onChange: (v: unknown) => void }) {
  const id = `${uid}-${x.name}`
  const help = issue ?? x.description
  return (
    <div className="space-y-1.5" data-param={x.name}>
      <Label htmlFor={id}>{x.title}</Label>
      {x.kind === 'locales' ? (
        <Input id={id} value={Array.isArray(v) ? v.join(', ') : ''} onChange={(e) => onChange(e.target.value.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean))} autoComplete="off" spellCheck={false}
          className="font-mono" aria-invalid={!!issue || undefined} aria-describedby={help ? `${id}-help` : undefined} placeholder={x.options?.map((o) => o.value).join(', ')} />
      ) : x.options ? (
        x.options.length ? (
          <Select value={typeof v === 'string' ? v : ''} onValueChange={onChange}>
            <SelectTrigger id={id} className="w-full" aria-invalid={!!issue || undefined}><SelectValue placeholder="Pick one" /></SelectTrigger>
            <SelectContent>{x.options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
          </Select>
        ) : <p id={id} className="rounded-md border border-dashed px-2.5 py-2 text-xs text-muted-foreground">Nothing to pick in this project yet.</p>
      ) : (
        <Input id={id} value={typeof v === 'string' ? v : ''} onChange={(e) => onChange(e.target.value)} autoComplete="off" aria-invalid={!!issue || undefined} aria-describedby={help ? `${id}-help` : undefined} />
      )}
      {help && <p id={`${id}-help`} className={cn('text-xs', issue ? 'text-destructive' : 'text-muted-foreground')}>{help}</p>}
    </div>
  )
}

/** Params to send: empty values left out, so the server picks the project's default. */
function clean(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)))
}

// TES-844: Settings › AI › Agents › New agent › From a template: the Studio's template gallery
// (components/app/TemplateGallery.tsx) with the organization's own templates (TES-551, copied as they are) and the ready
// agents (built in, src/ai/agent-gallery.ts: what each does, its role, autonomy and what it may write). A built-in card
// opens its form: its params with this project's options and defaults, the name and slug, and a live dry run of the agent
// it creates (POST …/agents/from-template { dryRun }); an organization template asks only the name and slug. Create
// saves the agent off and opens its page.
import { useId, useState } from 'react'
import { useNavigate } from 'react-router'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, CalendarClock, Copy, Image, Languages, Link2, Loader2, Lock, Plus, SearchCheck, SpellCheck, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { useDebounced } from '@/lib/hooks'
import {
  AUTONOMY_HINT, AUTONOMY_LABEL, ROLE_LABEL, agentTemplateKeys, agentTemplatesApi, aiAgentKeys,
  type AgentGalleryTemplate, type AgentTemplate,
} from '@/lib/ai-agents'
import { AbilityList } from './Abilities'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { ActionError } from '@/components/app/common'
import { TemplateDetail, TemplateFact, TemplateGallery, TemplateParams, cleanParams } from '@/components/app/TemplateGallery'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'

const ICON: Record<string, LucideIcon> = { 'search-check': SearchCheck, 'spell-check': SpellCheck, languages: Languages, 'calendar-clock': CalendarClock, 'link-2': Link2, image: Image }
type Picked = { kind: 'built-in'; t: AgentGalleryTemplate } | { kind: 'organization'; t: AgentTemplate }

export function AgentGalleryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const p = useProject()
  const [picked, setPicked] = useState<Picked | null>(null)
  const q = useQuery({ queryKey: agentTemplateKeys.gallery(p.pid), queryFn: () => agentTemplatesApi.project(p.pid).gallery(), retry: false, enabled: open })
  const close = () => { setPicked(null); onClose() }
  const iconOf = (name: string) => { const Icon = ICON[name] ?? Bot; return <Icon /> }
  const use = (x: Picked) => <Button size="sm" variant="outline" onClick={() => setPicked(x)} data-testid="template-use">Use template</Button>
  return (
    <TemplateGallery open={open} onOpenChange={(o) => { if (!o) close() }} testId="agent-gallery" title="Start from a template" query={q}
      description="A ready agent for this project. Pick one, check what it will do, and add it: it starts off, so you can try it before you turn it on."
      groups={q.data && [
        { title: "Your organization's templates", cards: q.data.templates.map((t) => ({
          id: t.slug, title: t.name, description: t.description || 'No description.', icon: <Bot />, testId: 'agent-gallery-org',
          facts: <>
            <TemplateFact variant="secondary">{ROLE_LABEL[t.role]}</TemplateFact>
            <TemplateFact>{AUTONOMY_LABEL[t.autonomy]}</TemplateFact>
            {t.instructionsLocked && <TemplateFact title="The copy keeps the organization's instructions"><Lock className="size-3" aria-hidden />Locked</TemplateFact>}
          </>,
          actions: use({ kind: 'organization', t }),
        })) },
        { title: 'Ready agents', cards: q.data.builtIn.map((t) => ({
          id: t.id, title: t.title, description: t.description, icon: iconOf(t.icon), steps: t.steps, testId: 'agent-gallery-template',
          facts: t.agent ? <>
            <TemplateFact variant="secondary">{ROLE_LABEL[t.agent.role]}</TemplateFact>
            <TemplateFact title={AUTONOMY_HINT[t.agent.autonomy]}>{AUTONOMY_LABEL[t.agent.autonomy]}</TemplateFact>
            <span>{!t.agent.writes.length ? 'Only reads' : t.agent.writes.includes('*') ? 'Writes any type' : <>Writes <span className="font-mono">{t.agent.writes.join(', ')}</span></>}</span>
          </> : 'Pick its settings first',
          actions: use({ kind: 'built-in', t }),
        })) },
      ]}
      detail={picked && {
        title: picked.kind === 'built-in' ? picked.t.title : picked.t.name, description: picked.t.description || 'Your organization\'s template, copied as it is.',
        content: <PickedForm key={`${picked.kind}/${picked.t.id}`} pid={p.pid} picked={picked} onBack={() => setPicked(null)} onDone={close} />,
      }} />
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
    queryFn: () => agentTemplatesApi.project(pid).fromBuiltIn({ template: picked.t.id, params: cleanParams(debounced), dryRun: true }),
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
        ? (await agentTemplatesApi.project(pid).fromBuiltIn({ template: builtIn.id, params: cleanParams(values), ...o })).agent
        : await agentTemplatesApi.project(pid).copy({ template: picked.t.id, ...o })
      await qc.invalidateQueries({ queryKey: aiAgentKeys.list(pid) })
      toast.success(`${a.name} added`, { description: 'It starts off: check what it may do and its budget, then turn it on.' })
      onDone()
      navigate(p.to('settings', 'ai', 'agents', a.slug))
    } catch (e) { if (e instanceof ApiError) setError(e); else toastError(e) } finally { setBusy(false) }
  }
  return (
    <TemplateDetail id={picked.t.id} testId="agent-gallery-form" onBack={onBack} onSubmit={() => void create()}
      actions={<Button type="submit" disabled={busy || !!issues.length} data-testid="agent-gallery-create">{busy ? <Loader2 className="animate-spin" /> : builtIn ? <Plus /> : <Copy />}Add agent</Button>}>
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
            <TemplateParams uid={uid} params={builtIn?.params ?? []} values={values} issues={issues} onChange={(name, v) => setValues((cur) => ({ ...cur, [name]: v }))} />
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
                    <dt className="text-xs text-muted-foreground">Writes</dt><dd className="text-xs">{agent.role === 'viewer' ? 'Nothing: it only reads' : agent.scope?.types?.write?.length ? <span className="font-mono">{agent.scope.types.write.join(', ')}</span> : 'Every type its role allows'}{agent.writeLimit && <span className="block">Only {agent.writeLimit.replace(/^only /, '')}</span>}</dd>
                    <dt className="text-xs text-muted-foreground">Instructions</dt><dd className="text-xs whitespace-pre-wrap text-muted-foreground" data-testid="agent-gallery-instructions">{agent.instructions}</dd>
                  </dl>
                )}
              <p className="text-xs text-muted-foreground">A dry run: nothing is saved until you add it. You change the rest on its page afterwards.</p>
            </section>
          )}
        </div>
        {error && <ActionError error={error} data-testid="agent-gallery-error" />}
    </TemplateDetail>
  )
}

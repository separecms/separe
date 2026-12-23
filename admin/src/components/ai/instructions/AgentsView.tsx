// TES-551 (W-G2): Settings › AI › Agents: the project's built-in agents, `assistant` (the Studio assistant) and
// `actions` (the ✨ AI actions and saved actions), each a card with its description, on/off switch (what turning it off
// stops, said before it happens) and its own instructions (level agent: rules for every generated text). TES-966: only
// the assistant has a name to choose, and it takes no new instructions: how it answers is a persona; stored ones stay editable. Custom agents come with the agents module; the grid has room for them.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Eye, Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError, describeError } from '@/lib/api'
import { agentKeys } from '@/lib/agent'
import { assistantKeys } from '@/lib/assistant'
import { SaveBar } from '@/components/app/SaveBar'
import { agentsApi, instructionKeys, useInstructionList, type AiAgent, type Instruction, type InstructionDraft, type InstructionScope } from '@/lib/instructions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Notice } from '@/components/app/Notice'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { EmptyState, ErrorState } from '@/components/app/common'
import { ModuleOff } from '@/components/app/ModuleOff'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'
import { ACTIVATION_ICON, ActivationBadge, StateBadge, agentIcon } from './parts'
import { InstructionSheet, type SheetTarget } from './InstructionSheet'
import { useProjectInfo } from './project'
import { AUTONOMY_LABEL, type Autonomy } from '@/lib/ai-agents'

const ABOUT: Record<string, { does: string; off: string; autonomy: string }> = {
  assistant: {
    does: 'The chat panel in the Studio. It reads with the person’s own access and proposes changes as drafts to apply. It never publishes or deletes.',
    off: 'The assistant panel, its button in the editor and Ask in ⌘K disappear for everyone but instance admins. Conversations are kept and come back when it is on again.',
    autonomy: 'Suggests changes',
  },
  actions: {
    does: 'Runs the AI actions (Generate, Improve writing, Translate, alt text, SEO) and the saved AI actions, in the editor, in bulk and in automations.',
    off: 'AI actions, saved AI actions, the bulk action Run AI action… and the automation step ai.saved_action stop at once: they answer ai_agent_disabled before any model call.',
    autonomy: 'Proposes drafts you accept',
  },
  // TES-819: the digests' agent (listed while the notifications module is on).
  digest: {
    does: 'Writes the AI summary that opens a digest whose summary is on: 2 to 4 sentences from that copy\'s own sections, one model call per distinct copy in a run. It changes nothing.',
    off: 'Digests still go out, with one plain line where the summary would be. No model call is made.',
    autonomy: 'Writes text only',
  },
}

export function AgentsView({ previewTo }: { previewTo?: (agent: AiAgent) => string }) {
  const p = useProject()
  const scope: InstructionScope = { kind: 'project', pid: p.pid }
  const { info, agentsError } = useProjectInfo(p.ds)
  const list = useInstructionList(scope, { dataset: p.ds })
  const canWrite = p.can('admin') && !p.project.archivedAt
  const [target, setTarget] = useState<{ kind: 'new'; defaults?: Partial<InstructionDraft> } | { kind: 'edit' | 'view'; id: string } | null>(null)
  const all = [...(list.data?.inherited ?? []), ...(list.data?.instructions ?? [])]
  const sheetTarget: SheetTarget | null = !target ? null : target.kind === 'new' ? target
    : (() => { const i = all.find((x) => x.id === target.id); return i ? { kind: target.kind, instruction: i } : null })()
  if (agentsError instanceof ApiError && agentsError.code === 'module_disabled') return <ModuleOff module="ai" />
  if (agentsError) return <ErrorState error={agentsError} />
  if (!info) return <div className="grid gap-4 lg:grid-cols-2" aria-busy="true" aria-label="Loading agents">{[0, 1].map((n) => <Skeleton key={n} className="h-96 rounded-xl" />)}</div>
  // TES-551 (M2): custom agents have their own section (components/ai/agents/CustomAgents.tsx).
  const builtins = info.agents.filter((a) => a.kind !== 'custom')
  return (
    <div className="space-y-4" data-testid="agents-view">
      <h2 className="text-sm font-semibold">Built-in agents <span className="font-normal text-muted-foreground tabular-nums">{builtins.length}</span></h2>
      {builtins.length === 0
        ? <EmptyState variant="card" title="No agents">This project has no agents yet.</EmptyState>
        : (
          <div className="grid items-start gap-4 lg:grid-cols-2">
            {builtins.map((a) => (
              <AgentCard key={a.id} agent={a} canWrite={canWrite} previewTo={previewTo?.(a)}
                rows={(list.data?.instructions ?? []).filter((i) => i.level === 'agent' && i.agentId === a.id)} loading={list.isLoading} error={list.error} onRetry={() => list.refetch()}
                onOpen={(i) => setTarget({ kind: canWrite ? 'edit' : 'view', id: i.id })} onAdd={a.kind === 'assistant' ? undefined : () => setTarget({ kind: 'new', defaults: { level: 'agent', agent: a.slug } })} />
            ))}
          </div>
        )}
      <InstructionSheet scope={scope} target={sheetTarget} onClose={() => setTarget(null)} onStart={(t) => setTarget(t.kind === 'new' ? t : { kind: 'edit', id: t.instruction.id })}
        canWrite={canWrite} project={info} related={all} levelOfScope="project" />
    </div>
  )
}

function AgentCard({ agent: a, canWrite, previewTo, rows, loading, error, onRetry, onOpen, onAdd }: {
  agent: AiAgent; canWrite: boolean; previewTo?: string; rows: Instruction[]; loading: boolean; error: unknown; onRetry: () => unknown; onOpen: (i: Instruction) => void; /** Left out: it takes no new instructions. */ onAdd?: () => void
}) {
  const p = useProject()
  const qc = useQueryClient()
  const fixed = ABOUT[a.slug] ?? ABOUT[a.kind] // a module's built-in agent has its own entry (digest), before its kind's
  const about = fixed ?? { does: a.description, off: 'It stops at once.', autonomy: AUTONOMY_LABEL[a.autonomy as Autonomy] ?? a.autonomy }
  const named = !fixed || a.kind === 'assistant'
  const [name, setName] = useState(a.name)
  const [description, setDescription] = useState(a.description)
  useEffect(() => { setName(a.name); setDescription(a.description) }, [a.name, a.description])
  const dirty = name.trim() !== a.name || description.trim() !== a.description
  const [busy, setBusy] = useState<'save' | 'switch' | null>(null)
  const nameBad = !name.trim() || name.trim().length > 60
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: instructionKeys.agents(p.pid) })
    void qc.invalidateQueries({ queryKey: agentKeys.status(p.pid) })
    void qc.invalidateQueries({ queryKey: assistantKeys.status(p.pid, p.ds) })
    void qc.invalidateQueries({ queryKey: ['ai-gov'] })
  }
  const save = async () => {
    setBusy('save')
    try { await agentsApi(p.pid).update(a.slug, { ...(named ? { name: name.trim() } : {}), description: description.trim() }); await refresh(); toast.success(`${name.trim()} saved`) }
    catch (e) { toast.error(describeError(e).title, { description: describeError(e).description }) } finally { setBusy(null) }
  }
  const toggle = async (on: boolean) => {
    if (!on && !(await confirmDialog({ title: `Turn off ${a.name}?`, description: about.off, confirmLabel: 'Turn off', destructive: true }))) return
    setBusy('switch')
    try { await agentsApi(p.pid).setEnabled(a.slug, on); await refresh(); toast.success(on ? `${a.name} is on` : `${a.name} is off`) }
    catch (e) { toast.error(describeError(e).title, { description: describeError(e).description }) } finally { setBusy(null) }
  }
  const Icon = agentIcon(a.kind)
  const instructionsTo = p.to('settings', 'ai', 'instructions')
  const personasTo = p.to('settings', 'ai', 'personas')
  const id = (s: string) => `agent-${a.slug}-${s}`
  return (
    <section className={cn('group/agent flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-sm transition-[border-color,box-shadow] duration-150 dark:border-input dark:bg-secondary',
      'hover:border-brand/30 hover:shadow-md focus-within:border-brand/40 focus-within:shadow-md', !a.enabled && 'bg-muted/30')}
      aria-labelledby={id('title')} data-testid="agent-card" data-agent={a.slug} data-enabled={a.enabled}>
      <header className="flex items-start gap-3 border-b px-4 py-3.5">
        <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-xl border', a.enabled ? 'border-brand/20 bg-brand/10 text-brand' : 'bg-muted text-muted-foreground')} aria-hidden><Icon className="size-5" /></span>
        <div className="min-w-0 flex-1 space-y-1">
          <h3 id={id('title')} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
            <span className="[overflow-wrap:anywhere]">{a.name}</span>
            <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal dark:bg-input/60">Built-in</Badge>
            <span className="font-mono text-[11px] font-normal text-muted-foreground">{a.slug}</span>
          </h3>
          <p className="text-xs text-muted-foreground">{about.does}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          {busy === 'switch' && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />}
          <Switch checked={a.enabled} onCheckedChange={toggle} disabled={!canWrite || !!busy} aria-label={`${a.name} on`} data-testid="agent-enabled" />
        </div>
      </header>
      <div className="grid gap-4 px-4 py-4">
        {!a.enabled && <Notice size="sm" data-testid="agent-off-note"><span className="font-medium">Off.</span> {about.off}</Notice>}
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Acts as</dt><dd>{a.slug === 'digest' ? 'The digest: it reads only the copy it summarizes' : 'The person who uses it, with their access'}</dd>
          <dt className="text-muted-foreground">On its own</dt><dd>{about.autonomy}</dd>
          <dt className="text-muted-foreground">Version</dt><dd className="tabular-nums">v{a.version}</dd>
        </dl>
        {named && <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (dirty && !nameBad) void save() }} aria-label={fixed ? `${a.name}: name` : `${a.name}: name and description`}>
          <div className="grid gap-1.5">
            <Label htmlFor={id('name')}>Name</Label>
            <Input id={id('name')} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} disabled={!canWrite} aria-invalid={nameBad || undefined} data-testid="agent-name" />
            {a.kind === 'assistant' && <p className="text-xs text-muted-foreground">How it introduces itself, and the panel's title: Ask {name.trim() || a.name}.</p>}
          </div>
          {/* TES-730: a built-in agent says what it does in its header, in fixed words; only an agent without them has a description to edit. */}
          {!fixed && (
            <div className="grid gap-1.5">
              <Label htmlFor={id('description')}>Description</Label>
              <Textarea id={id('description')} rows={2} value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} disabled={!canWrite} placeholder="What it is for, for the people who read this page" data-testid="agent-description" />
            </div>
          )}
          {canWrite && dirty && (
            <SaveBar variant="inline" dirty saving={busy === 'save'} disabled={!!busy || nameBad} onReset={() => { setName(a.name); setDescription(a.description) }} resetLabel="Undo"
              shortcut={false} guard={`The changes to the ${a.name} agent are not saved. Leave without saving?`} saveTestId="agent-save" />
          )}
        </form>}
        {a.kind === 'assistant' && !loading && !error && rows.length === 0 ? (
          <p className="border-t pt-4 text-sm text-muted-foreground" data-testid="agent-voice">How it answers is a <Link to={personasTo} className="font-medium text-foreground underline underline-offset-2">persona</Link>. How to write here is a <Link to={instructionsTo} className="font-medium text-foreground underline underline-offset-2">project instruction</Link>.</p>
        ) : <div className="grid gap-2 border-t pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-medium">Its instructions <span className="font-normal text-muted-foreground tabular-nums">{rows.length}</span></h4>
            <span className="flex-1" />
            {canWrite && onAdd && <Button variant="outline" size="sm" onClick={onAdd} data-testid="agent-add-instruction"><Plus />Add</Button>}
          </div>
          <p className="text-xs text-muted-foreground">{a.kind === 'assistant' ? <>In every one of its prompts, whichever persona answers. New ones are not added here: how it answers is a <Link to={personasTo} className="underline underline-offset-2 hover:text-foreground">persona</Link>.</> : a.slug === 'digest' ? 'Rules for every digest summary it writes, on top of the project’s instructions.' : 'Rules for everything the AI actions write, on top of the project’s instructions.'}</p>
          {loading ? <Skeleton className="h-14 rounded-lg" /> : error ? <ErrorState size="compact" title="Its instructions could not be loaded" error={error} onRetry={onRetry} />
            : rows.length === 0 ? <EmptyState variant="card" size="compact" title="No instructions of its own" data-testid="agent-instructions-empty" />
            : (
              <ul className="divide-y overflow-hidden rounded-lg border" data-testid="agent-instructions">
                {rows.map((i) => {
                  const A = ACTIVATION_ICON[i.activation]
                  return (
                    <li key={i.id}>
                      <button type="button" onClick={() => onOpen(i)} className="flex w-full min-w-0 items-center gap-2.5 px-3 py-2 text-left transition-colors outline-none hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset" data-testid="agent-instruction" data-slug={i.slug}>
                        <A className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{i.title}</span><span className="block truncate text-xs text-muted-foreground">{i.body.split('\n').find((l) => l.trim())}</span></span>
                        <ActivationBadge i={i} />
                        {!i.enabled && <StateBadge state="disabled" />}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
        </div>}
      </div>
      {previewTo && (
        <footer className="mt-auto flex justify-end border-t px-4 py-2.5">
          <Button variant="ghost" size="sm" asChild><Link to={previewTo} data-testid="agent-preview"><Eye />Preview its prompt</Link></Button>
        </footer>
      )}
    </section>
  )
}

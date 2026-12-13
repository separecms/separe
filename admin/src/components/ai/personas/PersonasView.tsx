// TES-777: the assistant's personas at one level (Server admin › AI › Personas, the organization's AI settings,
// Settings › AI › Personas). Every persona this level sees, with its switch and the default; the level's own personas
// are created, edited and deleted here. TES-782: a row opens the persona's detail (PersonaDetail: what it is and what
// shapes its answers); New persona and Edit open the editor dialog (PersonaEditor), whose "How it answers" is the
// instruction limited to the persona (persona-<id> at this level).
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { toastError } from '@/lib/toast'
import { EFFORT_LABEL, personaInstructionSlug, personasApi, personasKey, usePersonas, type Persona, type PersonaChange } from '@/lib/personas'
import { instructionKeys, instructionsApi, type InstructionScope } from '@/lib/instructions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { PersonaDetail } from './PersonaDetail'
import { PersonaEditor } from './PersonaEditor'
import { LEVEL_NAME, OFF_BY, PersonaIcon, isOwn, lockedWhy, sourceLabel, switchLocked } from './parts'

type Open = { kind: 'detail' | 'edit'; id: string } | { kind: 'new' } | null

/**
 * `headed`: its own heading and text (a section of a longer page); without it the page's header says what it is.
 * `instructionsTo`: the Instructions screen of this level (a persona's detail links its instructions there).
 */
export function PersonasView({ scope, canWrite, headed, instructionsTo }: { scope: InstructionScope; canWrite: boolean; headed?: boolean; instructionsTo: string }) {
  const q = usePersonas(scope)
  const qc = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const [open, setOpen] = useState<Open>(null)
  const v = q.data
  const save = async (key: string, change: PersonaChange, done?: string) => {
    setBusy(key)
    try {
      const r = await personasApi(scope).set(change)
      qc.setQueryData(personasKey(scope), r)
      void qc.invalidateQueries({ queryKey: ['assistant-status'] }) // the chat's picker
      if (done) toast.success(done)
      return true
    } catch (e) { toastError(e); return false } finally { setBusy(null) }
  }
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!v) return <div className="space-y-3" aria-busy="true" aria-label="Loading the personas"><Skeleton className="h-16 rounded-xl" /><Skeleton className="h-48 rounded-xl" /></div>
  const own = v.stored.list
  const enabled = v.personas.filter((p) => p.enabled)
  const toggle = (p: Persona, on: boolean) => void save(p.id, { enabled: { [p.id]: on ? null : false } })
  const remove = async (p: Persona) => {
    if (!(await confirmDialog({ title: `Delete the persona ${p.name}?`, description: `Conversations that used it go on with the default. Its own text (How ${p.name} answers) is deleted with it; other instructions limited to it stay and apply to no one until you change them.`, confirmLabel: 'Delete', destructive: true }))) return
    if (!(await save(p.id, { personas: own.filter((x) => x.id !== p.id) }, 'Persona deleted'))) return
    setOpen(null)
    // Its own text goes with it (the instruction persona-<id> of this level), when there is one.
    try {
      const list = await qc.fetchQuery({ queryKey: instructionKeys.list(scope, {}), queryFn: () => instructionsApi(scope).list({}), staleTime: 0 })
      const text = list.instructions.find((i) => i.level === scope.kind && i.slug === personaInstructionSlug(p.id))
      if (text) { await instructionsApi(scope).remove(text.id); void qc.invalidateQueries({ queryKey: instructionKeys.scope(scope) }) }
    } catch (e) { toastError(e) }
  }
  const detail = open?.kind === 'detail' ? v.personas.find((p) => p.id === open.id) : undefined
  const editing = open?.kind === 'edit' ? own.find((x) => x.id === open.id) : undefined
  return (
    <section className="space-y-4" data-testid="personas" aria-label={headed ? undefined : 'Personas'} aria-labelledby={headed ? 'personas-title' : undefined}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          {headed && <h2 id="personas-title" className="text-base font-semibold">Personas</h2>}
          <p className={headed ? 'mt-1 max-w-2xl text-sm text-muted-foreground' : 'max-w-2xl text-sm text-muted-foreground'}>{headed ? 'How the assistant answers: people pick one under the message box (“Answer as”). A persona never changes what the assistant may do. ' : ''}Open a persona to see what shapes its answers. Switched off here, a persona is off for {LEVEL_NAME[scope.kind]}{scope.kind === 'project' ? '' : ' and below'}.</p>
        </div>
        {canWrite && <Button size="sm" onClick={() => setOpen({ kind: 'new' })} data-testid="persona-new"><Plus />New persona</Button>}
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
        <Label htmlFor="persona-default" className="shrink-0">Default</Label>
        <Select value={v.stored.default ?? '__inherit'} disabled={!canWrite || !!busy} onValueChange={(x) => void save('default', { default: x === '__inherit' ? null : x }, 'Default saved')}>
          <SelectTrigger id="persona-default" className="w-full sm:w-64" data-testid="persona-default"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__inherit">{scope.kind === 'instance' ? 'Separe (built-in)' : `${v.personas.find((p) => p.id === v.default)?.name ?? v.default} (inherited)`}</SelectItem>
            {enabled.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">For a new conversation of someone who never picked one. Each person's last choice wins.</p>
      </div>

      {v.personas.length === 0 ? <EmptyState variant="card" title="No personas here" /> : (
        <ul className="divide-y overflow-hidden rounded-xl border bg-card" aria-label="Personas">
          {v.personas.map((p) => (
            <PersonaRow key={p.id} p={p} scope={scope} isDefault={p.id === v.default} canWrite={canWrite} busy={busy === p.id}
              onOpen={() => setOpen({ kind: 'detail', id: p.id })} onToggle={(on) => toggle(p, on)} />
          ))}
        </ul>
      )}
      {canWrite && !own.length && <p className="text-xs text-muted-foreground">No persona of {LEVEL_NAME[scope.kind]}’s own yet. <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setOpen({ kind: 'new' })}>Create one</Button> for a voice of your own, such as an SEO writer or a support helper.</p>}

      {detail && (
        <PersonaDetail scope={scope} persona={detail} isDefault={detail.id === v.default} canWrite={canWrite} busy={busy === detail.id || busy === 'default'} instructionsTo={instructionsTo}
          onToggle={(on) => toggle(detail, on)} onSetDefault={() => void save('default', { default: detail.id }, `${detail.name} is the default`)}
          onEdit={() => setOpen({ kind: 'edit', id: detail.id })} onDelete={() => void remove(detail)} onClose={() => setOpen(null)} />
      )}
      {(open?.kind === 'new' || editing) && (
        <PersonaEditor key={editing?.id ?? 'new'} scope={scope} view={v} initial={editing ?? null}
          onClose={() => setOpen(editing ? { kind: 'detail', id: editing.id } : null)} onSaved={(id) => setOpen({ kind: 'detail', id })} />
      )}
    </section>
  )
}

function PersonaRow({ p, scope, isDefault, canWrite, busy, onOpen, onToggle }: { p: Persona; scope: InstructionScope; isDefault: boolean; canWrite: boolean; busy: boolean; onOpen: () => void; onToggle: (on: boolean) => void }) {
  const locked = switchLocked(p, scope)
  return (
    <li className="relative flex items-center gap-3 p-3 transition-colors hover:bg-muted/40" data-testid="persona-row" data-persona={p.id} data-enabled={p.enabled}>
      <PersonaIcon icon={p.icon} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* The whole row opens the detail (the button's area covers it); the switch sits above it. */}
          <button type="button" onClick={onOpen} className="text-left text-sm font-medium after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset [overflow-wrap:anywhere]"
            aria-label={`${p.name}: open the details`} data-testid="persona-open">{p.name}</button>
          <Badge variant="outline" className="h-5 text-[11px] font-normal">{sourceLabel(p)}</Badge>
          {isDefault && <Badge className="h-5 text-[11px]" data-testid="persona-is-default">Default</Badge>}
          {p.effort && <Badge variant="secondary" className="h-5 text-[11px] font-normal max-sm:hidden">{EFFORT_LABEL[p.effort]}</Badge>}
          {isOwn(p, scope) && <span className="sr-only">(made here)</span>}
        </div>
        <p className="line-clamp-2 text-xs text-muted-foreground">{p.description || 'No description'}{!p.enabled ? ` · ${OFF_BY[p.switchSource]}` : ''}</p>
      </div>
      <div className="relative z-10 flex shrink-0 items-center gap-2">
        {busy && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Saving" />}
        <Switch checked={p.enabled} disabled={!canWrite || busy || locked} onCheckedChange={onToggle} aria-label={`${p.name}: ${p.enabled ? 'on' : 'off'}`}
          title={locked ? lockedWhy(p) : undefined} data-testid="persona-switch" />
      </div>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </li>
  )
}

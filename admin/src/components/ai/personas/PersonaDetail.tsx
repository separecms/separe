// TES-782: one persona in a dialog (full screen on a phone): what it is, where it can be picked, whether it is the
// default, its effort, the tools it loads first, its suggested questions, and what shapes its answers: the built-in or
// plugin guidance, the description, and every instruction limited to it (each opens in Instructions; Add starts a new
// one limited to it). Built-ins, plugin personas and those of a level above are read-only here (their switch and
// "Set as default" stay); this level's own are edited and deleted from here.
import { Link } from 'react-router'
import { ArrowUpRight, Loader2, Pencil, Plus, Star, Trash2 } from 'lucide-react'
import { EFFORT_OPTIONS, type Persona } from '@/lib/personas'
import type { Instruction, InstructionScope } from '@/lib/instructions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { ErrorState } from '@/components/app/common'
import { LevelBadge, StateBadge } from '@/components/ai/instructions/parts'
import { cn } from '@/lib/utils'
import { OFF_BY, PersonaIcon, Section, availability, isOwn, isOwnText, lockedWhy, sourceLabel, switchLocked, usePersonaInstructions, useToolsets } from './parts'

/** Full screen on a phone, a centred dialog from `sm` up. */
export const PERSONA_DIALOG = 'flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 max-sm:inset-0 max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none'

export function PersonaDetail({ scope, persona: p, isDefault, canWrite, busy, instructionsTo, onToggle, onSetDefault, onEdit, onDelete, onClose }: {
  scope: InstructionScope
  persona: Persona
  isDefault: boolean
  canWrite: boolean
  busy: boolean
  /** The Instructions screen of this level (?open=<id> opens one, ?persona=<id> starts one limited to the persona). */
  instructionsTo: string
  onToggle: (on: boolean) => void
  onSetDefault: () => void
  onEdit: () => void
  onDelete: () => void
  onClose: () => void
}) {
  const own = isOwn(p, scope)
  const ins = usePersonaInstructions(scope, true)
  const toolsets = useToolsets(p.toolsets.length > 0)
  const locked = switchLocked(p, scope)
  const effort = EFFORT_OPTIONS.find((o) => o.value === (p.effort ?? ''))!
  const limited = ins.limitedTo(p.id)
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className={cn(PERSONA_DIALOG, 'sm:max-w-2xl')} data-testid="persona-detail" data-persona={p.id}>
        <header className="flex shrink-0 items-start gap-3 border-b px-4 py-4 pr-12 sm:px-6">
          <PersonaIcon icon={p.icon} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <DialogTitle className="text-base font-semibold [overflow-wrap:anywhere]">{p.name}</DialogTitle>
            <DialogDescription className="text-sm [overflow-wrap:anywhere]">{p.description || 'No description.'}</DialogDescription>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline" className="h-5 text-[11px] font-normal">{sourceLabel(p)}</Badge>
              {isDefault && <Badge className="h-5 text-[11px]">Default</Badge>}
              {!p.enabled && <Badge variant="secondary" className="h-5 text-[11px] font-normal">{OFF_BY[p.switchSource]}</Badge>}
              <span className="font-mono text-[11px] text-muted-foreground">id {p.id}</span>
            </div>
          </div>
        </header>

        <div className="relative min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-5 sm:px-6">
          <Section title="Where it is available" id="persona-detail-where">
            <div className="divide-y rounded-lg border">
              <div className="flex items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium" id="persona-detail-on">{p.enabled ? 'On' : OFF_BY[p.switchSource]}</p>
                  <p className="text-xs text-muted-foreground">{availability(p)}</p>
                </div>
                {busy && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Saving" />}
                <Switch checked={p.enabled} disabled={!canWrite || busy || locked} onCheckedChange={onToggle} aria-labelledby="persona-detail-on" title={locked ? lockedWhy(p) : undefined} data-testid="persona-detail-switch" />
              </div>
              <div className="flex flex-wrap items-center gap-3 p-3">
                <div className="min-w-0 flex-1 basis-56">
                  <p className="text-sm font-medium">{isDefault ? 'The default here' : 'Not the default'}</p>
                  <p className="text-xs text-muted-foreground">The default answers in a new conversation of someone who never picked a persona. Each person’s last choice wins.</p>
                </div>
                {canWrite && !isDefault && p.enabled && <Button variant="outline" size="sm" onClick={onSetDefault} disabled={busy} data-testid="persona-set-default"><Star />Set as default</Button>}
              </div>
            </div>
          </Section>

          <Section title="What shapes its answers" id="persona-detail-shapes" hint="The assistant follows these while the persona is picked. They change how it answers, never what it may do.">
            <div className="space-y-3">
              {p.source === 'builtin' || p.source === 'plugin' ? (
                <div className="rounded-lg border bg-muted/40 p-3" data-testid="persona-guidance">
                  <p className="mb-1 text-xs font-medium text-muted-foreground">{p.source === 'builtin' ? 'Built-in guidance' : `Guidance from the plugin ${p.plugin}`} (read-only)</p>
                  {p.guidance
                    ? <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{p.guidance}</p>
                    : <p className="text-sm text-muted-foreground">{p.id === 'separe' ? 'None: Separe answers with the platform’s own rules, short and to the point.' : `None: the assistant reads the description (“${p.description}”).`}</p>}
                </div>
              ) : (
                <div className="rounded-lg border bg-muted/40 p-3" data-testid="persona-guidance">
                  <p className="mb-1 text-xs font-medium text-muted-foreground">Its description</p>
                  <p className="text-sm [overflow-wrap:anywhere]">{p.description ? `“${p.description}”` : 'No description.'}</p>
                  <p className="mt-1 text-xs text-muted-foreground">The assistant reads it with every answer, together with the instructions below.</p>
                </div>
              )}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium text-muted-foreground">Instructions limited to {p.name}</p>
                  {canWrite && <Button variant="ghost" size="sm" asChild><Link to={`${instructionsTo}?persona=${encodeURIComponent(p.id)}`} onClick={onClose} data-testid="persona-add-instruction"><Plus />Add an instruction</Link></Button>}
                </div>
                {ins.q.error ? <ErrorState error={ins.q.error} onRetry={() => ins.q.refetch()} />
                  : !ins.q.data ? <Skeleton className="h-14 rounded-lg" />
                  : limited.length === 0 ? <p className="rounded-lg border border-dashed px-3 py-3 text-center text-xs text-muted-foreground" data-testid="persona-instructions-empty">None yet. {own && canWrite ? 'Write how it answers with Edit, or add' : 'Add'} an instruction limited to it for rules of your own.</p>
                  : <ul className="divide-y rounded-lg border" data-testid="persona-instructions">{limited.map((i) => <InstructionRow key={i.id} i={i} self={isOwnText(i, p.id, scope)} to={`${instructionsTo}?open=${encodeURIComponent(i.id)}`} onOpen={onClose} />)}</ul>}
              </div>
            </div>
          </Section>

          <Section title="Effort" id="persona-detail-effort">
            <p className="text-sm"><span className="font-medium">{effort.label}.</span> <span className="text-muted-foreground">{effort.hint}</span></p>
          </Section>

          <Section title="Tools it loads first" id="persona-detail-tools" hint="Loaded with the first message, so answers that need them start faster. They never widen what the assistant may do.">
            {p.toolsets.length === 0 ? <p className="text-sm text-muted-foreground">None: it starts with the core tools and loads more when a question needs them.</p> : (
              <ul className="grid gap-2 sm:grid-cols-2" data-testid="persona-detail-toolsets">
                {p.toolsets.map((name) => {
                  const t = toolsets.data?.find((x) => x.name === name)
                  return (
                    <li key={name} className="rounded-lg border p-2.5">
                      <p className="text-sm font-medium">{t?.title ?? name}</p>
                      {t ? <p className="line-clamp-2 text-xs text-muted-foreground">{t.description}</p> : toolsets.isLoading ? <Skeleton className="mt-1 h-3 w-3/4" /> : <p className="text-xs text-muted-foreground">Not a toolset on this server: it loads nothing.</p>}
                    </li>
                  )
                })}
              </ul>
            )}
          </Section>

          <Section title="Suggested questions" id="persona-detail-starters" hint="The clickable suggestions in an empty chat while this persona is picked.">
            {p.starters.length === 0 ? <p className="text-sm text-muted-foreground">None: an empty chat shows the general suggestions.</p> : (
              <ul className="flex flex-wrap gap-1.5" data-testid="persona-detail-starters">
                {p.starters.map((s) => <li key={s} className="rounded-md border bg-card px-2 py-1 text-xs [overflow-wrap:anywhere]">{s}</li>)}
              </ul>
            )}
          </Section>
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-4 py-3 sm:px-6">
          {own && canWrite ? (
            <>
              <Button variant="ghost" className="mr-auto text-destructive hover:text-destructive" onClick={onDelete} disabled={busy} data-testid="persona-delete"><Trash2 />Delete</Button>
              <Button variant="outline" onClick={onClose}>Close</Button>
              <Button onClick={onEdit} data-testid="persona-edit"><Pencil />Edit</Button>
            </>
          ) : (
            <>
              {!own && <p className="mr-auto text-xs text-muted-foreground">{p.source === 'builtin' || p.source === 'plugin' ? 'Built-in and plugin personas are read-only.' : `Made at ${p.source === 'instance' ? 'the server' : 'the organization'}: change it there.`}</p>}
              <Button variant="outline" onClick={onClose}>Close</Button>
            </>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  )
}

function InstructionRow({ i, self, to, onOpen }: { i: Instruction; self: boolean; to: string; onOpen: () => void }) {
  const preview = i.body.replace(/\s+/g, ' ').trim()
  return (
    <li className="relative flex items-start gap-3 p-3 hover:bg-muted/40" data-testid="persona-instruction" data-slug={i.slug}>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Link to={to} onClick={onOpen} className="text-sm font-medium after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:rounded-lg focus-visible:after:ring-3 focus-visible:after:ring-ring/50 [overflow-wrap:anywhere]">{i.title}</Link>
          <LevelBadge level={i.level} detail={i.level === 'dataset' ? i.dataset : null} />
          {self && <Badge variant="secondary" className="h-5 text-[11px] font-normal">How it answers</Badge>}
          {i.state && i.state !== 'active' && <StateBadge state={i.state} />}
        </div>
        <p className="line-clamp-2 text-xs text-muted-foreground">{preview}</p>
      </div>
      <ArrowUpRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
    </li>
  )
}

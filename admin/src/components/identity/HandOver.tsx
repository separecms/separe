// TES-985: somebody leaves a project, an organization or the server: what they leave, one person to take it over, and the
// removal, in one dialog. With nothing to hand over it is the short confirmation. `handOverDialog` opens it from any
// screen; `LeavesList` is the same list on a member's page.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AtSign, Bot, CalendarClock, ChevronRight, ChevronsUpDown, Loader2, LockKeyhole, PenLine, UserRound, Workflow } from 'lucide-react'
import { toast } from 'sonner'
import type { MemberPlan } from '@/lib/identity'
import { describeError } from '@/lib/api'
import { formatInZone } from '@/lib/releases'
import { handOverApi, handedOverText, handedOverTotals, invalidateHandOver, leavesKey, type Candidate, type HandOverInput, type HandOverView, type Leaves, type Left, type LeftDocument, type LeftProject, type ProjectHandOver } from '@/lib/handover'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'
import { create } from '@/components/app/store'
import { ErrorState, SectionCard } from '@/components/app/common'
import { UserAvatar } from '@/components/app/UserAvatar'
import { MemberPlanView } from './roles'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'

// ---------------------------------------------------------------- the list
const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : more}`

interface Item { key: string; label: string; to: string | null; sub?: string }
function Row({ icon: Icon, title, text, left, items, testId }: { icon: typeof Bot; title: string; text: ReactNode; left: Left<unknown>; items: Item[]; testId: string }) {
  const [open, setOpen] = useState(false)
  const more = left.total - left.hidden - items.length
  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <li className="min-w-0" data-testid={testId} data-total={left.total}>
        <CollapsibleTrigger className="group flex w-full items-start gap-3 px-3 py-2.5 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{title}</span><span className="block text-xs text-muted-foreground">{text}</span></span>
          <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" aria-hidden />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="space-y-1 pr-3 pb-3 pl-10 text-sm">
            {items.map((x) => (
              <li key={x.key} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                {/* A new tab: the dialog stays as it is. */}
                {x.to ? <Link to={x.to} target="_blank" className="min-w-0 rounded-sm underline-offset-2 [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring">{x.label}</Link> : <span className="min-w-0 [overflow-wrap:anywhere]">{x.label}</span>}
                {x.sub && <span className="text-xs text-muted-foreground">{x.sub}</span>}
              </li>
            ))}
            {more > 0 && <li className="text-xs text-muted-foreground">And {more.toLocaleString()} more.</li>}
            {left.hidden > 0 && <li className="text-xs text-muted-foreground">{items.length ? 'And ' : ''}{left.hidden.toLocaleString()} you may not open.</li>}
          </ul>
        </CollapsibleContent>
      </li>
    </Collapsible>
  )
}

/** What one person leaves in one project. `texts`: what happens with each kind (the dialog); without, what each kind is. */
export function LeavesList({ project, leaves: l, movable, self, former }: { project: LeftProject['project']; leaves: Leaves; /** Somebody can take things over here. */ movable: boolean; self?: boolean; former?: boolean }) {
  const at = (ds: string | null, ...segs: string[]) => (ds ? `/p/${project.id}/${[ds, ...segs].map(encodeURIComponent).join('/')}` : null)
  const doc = (d: LeftDocument, sub?: string): Item => ({ key: `${d.dataset}:${d.id}`, label: d.title, to: at(d.dataset, 'content', d.type, d.id), sub })
  const them = self ? 'you' : 'them', they = self ? 'you' : 'they', They = self ? 'You' : 'They'
  return (
    <ul className="divide-y rounded-lg border" data-testid="leaves-list">
      {l.planned.total > 0 && (
        <Row testId="leaves-planned" icon={CalendarClock} left={l.planned} title={many(l.planned.total, 'planned publish', 'planned publishes')}
          text={movable ? `The person you pick takes ${l.planned.total === 1 ? 'it' : 'these'} over. Otherwise it waits in the Inbox when the time comes, until somebody decides.` : 'When the time comes, it waits in the Inbox until somebody decides.'}
          items={l.planned.items.map((x) => ({
            key: `${x.kind}:${x.id}`, label: x.title, to: x.kind === 'release' ? at(x.dataset, 'releases', x.id) : x.type && x.documentId ? at(x.dataset, 'content', x.type, x.documentId) : null,
            sub: `${x.kind === 'release' ? `Release, ${many(x.documents ?? 0, 'document')}, ` : x.action === 'unpublish' ? 'Unpublish ' : ''}${formatInZone(x.at, x.timezone)}`,
          }))} />
      )}
      {l.access && l.access.total > 0 && (
        <Row testId="leaves-access" icon={LockKeyhole} left={l.access} title={`${many(l.access.total, 'restricted document')} only ${they} manage`}
          text={movable ? `The person you pick gets full access. Otherwise only project admins can share ${l.access.total === 1 ? 'it' : 'them'}.` : former ? `Only project admins can share ${l.access.total === 1 ? 'it' : 'them'} now.` : `Nobody but project admins could share ${l.access.total === 1 ? 'it' : 'them'} without ${them}.`} items={l.access.items.map((d) => doc(d))} />
      )}
      {l.documents.total > 0 && (
        <Row testId="leaves-documents" icon={AtSign} left={l.documents} title={`${many(l.documents.total, 'document')} ${l.documents.total === 1 ? 'names' : 'name'} ${them} in a field`}
          text={`${l.documents.total === 1 ? 'It stays as it is' : 'These stay as they are'}${movable ? `, unless you replace ${them} below` : ''}.`} items={l.documents.items.map((d) => doc(d, d.fields.join(', ')))} />
      )}
      {l.automations && l.automations.total > 0 && (
        <Row testId="leaves-automations" icon={Workflow} left={l.automations} title={many(l.automations.total, 'automation')}
          text={`${They} turned ${l.automations.total === 1 ? 'it' : 'them'} on, so ${l.automations.total === 1 ? 'it pauses' : 'they pause'}. Somebody has to turn ${l.automations.total === 1 ? 'it' : 'each'} on again.`}
          items={l.automations.items.map((x) => ({ key: x.id, label: x.title, to: at(project.dataset, 'automations', x.id) }))} />
      )}
      {l.agents.total > 0 && (
        <Row testId="leaves-agents" icon={Bot} left={l.agents} title={many(l.agents.total, 'AI agent')}
          text={`${l.agents.total === 1 ? 'It works' : 'They work'} with ${self ? 'your' : 'their'} rights and ${l.agents.total === 1 ? 'stops' : 'stop'}. An admin has to turn ${l.agents.total === 1 ? 'it' : 'each'} on again.`}
          items={l.agents.items.map((x) => ({ key: x.id, label: x.title, to: at(project.dataset, 'settings', 'ai', 'agents', x.slug) }))} />
      )}
      {l.authors.total > 0 && (
        <Row testId="leaves-authors" icon={PenLine} left={l.authors} title={`${many(l.authors.total, 'author page')} about ${them}`}
          text="Bylines do not change. To credit somebody else, select the documents in Content and use Set a field…" items={l.authors.items.map((d) => doc(d, d.credits ? `credited in ${many(d.credits, 'document')}` : undefined))} />
      )}
    </ul>
  )
}

/** The lists of every project and person that leave something, with a heading when there is more than one. */
function Sections({ view, self }: { view: HandOverView; self?: boolean }) {
  const parts = view.projects.flatMap((p) => p.people.filter((l) => !l.nothing).map((l) => ({ p, l })))
  const people = Math.max(0, ...view.projects.map((p) => p.people.length)) > 1, projects = view.projects.length > 1
  return (
    <div className="space-y-4">
      {parts.map(({ p, l }) => (
        <section key={`${p.project.id}:${l.user.id}`} className="space-y-2" aria-label={[people && l.user.name, projects && p.project.name].filter(Boolean).join(', ') || 'What they leave'} data-testid="leaves" data-user={l.user.id} data-project={p.project.id}>
          {(people || projects) && <h3 className="text-sm font-medium [overflow-wrap:anywhere]">{[people && l.user.name, projects && p.project.name].filter(Boolean).join(' · ')}</h3>}
          <LeavesList project={p.project} leaves={l} movable={p.canHandOver} self={self} />
        </section>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- the person who takes over
export function CandidatePicker({ id, value, onChange, people, projects, disabled }: { id: string; value: string; onChange: (id: string) => void; people: Candidate[]; /** How many projects have something to hand over. */ projects: string[]; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  const picked = people.find((x) => x.id === value)
  const where = (c: Candidate) => { const n = projects.filter((p) => c.projects.includes(p)).length; return projects.length > 1 && n < projects.length ? `in ${n} of ${projects.length} projects` : null }
  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild disabled={disabled}>
        <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} className="w-full justify-start gap-2 px-2.5 font-normal" data-testid="hand-over-to">
          {picked ? <><UserAvatar name={picked.name} email={picked.email} className="size-5" fallbackClassName="text-[10px]" /><span className="truncate">{picked.name}</span></>
            : <><UserRound className="text-muted-foreground" /><span className="text-muted-foreground">Pick a person</span></>}
          <ChevronsUpDown className="ml-auto size-3.5 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
        <Command loop>
          <CommandInput placeholder="Search people…" />
          <CommandList>
            <CommandEmpty>Nobody matches.</CommandEmpty>
            <CommandGroup>
              {people.map((c) => (
                <CommandItem key={c.id} value={`${c.name} ${c.email ?? ''} ${c.id}`} onSelect={() => { onChange(c.id); setOpen(false) }} data-checked={c.id === value} data-testid="hand-over-candidate">
                  <UserAvatar name={c.name} email={c.email} className="size-6" fallbackClassName="text-[10px]" />
                  <span className="min-w-0 flex-1"><span className="block truncate">{c.name}</span>{(c.email || where(c)) && <span className="block truncate text-xs text-muted-foreground">{[c.email !== c.name && c.email, where(c)].filter(Boolean).join(' · ')}</span>}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

// ---------------------------------------------------------------- the dialog
export interface HandOverRequest {
  title: string; description: ReactNode
  /** The plain action ("Remove member"); with things to hand over it becomes `without`. Null: hand over only, nobody is removed. */
  confirm: { label: string; without: string; withHandOver: string } | null
  /** The signed-in person leaves on their own. */
  self?: boolean
  view: () => Promise<HandOverView>
  /** What the removal does to each person (a bulk removal): blocked when a plan is not ok. */
  plan?: () => Promise<MemberPlan>
  /** The dry run of the hand-over. */
  check: (input: HandOverInput) => Promise<ProjectHandOver[]>
  /** Do it. Resolves null when it did not happen (another question was answered with no); an error stays in the dialog. */
  run: (input: HandOverInput | null) => Promise<ProjectHandOver[] | null>
}
/** `note`: what was handed over, as the second line of a success message ("Peter took over 3 planned publishes."). */
export interface HandOverDone { note?: string; /** Something is still there for somebody to take over. */ left?: true }
const request = create<(HandOverRequest & { resolve: (r: HandOverDone | null) => void }) | null>(null)
/** Opens the dialog. Resolves when it is done; null: the person cancelled, nothing happened. */
export const handOverDialog = (r: HandOverRequest): Promise<HandOverDone | null> => new Promise((resolve) => request.set({ ...r, resolve }))

/** The name is the title; the address says which person, when two share a name. */
export interface Person { id: string; name?: string | null; email: string }
const titleOf = (p: Person) => p.name || p.email
const loses = (p: Person) => (p.name && p.name !== p.email ? `${p.email} loses` : 'They lose')

/** Removing one person from a project (its Members screen, the member's page, the account's page). */
export const removeMemberRequest = (pid: string, person: Person, project?: string): HandOverRequest => ({
  title: `Remove ${titleOf(person)}${project ? ` from ${project}` : ''}?`, description: `${loses(person)} access to this project. Their user account stays.`,
  confirm: { label: 'Remove member', without: 'Remove without handing over', withHandOver: 'Hand over and remove' },
  view: () => handOverApi.view(pid, [person.id]), check: (input) => handOverApi.handOver(pid, [person.id], input, true), run: (input) => handOverApi.removeMember(pid, person.id, input),
})
/** "Member removed", with the way to what they left when nobody took it over. */
export const memberRemoved = (done: HandOverDone, open: () => void) =>
  toast.success('Member removed', { description: done.note, ...(done.left ? { duration: 12_000, action: { label: 'What they left', onClick: open } } : {}) })
/** Leaving an organization, or removing somebody from it: all its projects. `after` explains an error the caller words itself (true: said). */
export const leaveOrganizationRequest = (org: { id: string; name: string }, person: Person, self: boolean, onError?: (e: unknown) => boolean): HandOverRequest => ({
  title: self ? `Leave “${org.name}”?` : `Remove ${titleOf(person)} from ${org.name}?`, self,
  description: `${self ? 'You lose your' : `${loses(person)} their`} organization role and ${self ? 'your' : 'their'} memberships in its projects. An administrator can invite ${self ? 'you' : 'them'} again.`,
  confirm: { label: self ? 'Leave organization' : 'Remove member', without: `${self ? 'Leave' : 'Remove'} without handing over`, withHandOver: `Hand over and ${self ? 'leave' : 'remove'}` },
  view: () => handOverApi.organizationView(org.id, person.id), check: (input) => handOverApi.leaveOrganization(org.id, person.id, input, true),
  run: async (input) => { try { return await handOverApi.leaveOrganization(org.id, person.id, input) } catch (e) { if (onError?.(e)) return null; throw e } },
})

export function HandOverHost() {
  const req = request.use()
  if (!req) return null
  return <HandOverFrame req={req} close={(r) => { req.resolve(r); request.set(null) }} />
}

function HandOverFrame({ req, close }: { req: HandOverRequest; close: (r: HandOverDone | null) => void }) {
  const qc = useQueryClient()
  const id = useId()
  const [view, setView] = useState<HandOverView | null>(null)
  const [plan, setPlan] = useState<MemberPlan | null>(null)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  const [to, setTo] = useState('')
  const [documents, setDocuments] = useState(false)
  const [check, setCheck] = useState<ProjectHandOver[] | null>(null)
  const [checkError, setCheckError] = useState<unknown>(null)
  const [busy, setBusy] = useState<'with' | 'without' | null>(null)
  useEffect(() => {
    let current = true
    setLoadError(null)
    Promise.all([req.view(), req.plan?.() ?? null]).then(([v, p]) => { if (current) { setView(v); setPlan(p) } }, (e) => { if (current) setLoadError(e) })
    return () => { current = false }
  }, [attempt]) // eslint-disable-line react-hooks/exhaustive-deps
  // What the picked person would take over: asked again when the choice changes.
  const turn = useRef(0)
  useEffect(() => {
    setCheck(null); setCheckError(null)
    if (!to) return
    const mine = ++turn.current
    req.check({ to, documents }).then((r) => { if (mine === turn.current) setCheck(r) }, (e) => { if (mine === turn.current) setCheckError(e) })
  }, [to, documents]) // eslint-disable-line react-hooks/exhaustive-deps

  const lists = view?.projects.flatMap((p) => p.people.map((l) => ({ p, l }))) ?? []
  const something = lists.some((x) => !x.l.nothing)
  // Something a person can take over, in a project where the caller may hand over.
  const offers = lists.filter((x) => x.p.canHandOver && (x.l.planned.total > 0 || (x.l.access?.total ?? 0) > 0 || x.l.documents.total > 0))
  const offer = offers.length > 0 && !!view?.candidates.length
  const named = offers.reduce((n, x) => n + x.l.documents.total, 0)
  const onlyDocuments = offer && offers.every((x) => !x.l.planned.total && !x.l.access?.total)
  const loading = !view && !loadError
  const blocked = !!plan && !plan.ok
  const totals = check && handedOverTotals(check)
  const moves = !!totals && totals.planned + totals.documents + totals.access > 0
  const skipped = (check ?? []).filter((p) => p.skipped && offers.some((x) => x.p.project.id === p.project?.id))
  const person = view?.candidates.find((c) => c.id === to)
  const act = async (how: 'with' | 'without') => {
    setBusy(how)
    try {
      const r = await req.run(how === 'with' ? { to, documents } : null)
      if (!r) return
      invalidateHandOver(qc)
      const text = how === 'with' ? handedOverText(r, true) : ''
      const left = how === 'without' ? offers.length > 0 : r.some((p) => p.skipped || p.people.some((x) => x.kept.length > 0 || x.hidden > 0))
      close({ ...(text ? { note: `${person?.name} ${text}.` } : {}), ...(left ? { left: true as const } : {}) })
    } catch (e) {
      toastError(e)
      setAttempt((n) => n + 1) // the lists may have changed meanwhile
    } finally { setBusy(null) }
  }
  const failed = checkError ? describeError(checkError) : null
  return (
    <AlertDialog open onOpenChange={(o) => { if (!o && !busy) close(null) }}>
      <AlertDialogContent className={cn('flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col', (something || plan) && 'data-[size=default]:sm:max-w-xl')} data-testid="hand-over-dialog" data-state-loaded={!loading}>
        <AlertDialogHeader>
          <AlertDialogTitle>{req.title}</AlertDialogTitle>
          <AlertDialogDescription asChild><div>{req.description}</div></AlertDialogDescription>
        </AlertDialogHeader>
        {(loading || !!loadError || something || plan) && (
          <div className="-mx-1 min-h-24 flex-1 space-y-5 overflow-y-auto px-1 py-0.5">
            {loading && <div className="space-y-2" role="status" aria-label="Checking what they leave"><Skeleton className="h-4 w-48" /><Skeleton className="h-12 rounded-lg" /></div>}
            {!!loadError && <ErrorState size="compact" title={req.confirm ? 'Could not check what they leave' : undefined} error={loadError} onRetry={() => setAttempt((n) => n + 1)} />}
            {plan && <MemberPlanView plan={plan} />}
            {view && something && (
              <section className="space-y-2" aria-labelledby={`${id}-leaves`}>
                <h2 id={`${id}-leaves`} className="text-sm font-semibold">{req.self ? 'What you leave' : req.confirm ? 'What they leave' : 'What there is'}</h2>
                <Sections view={view} self={req.self} />
                {view.notes && <p className="text-xs text-muted-foreground" data-testid="leaves-notes">Personal notes are never handed over or shown to anybody. They stay private.</p>}
              </section>
            )}
          </div>
        )}
        {/* Outside the scrolling lists: the question stays in sight however long they are. */}
        {view && something && !offer && req.self && view.projects.some((p) => !p.canHandOver) && (
          <p className="text-sm text-muted-foreground" data-testid="hand-over-ask-admin">A project admin can hand these over to somebody. Ask one before you leave, if it matters.</p>
        )}
        {offer && view && (
          <section className="shrink-0 space-y-3" aria-label="Hand over">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-to`}>Who takes over</Label>
              <CandidatePicker id={`${id}-to`} value={to} onChange={setTo} people={view.candidates} projects={[...new Set(offers.map((x) => x.p.project.id))]} disabled={!!busy || blocked} />
            </div>
            {named > 0 && (
              <div className="flex items-start gap-3">
                <Switch id={`${id}-documents`} checked={documents} onCheckedChange={setDocuments} disabled={!!busy || blocked} data-testid="hand-over-documents" />
                <div className="space-y-0.5"><Label htmlFor={`${id}-documents`}>Replace {req.self ? 'you' : 'them'} in the {many(named, 'document')} that {named === 1 ? 'names' : 'name'} {req.self ? 'you' : 'them'}</Label>
                  <p className="text-xs text-muted-foreground">Changes the drafts only. Publish them to put the change live.</p></div>
              </div>
            )}
            {to && (
              <div className="space-y-2 rounded-lg bg-muted/50 px-3 py-2.5 text-sm" role="status" data-testid="hand-over-check" data-ready={!!check}>
                {failed ? <p className="text-destructive">{failed.title}{failed.description && <span className="block text-xs">{failed.description}</span>}</p>
                  : !totals ? <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin" />Checking what {person?.name ?? 'they'} may take over…</p>
                  : <>
                    <p>{moves ? <><strong className="font-medium">{person?.name}</strong> {handedOverText(check!)}.</>
                      : onlyDocuments && !documents ? <>Nothing moves yet. Turn on the switch above to replace {req.self ? 'you' : 'them'} in documents.</> : <>{person?.name} cannot take anything over.</>}</p>
                    {skipped.length > 0 && <p className="text-xs text-muted-foreground" data-testid="hand-over-skipped">{person?.name} is not in {skipped.map((p) => p.project?.name).join(', ')}. What is there stays.</p>}
                    {(totals.kept.length > 0 || totals.hidden > 0) && (
                      <div className="space-y-1 text-xs text-muted-foreground" data-testid="hand-over-kept">
                        <p>{many(totals.kept.length + totals.hidden, 'item')} {totals.kept.length + totals.hidden === 1 ? 'stays' : 'stay'}:</p>
                        <ul className="max-h-24 list-disc space-y-0.5 overflow-y-auto pl-4">
                          {totals.kept.slice(0, 5).map((k) => <li key={`${k.kind}:${k.dataset}:${k.id}`} className="[overflow-wrap:anywhere]"><span className="text-foreground">{k.title}</span>: {k.message}</li>)}
                          {totals.kept.length > 5 && <li>{(totals.kept.length - 5).toLocaleString()} more</li>}
                          {totals.hidden > 0 && <li>{totals.hidden.toLocaleString()} you may not open</li>}
                        </ul>
                      </div>
                    )}
                  </>}
              </div>
            )}
          </section>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={!!busy}>Cancel</AlertDialogCancel>
          {req.confirm && (
            <Button variant={offer ? 'outline' : 'destructive'} disabled={!!busy || loading || blocked} onClick={() => void act('without')} data-testid="hand-over-without">
              {busy === 'without' && <Loader2 className="animate-spin" />}{offer ? req.confirm.without : req.confirm.label}
            </Button>
          )}
          {offer && (
            <Button variant={req.confirm ? 'destructive' : 'default'} disabled={!!busy || blocked || !to || !moves} onClick={() => void act('with')} data-testid="hand-over-confirm">
              {busy === 'with' && <Loader2 className="animate-spin" />}{req.confirm ? req.confirm.withHandOver : 'Hand over'}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

// ---------------------------------------------------------------- on a member's page
/** "What they leave" on a member's page, for a project admin; `former`: they are not in the project any more. */
export function HandOverCard({ pid, uid, name, former, onDone }: { pid: string; uid: string; name?: string; former?: boolean; onDone?: (done: HandOverDone) => void }) {
  const q = useQuery({ queryKey: leavesKey(pid, uid), queryFn: () => handOverApi.view(pid, [uid]) })
  const p = q.data?.projects[0], l = p?.people[0]
  const movable = !!p?.canHandOver && !!l && (l.planned.total > 0 || (l.access?.total ?? 0) > 0 || l.documents.total > 0)
  const open = async () => {
    const done = await handOverDialog({
      title: former ? 'Hand over what they left' : `Hand over what ${name} has`, description: former ? 'Pick one person to take it over.' : `Pick one person to take it over. ${name} stays in the project.`,
      confirm: null, view: () => handOverApi.view(pid, [uid]), check: (input) => handOverApi.handOver(pid, [uid], input, true), run: (input) => handOverApi.handOver(pid, [uid], input!),
    })
    if (!done) return
    toast.success('Handed over', { description: done.note })
    onDone?.(done)
  }
  return (
    <SectionCard title={former ? 'What they left' : 'What they leave'} id="member-leaves" description={former ? 'It stays here until somebody takes it over.' : 'What would need somebody else if this person left the project.'}
      actions={movable && <Button type="button" variant="outline" size="sm" onClick={() => void open()} data-testid="member-hand-over">Hand over…</Button>}>
      <div data-testid="member-leaves">
        {q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
          : !p || !l ? <div className="space-y-2" role="status" aria-label="Loading"><Skeleton className="h-12 rounded-lg" /><Skeleton className="h-12 rounded-lg" /></div>
          : l.nothing ? <p className="text-sm text-muted-foreground">Nothing. No planned publishing, no restricted documents only they manage, and no document names them.</p>
          : <LeavesList project={p.project} leaves={l} movable={false} former={former} />}
      </div>
    </SectionCard>
  )
}

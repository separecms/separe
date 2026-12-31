// TES-1012: one MCP server (settings/api/mcp-servers/<id>), or a new one (/new: an example or empty, then ?preset=).
//   - A new server is one page: what it is for, the content (ServerContent), what it can do (ServerWork) and who may connect.
//   - An existing one has tabs with addresses of their own: Connect (what people come back for; everything there acts at
//     once), Content, Abilities and About. One form holds the last three: a tab never loses the edits of another, the save
//     bar is on every tab while something is not saved, and a tab with something to fix says so.
//   - The definition on the screen is sent to the server's preview while it changes: that counts the documents and is the
//     check (its refusals show at their field, as the problems of a saved server do).
//   - A save sends only what changed, with the revision the edits started from. Somebody else's save in between is said, and
//     the person chooses: load theirs, or save their own fields over it.
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import { Globe, Headset, Languages, MoreHorizontal, PenLine, Power, SearchX, Trash2, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useSearchParams } from '@/lib/search-params'
import { useAuth } from '@/lib/auth'
import { useProject } from '@/lib/project'
import { useDebounced } from '@/lib/hooks'
import { scrollToFrame } from '@/lib/hash-target'
import { ApiError } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'
import { typeLabel } from '@/lib/schema'
import { beyondWords, draftOf, draftProblems, inputOf, mcpServerKeys, mcpServersApi, plainProblem, presetDraft, presetsFor, refusalOf, stopWords, type McpServer, type PresetId, type ServerDefinition, type ServerDraft, type ServersView } from '@/lib/mcp-servers'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { SectionCard } from '@/components/app/common'
import { BackLink, DetailHeader, DetailMissing, DetailSkeleton } from '@/components/app/detail-page'
import { Notice } from '@/components/app/Notice'
import { PageTabs } from '@/components/app/PageTabs'
import { SaveBar } from '@/components/app/SaveBar'
import { confirmDialog } from '@/components/app/confirm'
import { ServerContent } from './ServerContent'
import { ServerWork } from './ServerWork'
import { ServerConnect } from './ServerConnect'
import { WhoConnects } from './WhoConnects'
import { Field, ServerState, useMcpServers, useServerActions, useStoreServer, type SectionProps } from './shared'

export function McpServerPage({ id }: { id: string }) {
  const p = useProject()
  const q = useMcpServers()
  const [params] = useSearchParams()
  const listTo = p.to('settings', 'api', 'mcp-servers')
  const back = <BackLink to={listTo} testId="mcp-server-back">MCP servers</BackLink>
  const server = q.data?.servers.find((s) => s.id === id)
  if (!q.data && !q.error) return <DetailSkeleton back={back} label="Loading the MCP server" testId="mcp-server" cards={3} />
  if (!q.data || (id !== 'new' && !server)) {
    return (
      <DetailMissing back={back} testId="mcp-server" missing={!!q.data} icon={SearchX} title="MCP server not found" heading="MCP server" backTo={listTo} backLabel="Back to MCP servers" error={q.error} onRetry={() => q.refetch()}>
        Somebody deleted it, or the address is not right.
      </DetailMissing>
    )
  }
  if (server) return <Editor server={server} view={q.data} back={back} />
  const preset = params.get('preset')
  return preset ? <Editor key={preset} server={null} preset={PRESET_ICON[preset as PresetId] ? preset as PresetId : null} view={q.data} back={<BackLink to={`${listTo}/new`} testId="mcp-server-back">Examples</BackLink>} /> : <Examples back={back} />
}

// ---------------------------------------------------------------- a new server: what to start from
const PRESET_ICON: Record<PresetId, LucideIcon> = { website: Globe, support: Headset, writer: PenLine, translator: Languages }
const usePresetProject = () => { const p = useProject(); return { schema: p.schema, dataset: p.ds, locales: p.locales, defaultLocale: p.defaultLocale, canReadType: p.canReadType, canWriteType: p.canWriteType, permalinks: Object.keys(p.project.settings.i18n?.permalinks ?? {}) } }

function Examples({ back }: { back: ReactNode }) {
  const presets = presetsFor(usePresetProject())
  const card = 'flex min-w-0 items-start gap-3 rounded-xl border bg-card p-4 text-left'
  const body = (Icon: LucideIcon, title: string, text: string, off?: string) => <><Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /><span className="min-w-0 space-y-0.5"><span className="block text-sm font-medium">{title}</span><span className="block text-sm text-muted-foreground">{text}</span>{off && <span className="block text-xs text-muted-foreground">{off}</span>}</span></>
  const live = `${card} transition-colors outline-none hover:border-foreground/25 hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/50`
  return (
    <div className="space-y-6" data-testid="mcp-server-examples">
      <DetailHeader back={back} title="New MCP server" subtitle="What is it for? An example only fills in the form. You can change everything before you create the server." />
      <ul className="grid gap-3 sm:grid-cols-2">
        {presets.map((x) => (
          <li key={x.id} className="grid">
            {x.off ? <div className={`${card} opacity-60`} data-testid={`mcp-preset-${x.id}`} aria-disabled>{body(PRESET_ICON[x.id], x.title, x.text, x.off)}</div>
              : <Link to={`?preset=${x.id}`} className={live} data-testid={`mcp-preset-${x.id}`}>{body(PRESET_ICON[x.id], x.title, x.text)}</Link>}
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">None of these? <Link to="?preset=empty" className="text-foreground underline underline-offset-4" data-testid="mcp-preset-empty">Start with an empty form</Link>.</p>
    </div>
  )
}

// ---------------------------------------------------------------- the form
type Tab = 'connect' | 'content' | 'abilities' | 'about'
const TABS: { id: Tab; label: string }[] = [{ id: 'connect', label: 'Connect' }, { id: 'content', label: 'Content' }, { id: 'abilities', label: 'Abilities' }, { id: 'about', label: 'About' }]
/** The tab a field is on. */
const tabOf = (field: string): Tab => (['title', 'description', 'instructions'].includes(field) ? 'about' : /^types|^(privateFields|media|dataset|perspective)$/.test(field) ? 'content' : field === 'people' ? 'connect' : 'abilities')
/** Errors that wait until the field was left or a save was tried: a fresh form, or a condition just ticked, is not wrong yet. */
const waits = (field: string) => field === 'title' || field === 'types' || field.endsWith('.filter') || field === 'locales' || field === 'people'

function Editor({ server, preset = null, view, back }: { server: McpServer | null; preset?: PresetId | null; view: ServersView; back: ReactNode }) {
  const p = useProject(), { me } = useAuth()
  const api = mcpServersApi(p.papi), store = useStoreServer(), { toggle, remove } = useServerActions()
  const navigate = useNavigate()
  const groups = view.toolGroups, limits = view.limits
  const start = usePresetProject()
  const uid = useId()
  const disabled = !!p.project.archivedAt || p.suspended
  const wanted = useParams().view
  const tab = TABS.find((t) => t.id === wanted)?.id ?? 'connect'
  const address = (id: string, t: Tab = 'connect') => p.to('settings', 'api', 'mcp-servers', id, t === 'connect' ? undefined : t)

  /** The server the edits started from: a refetch or somebody else's save does not change it while there are edits. */
  const [base, setBase] = useState(server)
  const [fresh] = useState(() => presetDraft(preset, start))
  const first = base ? draftOf(base, groups) : fresh
  const [d, setD] = useState(first)
  const [round, setRound] = useState(0) // the condition editors start again from the draft
  const [unfinished, setUnfinished] = useState<ReadonlySet<string>>(new Set())
  const [tried, setTried] = useState(false)
  const [left, setLeft] = useState<Record<string, boolean>>({})
  const [refused, setRefused] = useState<{ definition: string; error: unknown } | null>(null)
  const set = (patch: Partial<ServerDraft>) => setD((x) => ({ ...x, ...patch }))
  const reset = (to: ServerDraft) => { setD(to); setUnfinished(new Set()); setRound((n) => n + 1); setTried(false); setRefused(null) }

  // Who may connect is saved on the Connect tab at once, so the form of an existing server leaves it alone.
  const inputs = (x: ServerDraft) => { const all = inputOf(x, groups); const { people: _own, ...rest } = all.definition; return base ? { ...all, definition: rest as Partial<ServerDefinition> } : { ...all, definition: all.definition as Partial<ServerDefinition> } }
  const input = useMemo(() => inputs(d), [d, groups, !!base]) // eslint-disable-line react-hooks/exhaustive-deps
  const was = useMemo(() => inputs(first), [base, fresh, groups]) // eslint-disable-line react-hooks/exhaustive-deps
  const changed = (['title', 'description', 'instructions', 'definition'] as const).filter((k) => JSON.stringify(input[k]) !== JSON.stringify(was[k]))
  const dirty = changed.length > 0 || unfinished.size > 0
  const behind = !!server && !!base && server.revision !== base.revision
  useEffect(() => { if (server && behind && !dirty) { setBase(server); reset(draftOf(server, groups)) } }, [server, behind, dirty]) // eslint-disable-line react-hooks/exhaustive-deps
  useUnsavedChangesGuard(dirty && !disabled, undefined, { under: server ? address(server.id) : undefined })
  /** A change that was saved at once (the switch, who may connect): the edits go on from it, unless somebody else saved too. */
  const absorb = (s: McpServer) => { store(s.id, s); setBase((b) => (b && s.revision === b.revision + 1 ? s : b)) }

  // ---- what is wrong: the form's own checks, then what the server says about the definition on the screen
  const { people: noPeople, ...rest } = draftProblems(d, p.schema, unfinished, limits, p.locales.map((l) => l.id))
  const local: Record<string, string> = !server && noPeople ? { ...rest, people: noPeople } : rest
  const definition = JSON.stringify(input.definition)
  const asked = useDebounced(definition, 400)
  const checkable = !Object.keys(local).some((k) => k !== 'title')
  const others = server && server.state !== 'stopped' && server.owner?.id !== me?.user.id ? server.id : undefined
  const preview = useQuery({ queryKey: mcpServerKeys.preview(p.pid, `${others ?? ''}${asked}`), queryFn: () => api.preview(JSON.parse(asked), others).then((r) => ({ ...r, asked: JSON.parse(asked) as ServerDefinition })), enabled: checkable && asked === definition, placeholderData: keepPreviousData, retry: false, staleTime: 15_000 })
  const refusal = refusalOf(checkable && preview.isError ? preview.error : refused?.definition === definition ? refused.error : null)
  const beyond = refusal && !refusal.field && preview.error instanceof ApiError && preview.error.status === 403 ? preview.error : null
  const saved = !dirty && server ? server.problems : []
  const err = (field: string): string | undefined => {
    if (local[field] && (tried || left[field] || !waits(field))) return local[field]
    if (refusal?.field === field) return refusal.message
    const old = saved.find((x) => x.field === field)
    return old && plainProblem(old)
  }
  const wrong = [...new Set([...Object.keys(local), ...(refusal?.field ? [refusal.field] : []), ...saved.map((x) => x.field)])].filter((f) => err(f))
  const id = (field: string) => `${uid}-${field}`
  // A press on a tab reports it twice (the press, then the focus): one step in the history is enough.
  const openTab = (t: Tab) => { if (server && !window.location.pathname.endsWith(address(server.id, t))) navigate(address(server.id, t)) }
  // To a field: its tab first, then the focus once the tab shows.
  const [aim, setAim] = useState<string | null>(null)
  const goTo = (field: string) => { if (server && tabOf(field) !== tab) navigate(address(server.id, tabOf(field))); setAim(field) }
  useEffect(() => {
    if (!aim || (server && tabOf(aim) !== tab)) return
    const el = document.getElementById(id(aim)) ?? document.getElementById(id(aim.split('.').slice(0, 2).join('.')))
    if (el) { scrollToFrame(el.parentElement ?? el); el.focus({ preventScroll: true }) }
    setAim(null)
  }, [aim, tab]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- save
  const [conflict, setConflict] = useState(false)
  const save = useMutation({
    mutationFn: (revision?: number) => (base ? api.update(base.id, { ...Object.fromEntries(changed.map((k) => [k, input[k]])), revision: revision ?? base.revision }) : api.create(inputOf(d, groups))),
    onSuccess: (s) => {
      store(s.id, s); setConflict(false)
      // Connect is the first tab: the address and the tokens come next.
      if (!base) { toast.success(`${s.title} created`); navigate(address(s.id), { replace: true }); return }
      setBase(s); reset(draftOf(s, groups)); toast.success(`${s.title} saved`)
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'mcp_server_changed') { setConflict(true); return }
      const r = refusalOf(e)
      if (r) setRefused({ definition, error: e })
      if (r?.field) goTo(r.field); else toastError(e)
    },
  })
  const submit = () => {
    setTried(true)
    const bad = Object.keys(local)[0] ?? refusal?.field
    if (bad) { goTo(bad); return }
    save.mutate(undefined)
  }
  const list = useMcpServers()
  const theirs = async () => (await list.refetch()).data?.servers.find((x) => x.id === base?.id)
  const loadTheirs = async () => { const s = await theirs(); setConflict(false); if (s) { setBase(s); reset(draftOf(s, groups)) } }
  const saveOver = async () => { const s = await theirs(); if (s) save.mutate(s.revision) }

  const flip = () => { if (server) toggle.mutate(server, { onSuccess: absorb }) }
  const takeOver = async () => {
    if (!server || !(await confirmDialog({ title: `Take over “${server.title}”?`, confirmLabel: 'Take over', confirmTestId: 'mcp-server-take-over-confirm',
      description: 'You become its owner, also of the tokens of people who left. The server then gives at most what you may see and change yourself, for as long as you have access. Its address, tokens and connections stay the same.' }))) return
    try { const s = await api.update(server.id, { takeOver: true }); absorb(s); toast.success(`You own ${s.title} now`) } catch (e) { toastError(e) }
  }

  const section: SectionProps = { d, set, view, err, id, disabled }
  const stopped = server?.state === 'stopped'
  const show = (t: Tab) => !server || tab === t
  return (
    <div className="space-y-6 pb-4" data-testid="mcp-server" data-state="ready">
      <div className="space-y-3">
        <DetailHeader back={back} title={server?.title ?? 'New MCP server'} badges={stopped && <ServerState state="stopped" />}
          subtitle={server ? <>{server.owner ? `Owned by ${server.owner.name}. ` : ''}It never gives more than its owner may see and change.</> : 'You become its owner. It never gives more than you may see and change yourself.'}
          actions={server && <>
            {!stopped && <label className="flex cursor-pointer items-center gap-2 text-sm font-medium"><Switch checked={server.enabled} disabled={disabled || toggle.isPending} onCheckedChange={flip} data-testid="mcp-server-switch" aria-label={`${server.title} is on`} />{server.enabled ? 'On' : 'Off'}</label>}
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button size="icon-sm" variant="outline" aria-label="More actions" data-testid="mcp-server-more"><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {stopped && <DropdownMenuItem onSelect={flip}><Power />Turn off</DropdownMenuItem>}
                <DropdownMenuItem variant="destructive" data-testid="mcp-server-delete" onSelect={() => void remove(server).then((ok) => { if (ok) navigate(p.to('settings', 'api', 'mcp-servers'), { replace: true }) })}><Trash2 />Delete server…</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>} />
        {server && <PageTabs label={`${server.title} pages`} testIdPrefix="mcp-server-tab-" value={tab} onChange={openTab}
          tabs={TABS.map((t) => { const n = wrong.filter((f) => tabOf(f) === t.id).length; return { ...t, alert: n ? (n === 1 ? '1 field needs a fix' : `${n} fields need a fix`) : undefined } })} />}
      </div>

      {stopped && (
        <Notice title="The server is stopped: it answers nobody" data-testid="mcp-server-stopped" actions={<Button size="sm" variant="outline" onClick={() => void takeOver()} disabled={disabled} data-testid="mcp-server-take-over">Take over</Button>}>
          {stopWords(server)} Take it over and it works again with its address and tokens.
        </Notice>
      )}
      {saved.length > 0 && <Notice title="Something in this server no longer fits the project" data-testid="mcp-server-problems" actions={tabOf(saved[0].field) !== tab && <Button size="sm" variant="outline" onClick={() => goTo(saved[0].field)}>Show it</Button>}>The project changed after this server was saved. {tabOf(saved[0].field) === tab ? 'What to fix is marked below.' : `What to fix is marked under ${TABS.find((t) => t.id === tabOf(saved[0].field))!.label}.`}</Notice>}
      {(conflict || (behind && dirty)) && (
        <Notice title="Somebody else changed this server while you were editing" data-testid="mcp-server-conflict"
          actions={<><Button size="sm" variant="outline" onClick={() => void loadTheirs()} data-testid="mcp-server-load-theirs">Load their version</Button><Button size="sm" variant="outline" onClick={() => void saveOver()} disabled={save.isPending || Object.keys(local).length > 0} data-testid="mcp-server-save-over">Save mine over it</Button></>}>
          Your changes are not saved yet. Loading their version drops them. Saving yours replaces only the parts you changed.
        </Notice>
      )}
      {beyond && (!server || tab !== 'connect') && <Notice title={beyond.code === 'mcp_server_beyond_access' ? 'This gives more than you have yourself' : undefined} data-testid="mcp-server-refused">{beyond.code === 'mcp_server_beyond_access' ? beyondWords(beyond, (t) => typeLabel(p.schema, t)) : `${beyond.message}.`} {server ? 'You can still change its name and texts, and turn it off. A project admin can change the rest.' : 'Leave that out, or ask a project admin to set the server up.'}</Notice>}

      {server && tab === 'connect' && <ServerConnect server={server} view={view} disabled={disabled} onSaved={absorb} />}
      {/* The tabs of the form stay mounted: what is half typed in one is there when you come back. */}
      <form hidden={!!server && tab === 'connect'} className="min-w-0 space-y-6" noValidate aria-label={server?.title ?? 'New MCP server'} onSubmit={(e) => { e.preventDefault(); submit() }}>
        <div hidden={!show('about')}>
          <SectionCard title={server ? 'About' : 'What it is for'} description="The AI that connects reads all of this, so say it in plain sentences.">
            <div className="grid gap-5">
              <Field id={id('title')} label="Name" error={err('title')}>
                <Input id={id('title')} value={d.title} maxLength={limits.title} disabled={disabled} onChange={(e) => set({ title: e.target.value })} onBlur={() => setLeft((x) => ({ ...x, title: true }))} placeholder="Website assistant" aria-invalid={!!err('title') || undefined} data-testid="mcp-server-title" />
              </Field>
              <Field id={id('description')} label="Description" hint="What can be found here, and when to use it.">
                <Textarea id={id('description')} rows={2} className="min-h-0" value={d.description} maxLength={limits.description} disabled={disabled} onChange={(e) => set({ description: e.target.value })} placeholder="Answers questions about our products and opening hours" data-testid="mcp-server-description" />
              </Field>
              <Field id={id('instructions')} label="Instructions" hint={`How it should work: tone, what to look at first, what to avoid. ${d.instructions.length.toLocaleString()} of ${limits.instructions.toLocaleString()} characters.`}>
                <Textarea id={id('instructions')} rows={5} value={d.instructions} maxLength={limits.instructions} disabled={disabled} onChange={(e) => set({ instructions: e.target.value })} data-testid="mcp-server-instructions" />
              </Field>
            </div>
          </SectionCard>
        </div>
        <div hidden={!show('content')} className="space-y-6">
          <ServerContent {...section} key={round} preview={preview.data} counting={checkable && (preview.isFetching || asked !== definition)}
            failed={checkable && preview.error && !refusal?.field && !beyond ? { error: preview.error, retry: () => void preview.refetch() } : undefined}
            onUnfinished={(type, on) => setUnfinished((x) => { const n = new Set(x); if (on) n.add(type); else n.delete(type); return n })} />
        </div>
        <div hidden={!show('abilities')} className="space-y-6"><ServerWork {...section} /></div>
        {!server && <SectionCard title="People" description="They add the address to Claude, ChatGPT or another AI client and sign in. Nobody gets more than their role allows."><div id={id('people')} tabIndex={-1} className="outline-none"><WhoConnects value={d} onChange={({ people, persons }) => set({ people, persons })} error={err('people')} idPrefix="mcp-who" disabled={disabled} /></div></SectionCard>}
      </form>

      {(!server || dirty) && (
        <SaveBar dirty saving={save.isPending} onSave={submit} label={server ? 'Save' : 'Create server'} disabled={disabled} guard={false} testId="mcp-server-savebar" saveTestId="mcp-server-save"
          onReset={server ? () => reset(first) : undefined} status={wrong.length ? <span className="text-destructive">{wrong.length === 1 ? '1 field needs a fix.' : `${wrong.length} fields need a fix.`}</span> : server ? undefined : <span>Not created yet.</span>} />
      )}
    </div>
  )
}

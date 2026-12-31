// TES-1012: what an MCP server can do: read, write drafts or publish, what waits for a person, the tools it offers (by
// group, single ones under Advanced), the languages it writes, how often it may be asked and who connects with an account.
import { useProject } from '@/lib/project'
import { ALWAYS_TOOL, TOOL_GROUP_WORDS, toolGroupsOf, toolWords, type ServerAccess, type ServerApproval, type ServerDraft } from '@/lib/mcp-servers'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { RadioGroup } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Advanced } from '@/components/app/Advanced'
import { SectionCard } from '@/components/app/common'
import { MultiPicker } from '@/components/ai/instructions/parts'
import { OptionCard } from '@/components/access/TokenParts'
import { useProjectMembers } from '@/lib/queries'
import { Field, FieldNote, type SectionProps } from './shared'

const ACCESS: { value: ServerAccess; title: string; use: string }[] = [
  { value: 'read', title: 'Only read', use: 'It changes nothing.' },
  { value: 'draft', title: 'Write drafts', use: 'It writes and changes drafts. A person publishes them.' },
  { value: 'publish', title: 'Write and publish', use: 'What it publishes is live at once.' },
]

export function ServerWork({ d, set, view, err, id, disabled }: SectionProps) {
  const p = useProject()
  const writes = d.access !== 'read'
  const groups = toolGroupsOf(d, view.toolGroups)
  const switchTools = (tools: string[], on: boolean) => set({ without: on ? d.without.filter((t) => !tools.includes(t)) : [...new Set([...d.without, ...tools.filter((t) => t !== ALWAYS_TOOL)])] })
  const off = groups.flatMap((g) => g.tools).filter((t) => d.without.includes(t))
  const known = new Set(p.locales.map((l) => l.id))
  const languages = [...p.locales, ...(d.locales ?? []).filter((l) => !known.has(l)).map((l) => ({ id: l, title: `${l} (not in the project)` }))]
  const waits: { value: ServerApproval; label: string }[] = [
    { value: 'none', label: 'Nothing' }, ...(d.access === 'publish' ? [{ value: 'publish' as const, label: 'Publishing' }] : []), { value: 'writes', label: 'Every change' },
  ]
  const waiting = d.access === 'draft' && d.approval === 'publish' ? 'none' : d.approval
  return (
    <SectionCard title="What it can do" data-testid="mcp-server-work">
      <div className="grid gap-6">
        <fieldset id={id('access')} tabIndex={-1} className="space-y-2 outline-none">
          <legend className="sr-only">Read or write</legend>
          <RadioGroup value={d.access} onValueChange={(v) => set({ access: v as ServerAccess })} disabled={disabled} className="gap-2 sm:grid-cols-3" aria-label="Read or write" data-testid="mcp-server-access">
            {ACCESS.map((a) => <OptionCard key={a.value} value={a.value} id={id(`access-${a.value}`)} title={a.title} use={a.use} />)}
          </RadioGroup>
          {err('access') && <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5"><FieldNote error={err('access')} />
            {!disabled && <Button type="button" size="xs" variant="outline" onClick={() => set({ types: Object.fromEntries(Object.entries(d.types).map(([n, t]) => [n, { ...t, write: true }])) })} data-testid="mcp-server-write-all">Let it change all of them</Button>}</div>}
        </fieldset>

        {writes && (
          <div className="grid gap-5 sm:grid-cols-2">
            <Field id={id('approval')} label="What waits for a person" hint={waiting === 'none' ? 'It works on its own.' : 'Somebody approves it in All tasks before it happens.'}>
              <Select value={waiting} onValueChange={(v) => set({ approval: v as ServerApproval })} disabled={disabled}>
                <SelectTrigger id={id('approval')} className="w-full" data-testid="mcp-server-approval"><SelectValue /></SelectTrigger>
                <SelectContent>{waits.map((w) => <SelectItem key={w.value} value={w.value}>{w.label}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            {(languages.length > 1 || d.locales) && (
              <fieldset className="grid content-start gap-2" disabled={disabled}>
                <legend className="mb-2 text-sm leading-none font-medium">Languages it writes</legend>
                <label className="flex items-center gap-2 text-sm"><Checkbox id={id('locales')} checked={d.locales === null} onCheckedChange={(v) => set({ locales: v === true ? null : [] })} data-testid="mcp-server-every-language" />Every language</label>
                {d.locales && (
                  <div className="grid grid-cols-2 gap-2 rounded-lg border p-3" role="group" aria-label="Languages" data-testid="mcp-server-languages">
                    {languages.map((l) => (
                      <label key={l.id} className="flex min-w-0 items-center gap-2 text-sm"><Checkbox checked={d.locales!.includes(l.id)} data-locale={l.id} onCheckedChange={(v) => set({ locales: v === true ? [...d.locales!, l.id] : d.locales!.filter((x) => x !== l.id) })} /><span className="truncate">{l.title || l.id}</span></label>
                    ))}
                  </div>
                )}
                <FieldNote error={err('locales')} />
              </fieldset>
            )}
          </div>
        )}

        <fieldset id={id('tools')} tabIndex={-1} className="space-y-2 outline-none" disabled={disabled}>
          <legend className="mb-2 text-sm font-medium">Tools</legend>
          <ul className="divide-y rounded-lg border" data-testid="mcp-server-tools">
            {groups.map((g) => {
              const can = g.tools.filter((t) => t !== ALWAYS_TOOL), on = can.filter((t) => !d.without.includes(t)).length
              return (
                <li key={g.id}>
                  <label className="flex cursor-pointer items-start gap-2.5 px-3 py-2.5 hover:bg-accent/40">
                    <Checkbox className="mt-0.5" checked={on > 0} onCheckedChange={(v) => switchTools(can, v === true)} data-group={g.id} />
                    <span className="min-w-0 flex-1"><span className="block text-sm">{g.title}</span><span className="block text-xs text-muted-foreground">{TOOL_GROUP_WORDS[g.id]}</span></span>
                    {on > 0 && on < can.length && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{on} of {can.length}</span>}
                  </label>
                </li>
              )
            })}
          </ul>
          <FieldNote error={err('tools')} />
          <Advanced hint={off.length ? `${off.length} single ${off.length === 1 ? 'tool' : 'tools'} off` : 'Switch single tools off'} testId="mcp-server-advanced">
            <div className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
              {groups.flatMap((g) => g.tools).map((t) => (
                <label key={t} className="flex min-w-0 items-start gap-2 text-sm">
                  <Checkbox className="mt-0.5" checked={t === ALWAYS_TOOL || !d.without.includes(t)} disabled={t === ALWAYS_TOOL} onCheckedChange={(v) => switchTools([t], v === true)} data-tool={t} />
                  <span className="min-w-0"><span className="block">{toolWords(t)}{t === ALWAYS_TOOL && <span className="text-muted-foreground"> (always)</span>}</span><code className="block truncate font-mono text-xs text-muted-foreground">{t}</code></span>
                </label>
              ))}
            </div>
          </Advanced>
        </fieldset>

        <Field id={id('perMinute')} label="Requests per minute" error={err('perMinute')} hint={`For each token and each person, from ${view.limits.perMinute.min} to ${view.limits.perMinute.max}. A chat asks a few times for one answer.`}>
          <Input id={id('perMinute')} inputMode="numeric" className="w-32 tabular-nums" value={d.perMinute} disabled={disabled} onChange={(e) => set({ perMinute: e.target.value })} aria-invalid={!!err('perMinute') || undefined} data-testid="mcp-server-per-minute" />
        </Field>

        <WhoConnects d={d} set={set} err={err} id={id} disabled={disabled} />
      </div>
    </SectionCard>
  )
}

const PEOPLE: { value: ServerDraft['people']; title: string; use: string }[] = [
  { value: 'members', title: 'Everybody in the project', use: 'Whoever may read this project.' },
  { value: 'some', title: 'Only these people', use: 'You choose them.' },
  { value: 'none', title: 'Nobody', use: 'Only tokens open the server.' },
]

function WhoConnects({ d, set, err, id, disabled }: Pick<SectionProps, 'd' | 'set' | 'err' | 'id' | 'disabled'>) {
  const p = useProject()
  const members = useProjectMembers(p.pid, d.people === 'some')
  const options = (members.data ?? []).map((m) => ({ value: m.id, label: m.name || m.email || m.id }))
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-medium">Who may connect with their own account</legend>
      <p className="text-xs text-muted-foreground">They add the address to Claude, ChatGPT or another AI client and sign in. Nobody gets more than their role allows.</p>
      <RadioGroup value={d.people} onValueChange={(v) => set({ people: v as ServerDraft['people'] })} disabled={disabled} className="gap-2 sm:grid-cols-3" aria-label="Who may connect with their own account" data-testid="mcp-server-people">
        {PEOPLE.map((x) => <OptionCard key={x.value} value={x.value} id={id(`people-${x.value}`)} title={x.title} use={x.use} />)}
      </RadioGroup>
      {d.people === 'some' && <MultiPicker id={id('people')} label="People who may connect" values={d.persons} options={options} onChange={(persons) => set({ persons })} placeholder={members.isPending ? 'Loading people…' : 'Add a person'} disabled={disabled} />}
      <FieldNote error={err('people')} />
    </fieldset>
  )
}

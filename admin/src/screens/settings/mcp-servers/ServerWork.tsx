// TES-1012: what an MCP server can do: read, write drafts or publish, what waits for a person and the languages it writes;
// then the tools it offers (by group, single ones under Advanced) and how often it may be asked.
import { useProject } from '@/lib/project'
import { ALWAYS_TOOL, TOOL_GROUP_WORDS, toolGroupsOf, toolWords, type ServerAccess, type ServerApproval } from '@/lib/mcp-servers'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { RadioGroup } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Advanced } from '@/components/app/Advanced'
import { SectionCard } from '@/components/app/common'
import { OptionCard } from '@/components/access/TokenParts'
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
    <>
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
                <Field id={id('locales')} label="Languages it writes" error={err('locales')} hint={d.locales ? 'It reads the others and leaves them as they are.' : undefined}>
                  <Select value={d.locales ? 'some' : 'all'} onValueChange={(v) => set({ locales: v === 'all' ? null : [] })} disabled={disabled}>
                    <SelectTrigger id={id('locales')} className="w-full" data-testid="mcp-server-languages"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="all">Every language</SelectItem><SelectItem value="some">Only these languages</SelectItem></SelectContent>
                  </Select>
                  {d.locales && (
                    <div className="mt-1 grid grid-cols-2 gap-2" role="group" aria-label="Languages">
                      {languages.map((l) => (
                        <label key={l.id} className="flex min-w-0 items-center gap-2 text-sm"><Checkbox checked={d.locales!.includes(l.id)} disabled={disabled} data-locale={l.id} onCheckedChange={(v) => set({ locales: v === true ? [...d.locales!, l.id] : d.locales!.filter((x) => x !== l.id) })} /><span className="truncate">{l.title || l.id}</span></label>
                      ))}
                    </div>
                  )}
                </Field>
              )}
            </div>
          )}
        </div>
      </SectionCard>

      <SectionCard title="Tools" description="How it works with the content. All of them are on unless you switch one off." data-testid="mcp-server-tool-card">
        <div className="grid gap-6">
          <fieldset id={id('tools')} tabIndex={-1} className="space-y-3 outline-none" disabled={disabled}>
            <legend className="sr-only">Tools</legend>
            <ul className="divide-y rounded-lg border" data-testid="mcp-server-tools">
              {groups.map((g) => {
                const can = g.tools.filter((t) => t !== ALWAYS_TOOL), on = can.filter((t) => !d.without.includes(t)).length
                return (
                  <li key={g.id}>
                    <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2.5 hover:bg-accent/40">
                      <Checkbox checked={on > 0} disabled={disabled} onCheckedChange={(v) => switchTools(can, v === true)} data-group={g.id} />
                      <span className="w-32 shrink-0 text-sm font-medium">{g.title}</span><span className="min-w-0 flex-1 text-sm text-muted-foreground">{TOOL_GROUP_WORDS[g.id]}</span>
                      {on > 0 && on < can.length && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{on} of {can.length}</span>}
                    </label>
                  </li>
                )
              })}
            </ul>
            <FieldNote error={err('tools')} />
            <Advanced hint={off.length ? `${off.length} single ${off.length === 1 ? 'tool' : 'tools'} off` : 'Switch single tools off'} testId="mcp-server-advanced">
              <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
                {groups.flatMap((g) => g.tools).map((t) => (
                  <label key={t} className="flex min-w-0 items-start gap-2 text-sm">
                    <Checkbox className="mt-0.5" checked={t === ALWAYS_TOOL || !d.without.includes(t)} disabled={disabled || t === ALWAYS_TOOL} onCheckedChange={(v) => switchTools([t], v === true)} data-tool={t} />
                    <span className="min-w-0"><span className="block">{toolWords(t)}{t === ALWAYS_TOOL && <span className="text-muted-foreground"> (always)</span>}</span><code className="block truncate font-mono text-xs text-muted-foreground">{t}</code></span>
                  </label>
                ))}
              </div>
            </Advanced>
          </fieldset>

          <Field id={id('perMinute')} label="Requests per minute" error={err('perMinute')} hint={`For each token and each person, from ${view.limits.perMinute.min} to ${view.limits.perMinute.max}. A chat asks a few times for one answer.`}>
            <Input id={id('perMinute')} inputMode="numeric" className="w-32 tabular-nums" value={d.perMinute} disabled={disabled} onChange={(e) => set({ perMinute: e.target.value })} aria-invalid={!!err('perMinute') || undefined} data-testid="mcp-server-per-minute" />
          </Field>
        </div>
      </SectionCard>
    </>
  )
}

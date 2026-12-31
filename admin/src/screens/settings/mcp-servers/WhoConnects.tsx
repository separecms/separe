// TES-1012: who may connect to an MCP server with their own account. On a new server a part of the form; on the Connect tab
// of an existing one it is saved at once, like everything else there.
import { useProject } from '@/lib/project'
import { useProjectMembers } from '@/lib/queries'
import type { ServerDraft } from '@/lib/mcp-servers'
import { RadioGroup } from '@/components/ui/radio-group'
import { MultiPicker } from '@/components/ai/instructions/parts'
import { OptionCard } from '@/components/access/TokenParts'
import { FieldNote } from './shared'

export type Who = Pick<ServerDraft, 'people' | 'persons'>
const PEOPLE: { value: Who['people']; title: string; use: string }[] = [
  { value: 'members', title: 'Everybody in the project', use: 'Whoever may read this project.' },
  { value: 'some', title: 'Only these people', use: 'You choose them.' },
  { value: 'none', title: 'Nobody', use: 'Only tokens open the server.' },
]

export function WhoConnects({ value, onChange, error, hint, idPrefix, disabled }: { value: Who; onChange: (v: Who) => void; error?: string; hint?: string; idPrefix: string; disabled: boolean }) {
  const p = useProject()
  const members = useProjectMembers(p.pid, value.people === 'some')
  const options = (members.data ?? []).map((m) => ({ value: m.id, label: m.name || m.email || m.id }))
  return (
    <fieldset className="space-y-3">
      <legend className="mb-2 text-sm font-medium">Who may connect with their own account</legend>
      <RadioGroup value={value.people} onValueChange={(v) => onChange({ ...value, people: v as Who['people'] })} disabled={disabled} className="gap-2 sm:grid-cols-3" aria-label="Who may connect with their own account" data-testid="mcp-server-people">
        {PEOPLE.map((x) => <OptionCard key={x.value} value={x.value} id={`${idPrefix}-${x.value}`} title={x.title} use={x.use} />)}
      </RadioGroup>
      {value.people === 'some' && <MultiPicker id={`${idPrefix}-people`} label="People who may connect" values={value.persons} options={options} onChange={(persons) => onChange({ people: 'some', persons })} placeholder={members.isPending ? 'Loading people…' : 'Add a person'} disabled={disabled} />}
      <FieldNote error={error} hint={hint} />
    </fieldset>
  )
}

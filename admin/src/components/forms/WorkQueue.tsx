// TES-486: Submissions as a work queue: who works on a submission (assignee), when to look at it again (follow-up date)
// and internal notes. The server keeps them in `_submission` like the status (PATCH …/submissions, …/notes).
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { YouMarker } from '@/components/app/UserAvatar'
import { useState } from 'react'
import { CalendarClock, Check, ChevronsUpDown, Loader2, StickyNote, Trash2, UserRound, Workflow, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import type { SubmissionNote } from '@/lib/forms'
import { fullDate, shortDate } from '@/lib/time'
import { cn } from '@/lib/utils'
import { Avatar } from '@/fields/UserInput'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { useProjectMembers } from '@/lib/queries'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ErrorState } from '@/components/app/StateScreen' // TES-808

/** A member's display name; "You" for the person signed in. */
export function useMemberName() {
  const p = useProject()
  const { me } = useAuth()
  const members = useProjectMembers(p.pid)
  const byId = new Map((members.data ?? []).map((m) => [m.id, m]))
  return (id: string | null | undefined) => (!id ? '' : id === me?.user.id ? 'You' : byId.get(id)?.name || byId.get(id)?.email || (members.isLoading ? '…' : 'Former member'))
}

/** Today's date as YYYY-MM-DD in the browser's time zone. */
export const todayLocal = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10) }

/** "Assign to…": members, yourself first, and "Unassigned". `value` undefined = several items with different assignees. */
export function AssigneePicker({ value, onChange, disabled, compact, label = 'Assignee' }: { value: string | null | undefined; onChange: (id: string | null) => void; disabled?: boolean; compact?: boolean; label?: string }) {
  const p = useProject()
  const { me } = useAuth()
  const members = useProjectMembers(p.pid)
  const name = useMemberName()
  const [open, setOpen] = useState(false)
  const list = [...(members.data ?? [])].sort((a, b) => (a.id === me?.user.id ? -1 : b.id === me?.user.id ? 1 : (a.name || a.email).localeCompare(b.name || b.email)))
  const pick = (id: string | null) => { setOpen(false); if (id !== value) onChange(id) }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" role="combobox" aria-expanded={open} aria-label={`${label}: ${value ? name(value) : 'unassigned'}`} disabled={disabled}
          className={cn('justify-between gap-2 font-normal', compact ? 'h-7' : 'min-w-44')} data-testid="assignee-picker">
          <span className="flex min-w-0 items-center gap-1.5">
            {value ? <Avatar id={value} name={name(value)} className="size-5 text-[9px]" /> : <UserRound className="size-4 text-muted-foreground" />}
            <span className={cn('truncate', !value && 'text-muted-foreground')}>{value ? name(value) : compact ? 'Assign…' : 'Unassigned'}</span>
          </span>
          {!compact && <ChevronsUpDown className="opacity-50" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(18rem,calc(100vw-2rem))] p-0">
        <Command>
          <CommandInput placeholder="Find a person…" />
          <CommandList className="max-h-72">
            {members.isLoading ? <div className="flex items-center gap-2 p-3 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Loading people…</div>
              : members.error ? <ErrorState size="compact" framed={false} className="p-3" title="Could not load the project's members" error={members.error} onRetry={() => members.refetch()} />
              : <>
                <CommandEmpty>Nobody matches.</CommandEmpty>
                <CommandGroup>
                  {list.map((m) => (
                    <CommandItem key={m.id} value={`${m.name} ${m.email} ${m.id}`} onSelect={() => pick(m.id)} data-testid="assignee-option">
                      <Avatar id={m.id} name={m.name || m.email} className="size-5 text-[9px]" />
                      <span className="flex min-w-0 flex-1 items-center gap-1"><span className="truncate">{m.name || m.email}</span>{m.id === me?.user.id && <YouMarker />}</span>
                      <Check className={cn('size-4', value === m.id ? 'opacity-100' : 'opacity-0')} />
                    </CommandItem>
                  ))}
                </CommandGroup>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem value="unassigned nobody none" onSelect={() => pick(null)}><X className="text-muted-foreground" />Unassigned<Check className={cn('ml-auto size-4', value === null ? 'opacity-100' : 'opacity-0')} /></CommandItem>
                </CommandGroup>
              </>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/** The follow-up date: a date input with a clear button; overdue dates are marked. */
export function FollowUpInput({ value, onChange, disabled }: { value: string | null | undefined; onChange: (date: string | null) => void; disabled?: boolean }) {
  const due = !!value && value <= todayLocal()
  return (
    <div className="flex items-center gap-1">
      <DateTimeInput aria-label="Follow-up date" value={value ?? ''} disabled={disabled} onChange={(v) => onChange(v || null)}
        inputClassName={cn('h-8', due && 'border-amber-500/60 text-amber-700 dark:text-amber-400')} data-testid="follow-up-input" />
      {value && !disabled && <Button variant="ghost" size="icon-sm" aria-label="Remove the follow-up date" onClick={() => onChange(null)}><X /></Button>}
    </div>
  )
}

/** A small follow-up chip for list rows. */
export function FollowUpChip({ date }: { date: string }) {
  const today = todayLocal()
  const late = date < today
  const label = date === today ? 'Today' : shortDate(date)
  return (
    <span className={cn('inline-flex items-center gap-0.5 rounded border px-1 text-[10px] font-medium tabular-nums', late || date === today ? 'border-amber-500/50 text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}
      title={`Follow up ${late ? 'was due' : 'on'} ${fullDate(`${date}T12:00:00`)}`}>
      <CalendarClock className="size-3" />{label}
    </span>
  )
}

/** Internal notes: newest last; add one; delete your own (admins any). */
export function SubmissionNotes({ notes, canEdit, onAdd, onDelete }: { notes: SubmissionNote[]; canEdit: boolean; onAdd: (text: string) => Promise<void>; onDelete: (key: string) => Promise<void> }) {
  const p = useProject()
  const { me } = useAuth()
  const name = useMemberName()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const add = async () => {
    if (!text.trim()) return
    setBusy(true)
    try { await onAdd(text.trim()); setText('') } finally { setBusy(false) }
  }
  return (
    <section className="space-y-3" aria-labelledby="submission-notes">
      <h3 id="submission-notes" className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><StickyNote className="size-3.5" />Internal notes</h3>
      {notes.length === 0 && <p className="text-sm text-muted-foreground">No notes yet. Notes stay with your team: the person who sent the form never sees them.</p>}
      <ul className="space-y-2">
        {notes.map((n) => (
          <li key={n._key} className="group rounded-lg border bg-card p-3 text-sm" data-testid="submission-note">
            <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
              {n.automation
                // TES-742: a note an automation wrote names the automation (its run-as credential is nobody's name).
                ? <><span className="inline-flex size-5 items-center justify-center rounded-full bg-muted" aria-hidden><Workflow className="size-3" /></span>
                  <span className="font-medium text-foreground" data-testid="submission-note-automation">Automation “{n.automation.title}”</span></>
                : <><Avatar id={n.by} name={name(n.by) || n.by} className="size-5 text-[9px]" />
                  <span className="font-medium text-foreground">{name(n.by) || n.by}</span></>}
              <TimeAgo date={n.at} />
              {canEdit && (n.by === me?.user.id || p.can('admin')) && (
                <Button variant="ghost" size="icon-xs" className="ml-auto opacity-60 group-hover:opacity-100 focus-visible:opacity-100" aria-label="Delete note" onClick={() => onDelete(n._key)}><Trash2 /></Button>
              )}
            </div>
            <p className="whitespace-pre-wrap break-words">{n.text}</p>
          </li>
        ))}
      </ul>
      {canEdit && (
        <div className="space-y-2">
          <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a note for your team…" aria-label="New note" maxLength={4000} rows={2}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void add() } }} data-testid="submission-note-input" />
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">{text.length > 3500 ? `${4000 - text.length} characters left` : '⌘↵ to add'}</span>
            <Button size="sm" onClick={add} disabled={busy || !text.trim()} data-testid="submission-note-add">{busy && <Loader2 className="animate-spin" />}Add note</Button>
          </div>
        </div>
      )}
    </section>
  )
}

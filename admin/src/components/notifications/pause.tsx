// Pausing a part of the notifications module for a whole place (GET, PUT …/notification-pauses; src/notifications/pause.ts):
// the rules, the digests or the chat app, for a while or until someone resumes. The pause of a level above shows as a
// notice only that level lifts; one an upgrade left says why.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, Pause as PauseIcon, Play } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { fullDate } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { Notice } from '@/components/app/Notice'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

export type NotificationLevel = 'instance' | 'organization' | 'project'
export type NotificationPart = 'rules' | 'digests' | 'chat'
interface Pause { level: NotificationLevel; until: string | null; at: string; reason: 'upgrade' | null }
export interface PauseState { own: Pause | null; effective: Pause | null }

const PART: Record<NotificationPart, { name: string; are: string; them: string; paused: string; back: string }> = {
  rules: { name: 'Rules', are: 'are', them: 'them', paused: 'New activity and automations\' messages to channels are not sent, and messages that wait stay in the delivery log. A channel\'s test still works; digests have a pause of their own.', back: 'New activity is sent again.' },
  digests: { name: 'Digests', are: 'are', them: 'them', paused: 'Scheduled digests are skipped, and each person\'s next digest covers the time since their last one. Sending now is refused; a test to yourself still works.', back: 'Digests go out on their schedule again.' },
  chat: { name: 'The chat app', are: 'is', them: 'it', paused: 'It answers nobody and posts nothing. A connection\'s test still works.', back: 'The chat app answers again.' },
}
const LEVEL: Record<NotificationLevel, string> = { project: 'project', organization: 'organization', instance: 'server' }
const PAUSE_FOR = [{ label: 'Until I resume', hours: 0 }, { label: 'For a day', hours: 24 }, { label: 'For a week', hours: 7 * 24 }, { label: 'For 30 days', hours: 30 * 24 }]

export function usePause(base: string, part: NotificationPart) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const q = useQuery({ queryKey: ['notifications', base, 'pauses'], queryFn: () => api<{ canManage: boolean; parts: Record<NotificationPart, PauseState> }>(`${base}/notification-pauses`) })
  const set = async (paused: boolean, hours = 0) => {
    setBusy(true)
    try {
      await api(`${base}/notification-pauses`, { method: 'PUT', body: { part, paused, ...(hours ? { until: new Date(Date.now() + hours * 3600e3).toISOString() } : {}) } })
      toast.success(`${PART[part].name} ${paused ? 'paused' : 'resumed'}`, { description: paused ? undefined : PART[part].back })
      await Promise.all([qc.invalidateQueries({ queryKey: ['notifications', base] }), qc.invalidateQueries({ queryKey: ['digests', base] })])
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return { part, state: q.data?.parts[part] ?? null, canManage: q.data?.canManage ?? false, busy, set }
}
export type PauseControl = ReturnType<typeof usePause>

/** Pause the part here, for a while or until someone resumes. */
export function PauseButton({ control: c }: { control: PauseControl }) {
  if (!c.canManage || !c.state || c.state.own) return null // paused here: the notice resumes
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="outline" disabled={c.busy} data-testid={`${c.part}-pause`}>{c.busy ? <Loader2 className="animate-spin" /> : <PauseIcon />}{c.part === 'chat' ? 'Pause' : 'Pause all'}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {PAUSE_FOR.map((p) => <DropdownMenuItem key={p.hours} onSelect={() => void c.set(true, p.hours)}>{p.label}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The pause in force: this level's own (Resume), or one of the organization or the server. */
export function PauseNotice({ control: c, level }: { control: PauseControl; level: NotificationLevel }) {
  const p = c.state?.effective
  if (!p) return null
  const { name, are, them, paused } = PART[c.part]
  const own = p.level === level
  return (
    <Notice icon={PauseIcon} data-testid={`${c.part}-paused`} title={`${name} ${are} paused${own ? '' : ` for the whole ${LEVEL[p.level]}`}${p.until ? ` until ${fullDate(p.until)}` : ''}`}
      actions={own && c.canManage && <Button size="sm" variant="outline" onClick={() => void c.set(false)} disabled={c.busy} data-testid={`${c.part}-resume`}>{c.busy ? <Loader2 className="animate-spin" /> : <Play />}Resume</Button>}>
      {p.reason === 'upgrade' && `${name} ${c.part === 'chat' ? 'was' : 'were'} off here before an upgrade joined rules, digests and the chat app into one module, so nothing was started. `}
      {paused}{!own && ` An ${p.level === 'instance' ? 'instance admin' : 'administrator of the organization'} resumes ${them}.`}
    </Notice>
  )
}

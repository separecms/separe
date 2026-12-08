// TES-493: "See as another user". SeeAsFrame wraps every screen: while the session sees Separe as someone, a distinct
// bar stays at the top (who, their role on this screen, the time left, the switch for changes, Exit) and the screens
// scroll below it. SeeAsHost is the start dialog (opened with openSeeAs from a user's page or a members list).
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Eye, Loader2, LogOut } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/lib/auth'
import { toastError } from '@/lib/toast'
import { onSeeAsEnded } from '@/lib/api'
import { exitSeeAs, leaveSeeAs, openSeeAs, seeAsDialog, seeAsRoleLabel, setSeeAsChanges, startSeeAs, SEE_AS_MINUTES, type SeeAsState, type SeeAsTarget } from '@/lib/seeAs'
import { confirmDialog } from './confirm'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

const nameOf = (p: { name?: string | null; email: string }) => p.name || p.email

/** Every screen goes through here (App.tsx). Outside the mode it adds nothing but the start dialog. */
export function SeeAsFrame({ children }: { children: ReactNode }) {
  const { me } = useAuth()
  const state = me?.seeAs
  // The server ended the mode (time limit, or the admin lost the right): say so and load the admin's own Studio.
  const active = !!state
  useEffect(() => {
    if (!active) return
    let done = false
    return onSeeAsEnded((e) => {
      if (done) return
      done = true
      toast.info(e.message)
      setTimeout(leaveSeeAs, 1200)
    })
  }, [active])
  if (!state) return <>{children}<SeeAsHost /></>
  return (
    <div className="flex h-[100svh] flex-col" data-testid="see-as-frame">
      <SeeAsBar state={state} />
      {/* The screens scroll here, not in the window, so their sticky headers stay below the bar. */}
      <div className="relative min-h-0 flex-1 overflow-auto" data-see-as-scroll>{children}</div>
    </div>
  )
}

function useSecondsLeft(expiresAt: string, skewMs: number) {
  const left = () => Math.max(0, Math.round((Date.parse(expiresAt) - (Date.now() + skewMs)) / 1000))
  const [s, setS] = useState(left)
  useEffect(() => { setS(left()); const t = setInterval(() => setS(left()), 1000); return () => clearInterval(t) }, [expiresAt, skewMs])
  return s
}
const timeLeft = (s: number) => (s >= 90 ? `${Math.round(s / 60)} min left` : `${s} s left`)

function SeeAsBar({ state }: { state: SeeAsState }) {
  const { me } = useAuth()
  const qc = useQueryClient()
  const loc = useLocation()
  const ref = useRef<HTMLDivElement>(null)
  const [readOnly, setReadOnly] = useState(state.readOnly)
  const [busy, setBusy] = useState<'exit' | 'changes' | null>(null)
  // The server's clock decides; `secondsLeft` was true when /v1/auth/me answered.
  const [skew] = useState(() => Date.parse(state.expiresAt) - state.secondsLeft * 1000 - Date.now())
  const seconds = useSecondsLeft(state.expiresAt, skew)
  useEffect(() => setReadOnly(state.readOnly), [state.readOnly])

  // The screens' full-height layouts make room for the bar (index.css reads --see-as-h under html[data-see-as]).
  useLayoutEffect(() => {
    const root = document.documentElement
    const el = ref.current
    if (!el) return
    const apply = () => root.style.setProperty('--see-as-h', `${el.offsetHeight}px`)
    root.setAttribute('data-see-as', readOnly ? 'read-only' : 'changes')
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    return () => { ro.disconnect(); root.removeAttribute('data-see-as'); root.style.removeProperty('--see-as-h') }
  }, [readOnly])

  // The time limit: the server refuses the next request anyway; leave before that looks like an error.
  const left = useRef(false)
  useEffect(() => {
    if (seconds > 0 || left.current) return
    left.current = true
    toast.info('The time limit of "See as" is over. You are yourself again.')
    setTimeout(leaveSeeAs, 1200)
  }, [seconds])

  const exit = async () => { setBusy('exit'); await exitSeeAs() }
  const changes = async (allow: boolean) => {
    if (allow && !(await confirmDialog({
      title: `Allow changes as ${nameOf(state.user)}?`,
      description: <>What you save, publish or delete from now on is done as {nameOf(state.user)}, with their permissions. The activity log records each change as “{nameOf(state.admin)} as {nameOf(state.user)}”, and that you turned this on. Their password, two-factor, sessions and tokens stay out of reach.</>,
      confirmLabel: 'Allow changes',
    }))) return
    setBusy('changes')
    try {
      const s = await setSeeAsChanges(allow)
      setReadOnly(s.readOnly)
      await qc.invalidateQueries({ queryKey: ['me'] })
      toast.success(allow ? `Changes are allowed as ${nameOf(state.user)}` : 'Read-only again')
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }

  const role = me ? seeAsRoleLabel(me, loc.pathname) : null
  const where = state.scope === 'project' ? state.project?.name : state.scope === 'organization' ? state.organization?.name : null
  return (
    <div ref={ref} role="region" aria-label="See as another user" data-testid="see-as-bar" data-read-only={readOnly}
      className={cn('z-[60] flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-sm sm:px-4',
        readOnly ? 'border-amber-500/60 bg-amber-300 text-amber-950' : 'border-orange-700 bg-orange-600 text-white')}>
      <div className="flex min-w-0 flex-1 basis-full items-center gap-2 sm:basis-0">
        <Eye className="size-4 shrink-0" aria-hidden />
        <p className="min-w-0 truncate" data-testid="see-as-who" title={`${nameOf(state.user)} (${state.user.email})${where ? `, inside ${where} only` : ''}`}>
          <span className="max-sm:hidden">You are seeing Separe as </span><span className="sm:hidden">Seeing as </span>
          <strong className="font-semibold">{nameOf(state.user)}</strong>
          {role && <><span aria-hidden> · </span><span data-testid="see-as-role">{role}</span></>}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2 max-sm:w-full max-sm:justify-between sm:gap-3">
        <span className="tabular-nums text-xs opacity-80" data-testid="see-as-left" aria-live="off">{timeLeft(seconds)}</span>
        <div className="flex items-center gap-1.5 max-sm:ml-auto">
          <Switch id="see-as-changes" size="sm" checked={!readOnly} disabled={busy !== null} onCheckedChange={(v) => void changes(v)} data-testid="see-as-changes"
            className="data-[state=checked]:bg-white/90 data-[state=unchecked]:bg-amber-950/30 [&_[data-slot=switch-thumb]]:data-[state=checked]:bg-orange-600" />
          <Label htmlFor="see-as-changes" className="cursor-pointer text-xs font-medium whitespace-nowrap">{readOnly ? 'Read-only' : 'Changes allowed'}</Label>
        </div>
        <Button size="sm" variant="outline" onClick={() => void exit()} disabled={busy === 'exit'} data-testid="see-as-exit"
          className="h-7 border-current/40 bg-transparent px-2.5 text-current hover:bg-black/10 hover:text-current">
          {busy === 'exit' ? <Loader2 className="animate-spin" /> : <LogOut />}Exit
        </Button>
      </div>
    </div>
  )
}

/** The start dialog: who, what it means, the time limit, and whether changes are allowed from the start. */
export function SeeAsHost() {
  const target = seeAsDialog.use()
  const [minutes, setMinutes] = useState('30')
  const [allow, setAllow] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (target) { setMinutes('30'); setAllow(false); setBusy(false) } }, [target])
  const close = () => { if (!busy) seeAsDialog.set(null) }
  const start = async () => {
    if (!target) return
    setBusy(true)
    try { await startSeeAs(target, { minutes: Number(minutes), allowChanges: allow }) } catch (e) { toastError(e); setBusy(false) }
  }
  const who = target ? nameOf(target.user) : ''
  return (
    <Dialog open={!!target} onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent className="sm:max-w-md" data-testid="see-as-dialog">
        <DialogHeader>
          <DialogTitle>See Separe as {who}</DialogTitle>
          <DialogDescription>
            The whole Studio shows what {who}{target?.role ? ` (${target.role})` : ''} sees, with their permissions. A bar at the top says so on every screen, with Exit.
            You never get their password, two-factor, sessions or tokens, and the activity log records that you did this.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void start() }}>
          <div className="space-y-1.5">
            <Label htmlFor="see-as-minutes">Time limit</Label>
            <Select value={minutes} onValueChange={setMinutes}>
              <SelectTrigger id="see-as-minutes" className="w-full" data-testid="see-as-minutes"><SelectValue /></SelectTrigger>
              <SelectContent>{SEE_AS_MINUTES.map((m) => <SelectItem key={m} value={String(m)}>{m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="flex items-start gap-3 rounded-lg border p-3">
            <Switch id="see-as-allow" checked={allow} onCheckedChange={setAllow} className="mt-0.5" data-testid="see-as-allow" />
            <div className="space-y-0.5">
              <Label htmlFor="see-as-allow" className="cursor-pointer">Allow changes as this user</Label>
              <p className="text-xs text-muted-foreground">Off: you only look, every save is refused. On: what you save is done as {who} and recorded as you acting as them. You can switch it in the bar later.</p>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={busy}>Cancel</Button>
            <Button disabled={busy} data-testid="see-as-start">{busy ? <Loader2 className="animate-spin" /> : <Eye />}See as {who}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** "See as this user" in a row's actions menu. */
export function SeeAsMenuItem({ target }: { target: SeeAsTarget }) {
  return <DropdownMenuItem onSelect={() => openSeeAs(target)} data-testid="see-as-item"><Eye />See as this user</DropdownMenuItem>
}

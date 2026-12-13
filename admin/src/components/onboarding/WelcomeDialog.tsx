// TES-778: the welcome dialog, two short steps. 1: what this person does here, by role (lib/welcome.ts welcomeRole:
// editor, developer or admin, from the project permissions) with two or three first actions. 2: "Connect your agent",
// optional for everyone: pick a client, copy its snippet (ConnectAgentClients, the same pieces as ConnectAgentDialog),
// and see it connect live: the step polls the person's credentials (GET /v1/auth/agent-access) and shows "Connected"
// when the first call arrives. Finishing runs the tour; Skip (or Esc) closes it, and Help opens it again.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, ArrowRight, Bot, CircleCheck, FileStack, Hand, Layers, ListChecks, Loader2, Settings, SquareTerminal, Users, BookOpen, Image, KeyRound, type LucideIcon } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ConnectAgentClients, ConnectAgentDialog } from '@/components/agent/ConnectAgentDialog'
import { accessKeys, agentAccessApi } from '@/lib/agent'
import { WELCOME_COPY, agentConnectedSince, welcomeActions, welcomeLead, welcomeRole, type WelcomeRole } from '@/lib/welcome'
import { useWelcomeUpdate, welcomeStore } from '@/lib/welcome-state'
import { roleTitle } from '@/components/identity/roles'

const ACTION_ICON: Record<string, LucideIcon> = { content: FileStack, media: Image, help: BookOpen, schema: Layers, query: SquareTerminal, api: KeyRound, members: Users, dashboard: ListChecks, settings: Settings }
const ROLE_LABEL: Record<WelcomeRole, string> = { editor: 'Editor', developer: 'Developer', admin: 'Admin' }

export default function WelcomeDialog({ mode }: { mode: 'auto' | 'replay' }) {
  const p = useProject()
  const { me } = useAuth()
  const role = welcomeRole({ admin: p.perms.has('admin'), can: p.can })
  const copy = WELCOME_COPY[role]
  const [step, setStep] = useState<0 | 1>(0)
  const [agentSince, setAgentSince] = useState(0)
  const save = useWelcomeUpdate()
  const first = me?.user.name?.trim().split(/\s+/)[0]

  const access = useQuery({ queryKey: [...accessKeys.all, 'welcome'], queryFn: agentAccessApi.get, enabled: step === 1, refetchInterval: step === 1 ? 3000 : false, refetchIntervalInBackground: false })
  const connected = step === 1 && agentConnectedSince(access.data, agentSince)

  const close = () => welcomeStore.set({ dialog: null, tour: false })
  const skip = () => {
    save.mutate({ welcome: 'skipped' })
    close()
    if (mode === 'auto') toast('The welcome and the tour are in Help', { description: 'Open Help › Welcome and tour any time.' })
  }
  const finish = (agent: 'connected' | 'skipped' | undefined) => {
    save.mutate({ welcome: 'done', ...(agent ? { agent } : {}) })
    welcomeStore.set({ dialog: null, tour: true })
  }
  /** A first action leaves the welcome for its screen; the tour waits in Help. */
  const leave = () => { save.mutate({ welcome: 'done' }); close() }
  const toAgent = () => { setAgentSince(Date.now()); setStep(1) }
  // A new step: the focus goes to its main button (the one it was on is gone).
  useEffect(() => { document.querySelector<HTMLElement>('[data-testid="welcome-dialog"] [data-welcome-primary]')?.focus() }, [step])

  return (
    <Dialog open onOpenChange={(o) => { if (!o) skip() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl [&>*]:min-w-0" data-testid="welcome-dialog" data-welcome-role={role} data-step={step === 0 ? 'welcome' : 'agent'}
        onOpenAutoFocus={(e) => { e.preventDefault(); (document.querySelector<HTMLElement>('[data-welcome-primary]'))?.focus() }}
        // The tour takes the focus when it starts; otherwise the page does (the dialog has no trigger to return to).
        onCloseAutoFocus={(e) => { e.preventDefault(); if (!welcomeStore.get().tour) document.getElementById('main')?.focus({ preventScroll: true }) }}>
        <p className="text-xs text-muted-foreground" data-testid="welcome-progress">Step {step + 1} of 2</p>
        {step === 0 ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-xl"><Hand className="size-5 text-brand" aria-hidden />{first ? `Welcome, ${first}` : 'Welcome'}</DialogTitle>
              <DialogDescription className="text-sm">
                <span className="text-foreground">{p.project.name}</span>
                <Badge variant="secondary" className="ml-2 align-middle font-normal" data-testid="welcome-role">{p.customRole?.name ?? (p.role ? roleTitle(p.role) : ROLE_LABEL[role])}</Badge>
              </DialogDescription>
            </DialogHeader>
            <p className="text-sm" data-testid="welcome-lead">{welcomeLead(role, p.can)}</p>
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">Start here</p>
              <ul className="divide-y rounded-lg border" data-testid="welcome-actions">
                {welcomeActions(role, p.can).map((a) => {
                  const Icon = ACTION_ICON[a.id] ?? ArrowRight
                  return (
                    <li key={a.id}>
                      <Link to={p.to(...a.path)} onClick={leave} data-action={a.id}
                        className="flex items-center gap-3 px-3 py-2.5 text-sm outline-none first:rounded-t-lg last:rounded-b-lg hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50">
                        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 flex-1"><span className="block font-medium">{a.label}</span><span className="block text-xs text-muted-foreground">{a.description}</span></span>
                        <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </div>
            <DialogFooter className="gap-2 sm:justify-between">
              <Button variant="ghost" onClick={skip} data-testid="welcome-skip">Skip</Button>
              <Button onClick={toAgent} data-welcome-primary="" data-testid="welcome-next">Next<ArrowRight /></Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-xl"><Bot className="size-5 text-brand" aria-hidden />Connect your agent<Badge variant="outline" className="font-normal">Optional</Badge></DialogTitle>
              <DialogDescription className="text-sm" data-testid="welcome-agent-copy">{copy.agent}</DialogDescription>
            </DialogHeader>
            <ConnectAgentClients projectId={p.pid} />
            <AgentStatus connected={connected} />
            <p className="text-xs text-muted-foreground">
              Later: Account › Connections, or <ConnectAgentDialog><button type="button" className="rounded underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">every way to connect</button></ConnectAgentDialog>.
            </p>
            <DialogFooter className="gap-2 sm:justify-between">
              <Button variant="ghost" onClick={() => finish('skipped')} data-testid="welcome-agent-skip">Skip this step</Button>
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                <Button variant="outline" onClick={() => setStep(0)}><ArrowLeft />Back</Button>
                <Button onClick={() => finish(connected ? 'connected' : undefined)} data-welcome-primary="" data-testid="welcome-finish">Next: the tour<ArrowRight /></Button>
              </div>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Live: waiting for the agent's first call, then "Connected". Announced to screen readers when it changes. */
function AgentStatus({ connected }: { connected: boolean }) {
  return (
    <div role="status" aria-live="polite" data-testid="welcome-agent-status" data-state={connected ? 'connected' : 'waiting'}
      className={connected ? 'flex items-center gap-2.5 rounded-lg border border-emerald-600/30 bg-emerald-600/10 px-3 py-2.5 text-sm' : 'flex items-center gap-2.5 rounded-lg border bg-muted/30 px-3 py-2.5 text-sm text-muted-foreground'}>
      {connected
        ? <><CircleCheck className="size-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden /><span><span className="font-medium text-foreground">Connected.</span> Your agent made its first call. Ask it to list this project's document types.</span></>
        : <><Loader2 className="size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden /><span>Waiting for your agent's first call. Run the setup above; this updates on its own.</span></>}
    </div>
  )
}

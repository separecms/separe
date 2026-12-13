// TES-778: the welcome dialog: what this person does here, by role (lib/welcome.ts welcomeRole: editor, developer or
// admin, from the project permissions) with two or three first actions.
// TES-825: one step. Developers and admins also get "Connect your agent" (ConnectAgentDialog by client); the tour no
// longer follows the welcome: Help › Welcome and tour starts it, and the dashboard's checklist carries the setup.
// Get started (or a first action) marks the welcome done; Esc or the close button skips it; Help opens it again.
import { Link } from 'react-router'
import { toast } from 'sonner'
import { ArrowRight, Bot, FileStack, Hand, Layers, ListChecks, Settings, SquareTerminal, Users, BookOpen, Image, KeyRound, type LucideIcon } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ConnectAgentDialog } from '@/components/agent/ConnectAgentDialog'
import { WELCOME_COPY, welcomeActions, welcomeRole, type WelcomeRole } from '@/lib/welcome'
import { useWelcomeUpdate, welcomeStore } from '@/lib/welcome-state'
import { roleTitle } from '@/components/identity/roles'

const ACTION_ICON: Record<string, LucideIcon> = { content: FileStack, media: Image, help: BookOpen, schema: Layers, query: SquareTerminal, api: KeyRound, members: Users, dashboard: ListChecks, settings: Settings }
const ROLE_LABEL: Record<WelcomeRole, string> = { editor: 'Editor', developer: 'Developer', admin: 'Admin' }

export default function WelcomeDialog({ mode }: { mode: 'auto' | 'replay' }) {
  const p = useProject()
  const { me } = useAuth()
  const role = welcomeRole({ admin: p.perms.has('admin'), can: p.can })
  const copy = WELCOME_COPY[role]
  const save = useWelcomeUpdate()
  const first = me?.user.name?.trim().split(/\s+/)[0]

  const close = () => welcomeStore.set({ dialog: null, tour: false })
  const skip = () => {
    save.mutate({ welcome: 'skipped' })
    close()
    if (mode === 'auto') toast('The welcome and the tour are in Help', { description: 'Open Help › Welcome and tour any time.' })
  }
  /** Get started, or a first action that leaves the welcome for its screen. */
  const done = () => { save.mutate({ welcome: 'done' }); close() }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) skip() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl [&>*]:min-w-0" data-testid="welcome-dialog" data-welcome-role={role}
        onOpenAutoFocus={(e) => { e.preventDefault(); (document.querySelector<HTMLElement>('[data-welcome-primary]'))?.focus() }}
        // The dialog has no trigger to return the focus to: the page takes it.
        onCloseAutoFocus={(e) => { e.preventDefault(); document.getElementById('main')?.focus({ preventScroll: true }) }}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl"><Hand className="size-5 text-brand" aria-hidden />{first ? `Welcome, ${first}` : 'Welcome'}</DialogTitle>
          <DialogDescription className="text-sm">
            <span className="text-foreground">{p.project.name}</span>
            <Badge variant="secondary" className="ml-2 align-middle font-normal" data-testid="welcome-role">{p.customRole?.name ?? (p.role ? roleTitle(p.role) : ROLE_LABEL[role])}</Badge>
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm" data-testid="welcome-lead">{copy.lead}</p>
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">Start here</p>
          <ul className="divide-y rounded-lg border" data-testid="welcome-actions">
            {welcomeActions(role, p.can).map((a) => {
              const Icon = ACTION_ICON[a.id] ?? ArrowRight
              return (
                <li key={a.id}>
                  <Link to={p.to(...a.path)} onClick={done} data-action={a.id}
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
        <p className="text-xs text-muted-foreground">A one-minute tour of what is where is in Help › Welcome and tour.</p>
        <DialogFooter className="gap-2">
          {role !== 'editor' && <ConnectAgentDialog byClient><Button variant="outline" data-testid="welcome-agent"><Bot />Connect your agent</Button></ConnectAgentDialog>}
          <Button onClick={done} data-welcome-primary="" data-testid="welcome-done">Get started<ArrowRight /></Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

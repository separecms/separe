// A new project is a name (and, under Advanced, the name of its first dataset). NewProjectForm creates it
// (POST /v1/projects) and hands back its id; the project starts empty and its dashboard guides the rest (content
// model, forms, website, team, agent). AgentCreateCard explains the other way in: an instance admin's personal agent token lets an
// agent call create_project over MCP and model the content from the website's code.
// Used by /new (screens/setup/NewProject.tsx) and the first-run wizard (screens/setup/SetupWizard.tsx).
// Guide: docs/guides/projects.md#new-projects.
import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Bot, ChevronRight, Loader2, Sparkles } from 'lucide-react'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CopyButton } from '@/components/app/common'
import { ConnectAgentSteps, NEW_PERSONAL_AGENT_TOKEN } from '@/components/agent/ConnectAgentDialog' // TES-446; TES-517 (B13): the shared steps
import { FormError, StepFooter, useBusy } from './parts'
import { QuotaAlert } from '@/components/organizations/QuotaAlert'
import { quotaMessage } from '@/lib/organizations'

const DATASET_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/

export interface CreatedProject { id: string; name: string }

export function NewProjectForm({ name, onNameChange, onCreated, leading, organizationId, orgField }: {
  name: string
  onNameChange: (name: string) => void
  onCreated: (project: CreatedProject) => void
  /** Left of the button: Cancel, or "Skip" in the first-run wizard. */
  leading?: ReactNode
  /** 0.18: the organization the project goes to (sent as organizationId); omitted on servers without organizations. */
  organizationId?: string
  /** 0.18: the organization picker, above the name, when the person may create in several organizations. */
  orgField?: ReactNode
}) {
  const { refresh } = useAuth()
  const qc = useQueryClient()
  const { busy, error, run } = useBusy()
  const hint = useId()
  const datasetHint = useId()
  const [dataset, setDataset] = useState('production')
  const datasetOk = DATASET_NAME.test(dataset.trim())
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !datasetOk) return
    run(async () => {
      const ds = dataset.trim()
      const r = await api<{ project: CreatedProject }>('/v1/projects', { body: { name: name.trim(), ...(ds !== 'production' ? { dataset: ds } : {}), ...(organizationId ? { organizationId } : {}) } })
      await refresh()
      qc.invalidateQueries({ queryKey: ['projects'] })
      onCreated(r.project)
    })
  }
  return (
    <form className="space-y-5" onSubmit={submit} aria-busy={busy || undefined}>
      {orgField}
      <div className="space-y-2">
        <Label htmlFor="project-name">Project name</Label>
        <Input id="project-name" value={name} onChange={(e) => onNameChange(e.target.value)} required maxLength={120} autoFocus autoComplete="off" placeholder="Acme website" aria-describedby={hint} />
        <p id={hint} className="text-xs text-muted-foreground">One website's content, media, forms and settings. You can rename it later.</p>
      </div>
      <Collapsible>
        <CollapsibleTrigger className="group flex items-center gap-1 rounded-md text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
          <ChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" aria-hidden />Advanced
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-2 pt-3">
          <Label htmlFor="project-dataset">First dataset</Label>
          <Input id="project-dataset" value={dataset} onChange={(e) => setDataset(e.target.value)} maxLength={64} autoComplete="off" spellCheck={false} className="font-mono sm:w-64" aria-describedby={datasetHint} aria-invalid={!datasetOk || undefined} />
          <p id={datasetHint} className={datasetOk ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'}>
            {datasetOk ? 'Public, and the default for the website and the Studio. Add more datasets later in Settings.' : 'Lowercase letters, digits, "-" and "_", starting with a letter or digit.'}
          </p>
        </CollapsibleContent>
      </Collapsible>
      <p className="text-sm text-muted-foreground">The project starts empty. Its dashboard then walks you through the rest: the content model (by hand or with an agent), forms, connecting the website and inviting your team.</p>
      {quotaMessage(error) ? <QuotaAlert error={error} /> : <FormError error={error} />}
      <StepFooter leading={leading}>
        <Button disabled={busy || !name.trim() || !datasetOk} className="sm:min-w-40" data-testid="create-project">{busy ? <Loader2 className="animate-spin" /> : <Sparkles />}Create project</Button>
      </StepFooter>
    </form>
  )
}

/** The copyable prompt for an agent that creates and models the project. */
export function agentPrompt(name: string) {
  const n = name.trim()
  return `Create a Separe project${n ? ` called "${n}"` : ''} for the website in this repository. Read the website's code, model the content types it needs with the schema tools, ` +
    'and add its forms with the fields the website\'s forms have. Tell me what you plan to create before you create anything.'
}

/** "Let an agent create it": TES-446: the account connection (OAuth, no secret), and a prompt to paste. */
export function AgentCreateCard({ name }: { name: string }) {
  return (
    <Card aria-labelledby="agent-create-title" data-testid="agent-create" className="gap-4">
      <CardHeader>
        <CardTitle id="agent-create-title" className="flex items-center gap-2 text-base"><Bot className="size-4 text-muted-foreground" aria-hidden />Let an agent create it</CardTitle>
        <CardDescription>
          Connect your coding agent with your account. As an organization administrator or developer, it can create the project with <code className="font-mono text-xs">create_project</code>,
          read your website's code and model the content types and forms it needs.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="space-y-5">
          <Step n={1} title="Connect your coding agent">
            <ConnectAgentSteps className="mt-1" />
            <p className="mt-1.5 text-xs">On the consent screen tick <span className="font-mono">admin</span> so it can create projects.</p>
            <p className="mt-1.5 text-xs">A client without OAuth? <Link to={`${NEW_PERSONAL_AGENT_TOKEN}&role=same`} className="underline underline-offset-2">Create agent token</Link> (Account › Connections) and send it as a Bearer header.</p>
          </Step>
          <Step n={2} title="Ask it">
            {/* Prose, so it wraps between words (a CodeBlock breaks anywhere). */}
            <div className="relative mt-1 rounded-lg border bg-muted/40">
              <p className="p-3 pr-12 text-sm leading-relaxed text-foreground" data-testid="agent-prompt">{agentPrompt(name)}</p>
              <CopyButton text={agentPrompt(name)} size="icon-sm" variant="ghost" className="absolute top-1.5 right-1.5" label="Copy the prompt" />
            </div>
          </Step>
        </ol>
      </CardContent>
    </Card>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full border bg-muted/50 text-xs font-medium tabular-nums" aria-hidden>{n}</span>
      <div className="min-w-0 flex-1 text-sm text-muted-foreground">
        <p className="font-medium text-foreground">{title}</p>
        {children}
      </div>
    </li>
  )
}

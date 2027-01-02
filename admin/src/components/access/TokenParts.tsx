// The parts the token screens of every level share: Settings › API › Tokens and Connections (project), Organization › API,
// Server admin › Security › API and Account › Connections. A level keeps its own model (roles, kinds, scopes, reach) and API;
// how a token is shown, created, edited, limited and revoked is here.
import { useState, type FormEvent, type ReactNode } from 'react'
import { useQueryClient, type QueryKey } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroupItem } from '@/components/ui/radio-group'
import { Switch } from '@/components/ui/switch'
import { SecretField } from '@/components/app/common'
import { ConnectAgentClients } from '@/components/agent/ConnectAgentDialog'
import type { DerivedTokens, McpTarget } from '@/lib/agent'
import { confirmDialog } from '@/components/app/confirm'
import { useStepUpRetry } from '@/components/identity/StepUp'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'

/** The token's name over its prefix ("sk_live_ab…"); `children` add lines below (origin, description). */
export function TokenName({ label, prefix, className, children }: { label: string; prefix: string; className?: string; children?: ReactNode }) {
  return <><div className={className ?? 'font-medium'}>{label}</div><div className="font-mono text-xs text-muted-foreground">{prefix}…</div>{children}</>
}

/** One option of a RadioGroup in a token dialog: a card with a title and what it is for. */
export function OptionCard({ value, id, title, use }: { value: string; id: string; title: ReactNode; use: ReactNode }) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-muted/40">
      <RadioGroupItem value={value} id={id} className="mt-0.5" />
      <span className="space-y-0.5"><span className="block text-sm font-medium">{title}</span><span className="block text-sm text-muted-foreground">{use}</span></span>
    </label>
  )
}

const projectTokens = (n: number) => `${n} project token${n === 1 ? '' : 's'}`
/** TES-976: the project tokens the revoked token created. They keep working unless the checkbox says otherwise. */
function DerivedTokensChoice({ found, onChange }: { found: DerivedTokens; onChange: (also: boolean) => void }) {
  const list = found.derivedTokens, n = list.length, others = found.otherDerivedTokens
  const automations = list.flatMap((t) => t.automations)
  return (
    <div className="space-y-3 text-left" data-testid="derived-tokens">
      {n > 0 && <>
        <p>It created {projectTokens(n)} that {n === 1 ? 'keeps' : 'keep'} working:</p>
        <ul className="max-h-40 space-y-1 overflow-y-auto" aria-label="Project tokens it created" tabIndex={n > 4 ? 0 : undefined}>{list.map((t) => <li key={t.id}><span className="font-medium text-foreground">{t.label}</span> in {t.project.name}</li>)}</ul>
        <Label className="items-start text-foreground"><Checkbox className="mt-0.5" onCheckedChange={(v) => onChange(v === true)} data-testid="derived-tokens-revoke" />
          <span className="space-y-0.5"><span className="block">Also revoke {n === 1 ? 'this project token' : `these ${projectTokens(n)}`}</span>
            {automations.length > 0 && <span className="block font-normal text-muted-foreground">{automations.length === 1 ? `The automation “${automations[0].title}” stops` : `${automations.length} automations stop`} until someone enables {automations.length === 1 ? 'it' : 'them'} again.</span>}</span></Label>
      </>}
      {others > 0 && <p>{n > 0 ? `${others} more ${others === 1 ? 'is' : 'are'}` : `It created ${projectTokens(others)}`} in projects you do not administer. An admin there can revoke {others === 1 ? 'it' : 'them'}.</p>}
    </div>
  )
}

/**
 * Revoke a token of any level, or disconnect an app: ask, revoke, say so and reload the lists (`keys`). `effect`: what
 * stops working. `words`: the question, the button and the message of a connection (a token has its own).
 * `derived`: a token that can have created project tokens (TES-976): the question names them and offers to revoke them too.
 */
export function useRevokeToken<T extends { label: string }>({ revoke, derived, effect, keys, words }: { revoke: (t: T, derived: boolean) => Promise<unknown>; derived?: (t: T) => Promise<DerivedTokens>; effect: string | ((t: T) => string); keys: QueryKey[]; words?: (t: T) => { title: string; confirmLabel: string; done: string } }) {
  const qc = useQueryClient()
  return async (t: T) => {
    let found: DerivedTokens | undefined
    try { found = await derived?.(t) } catch (e) { toastError(e); return }
    let also = false
    const text = typeof effect === 'function' ? effect(t) : effect
    const w = words?.(t) ?? { title: `Revoke “${t.label}”?`, confirmLabel: 'Revoke token', done: '' }
    const description = found && (found.derivedTokens.length || found.otherDerivedTokens) ? <div className="space-y-3"><p>{text}</p><DerivedTokensChoice found={found} onChange={(v) => { also = v }} /></div> : text
    if (!(await confirmDialog({ title: w.title, description, confirmLabel: w.confirmLabel, destructive: true }))) return
    try { await revoke(t, also); toast.success(w.done ? `${w.done}${also ? ', its project tokens revoked' : ''}` : also ? 'Tokens revoked' : 'Token revoked'); for (const queryKey of also ? [...keys, ['tokens']] : keys) qc.invalidateQueries({ queryKey }) } catch (e) { toastError(e) }
  }
}

/** Runs a change that may ask "Confirm it's you" (useStepUpRetry); undefined when the person cancels. */
export type StepUpRun = ReturnType<typeof useStepUpRetry>['run']

/**
 * The dialog that creates or edits a token: `children` are the level's own fields. `submit` returns the server's answer,
 * or nothing when the person cancelled the confirmation or a field needs work. Then the dialog shows `created` (the
 * secret), or closes. Mount it while it is open, so every opening starts fresh.
 */
export function TokenDialog<R>({ title, description, action = 'Create token', valid = true, submit, created, onClose, children, className = 'sm:max-w-2xl', stickyFooter, testId, actionTestId }: {
  title: ReactNode; description: ReactNode; action?: string; valid?: boolean; submit: (confirm: StepUpRun) => Promise<R | undefined>
  created?: (r: R) => ReactNode; onClose: () => void; children: ReactNode; className?: string; /** Long forms: the buttons stay in sight. */ stickyFooter?: boolean
  testId?: string; actionTestId?: string
}) {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<R | null>(null)
  const stepUp = useStepUpRetry() // TES-596: a credential that administers asks "Confirm it's you"
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!valid) return
    setBusy(true)
    try {
      const r = await submit(stepUp.run)
      if (r === undefined) return
      if (created) setResult(r); else onClose()
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <>
      <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
        <DialogContent className={cn('max-h-[90svh] overflow-y-auto [&>*]:min-w-0', result !== null && created ? 'sm:max-w-[40rem]' : className)}>
          {result !== null && created ? created(result) : (
            <form className="space-y-6" onSubmit={onSubmit} data-testid={testId}>
              <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
              {children}
              <DialogFooter className={stickyFooter ? 'sticky -bottom-6 -mx-6 -mb-6 border-t bg-popover px-6 py-4' : undefined}>
                <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                <Button disabled={busy || !valid} data-testid={actionTestId}>{busy && <Loader2 className="animate-spin" />}{action}</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      {stepUp.dialog}
    </>
  )
}

/** TES-532: the rate limit of a token (requests per minute, REST and MCP); `value` null is no limit. */
export function useRateLimit(initial: number | null) {
  const [limited, setLimited] = useState(initial != null)
  const [text, setText] = useState(String(initial ?? 120))
  const n = Number(text)
  const valid = !limited || (Number.isInteger(n) && n >= 1 && n <= 100000)
  return { limited, setLimited, text, setText, valid, value: limited && valid ? n : null }
}
export function RateLimitField({ state, id, hint, testId }: { state: ReturnType<typeof useRateLimit>; id: string; hint: string; testId?: string }) {
  return (
    <div className="space-y-3" data-testid={testId}>
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor={id} className="flex-col items-start gap-0.5"><span>Rate limit</span><span className="font-normal text-muted-foreground">{hint}</span></Label>
        <Switch id={id} checked={state.limited} onCheckedChange={state.setLimited} />
      </div>
      {state.limited && (
        <div className="flex flex-wrap items-center gap-2">
          <Input type="number" min={1} max={100000} value={state.text} onChange={(e) => state.setText(e.target.value)} className="w-32" aria-label="Requests per minute" aria-invalid={!state.valid} />
          <span className="text-sm text-muted-foreground">per minute</span>
          {!state.valid && <span className="w-full text-sm text-destructive">Enter a whole number from 1 to 100,000.</span>}
        </div>
      )}
    </div>
  )
}

/**
 * The dialog's second step, the same for every token: the secret, shown once, then how to connect an AI client with it
 * (`connect`: the MCP server it opens; without one nothing about MCP), what else the scope adds (`children`), Done.
 */
export function TokenCreatedView({ title = 'Token created', description, note = 'Keep it on your server, never in a web page.', secret, connect, onDone, children, testId, secretTestId, doneTestId }: {
  title?: string; description: ReactNode; /** Under the secret: where to keep it, what it is good for. */ note?: ReactNode; secret: string; connect?: McpTarget | null; onDone: () => void; children?: ReactNode
  testId?: string; secretTestId?: string; doneTestId?: string
}) {
  return (
    <div className="space-y-6" data-testid={testId}>
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
      <SecretField secret={secret} note={note} autoFocus testId={secretTestId} />
      {connect && <section className="space-y-3 border-t pt-5" aria-label="Connect a client"><h3 className="text-sm font-medium">Connect a client</h3><ConnectAgentClients server={connect} secret={secret} /></section>}
      {children}
      <DialogFooter><Button onClick={onDone} data-testid={doneTestId}>Done</Button></DialogFooter>
    </div>
  )
}

// The parts the token screens of every scope share: Settings › API › Tokens (project), Organization › Tokens &
// connections and Server admin › Security › Tokens. Each scope keeps its own model (roles, kinds, scopes, policies, expiry) and API;
// these are the token's name cell, the option cards of the create dialog and the "Token created" step.
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { DialogFooter, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { RadioGroupItem } from '@/components/ui/radio-group'
import { CodeBlock, SecretOnce } from '@/components/app/common'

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

/** The dialog's second step: the secret, shown once, the MCP command and what else the scope adds (`children`), Done. */
export function TokenCreatedView({ description, secret, mcp, onDone, children, testId, secretTestId, doneTestId }: {
  description: ReactNode; secret: string; mcp?: string | null; onDone: () => void; children?: ReactNode
  testId?: string; secretTestId?: string; doneTestId?: string
}) {
  return (
    <div className="space-y-6" data-testid={testId}>
      <DialogHeader><DialogTitle>Token created</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
      <SecretOnce />
      <CodeBlock label="Secret" code={secret} testId={secretTestId} />
      {mcp && <CodeBlock label="Claude Code (MCP)" lang="bash" code={mcp} />}
      {children}
      <DialogFooter><Button onClick={onDone} data-testid={doneTestId}>Done</Button></DialogFooter>
    </div>
  )
}

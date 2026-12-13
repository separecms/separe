// TES-823: the one Transport card of the three email screens (Server admin › Email, Organization settings › Email and a
// project's Settings › Email). Each screen passes what it knows: the transport in use and whether it delivers, where an
// inherited one is configured, the sender, its own rows, what is wrong, and the test buttons (TransportTest.tsx).
// The card says each fact once: the description says whose transport it is, the rows say what it is.
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { CircleX, Mail } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { SectionCard } from '@/components/app/layout'

export interface TransportRow { label: string; value: ReactNode; testId?: string; className?: string }

export interface TransportStatusCardProps {
  /** The card's anchor (`#email-transport`). */
  id?: string
  /** Whose transport it is, in one sentence. */
  description?: ReactNode
  /** The test id of the facts list (`instance-email-status`, `org-email-status`, `email-status`). */
  testId: string
  /** Extra attributes on the facts list (e.g. data-level). */
  dataAttrs?: Record<string, string>
  /** The transport in use, as its name or the inherited label. */
  inUse: ReactNode
  inUseTestId?: string
  delivers: boolean
  /** A small badge after Delivers, e.g. Saved or Default. */
  badge?: { label: string; testId?: string }
  /** Where an inherited transport is configured, for those who may change it. */
  configuredAt?: { to: string; label: string; testId?: string; level?: string } | null
  from: string
  fromNote?: ReactNode
  replyTo?: string | null
  /** The screen's own rows after the sender. */
  rows?: (TransportRow | false | null | undefined)[]
  /** What stops it from sending. */
  problem?: { title?: string; message: string; hint?: string | null; testId?: string } | null
  /** Below the problem: a short note (a hint for a failing transport). */
  footnote?: ReactNode
  /** The test buttons (TransportTest). */
  children?: ReactNode
}

export function TransportStatusCard(p: TransportStatusCardProps) {
  const rows = (p.rows ?? []).filter((r): r is TransportRow => !!r)
  return (
    <SectionCard id={p.id} title={<span className="flex items-center gap-2"><Mail className="size-4 text-muted-foreground" aria-hidden />Transport</span>} description={p.description}>
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]" data-testid={p.testId} {...p.dataAttrs}>
        <dt className="text-muted-foreground">In use</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 font-medium break-words" data-testid={p.inUseTestId}>{p.inUse}</span>
          {p.delivers ? <Badge variant="secondary">Delivers</Badge> : <Badge variant="outline">Does not deliver</Badge>}
          {p.badge && <Badge variant="outline" data-testid={p.badge.testId}>{p.badge.label}</Badge>}
        </dd>
        {p.configuredAt && (
          <><dt className="sr-only">Configured in</dt>
            <dd className="text-xs sm:col-start-2" data-testid={p.configuredAt.testId} data-level={p.configuredAt.level}>
              <Link to={p.configuredAt.to} className="underline underline-offset-4 hover:text-foreground">{p.configuredAt.label}</Link>
            </dd></>
        )}
        <dt className="text-muted-foreground">Sender</dt>
        <dd className="break-all">{p.from}{p.fromNote}</dd>
        {p.replyTo && <><dt className="text-muted-foreground">Reply-To</dt><dd className="break-all">{p.replyTo}</dd></>}
        {rows.map((r) => (
          <div key={r.label} className="contents">
            <dt className="text-muted-foreground">{r.label}</dt>
            <dd className={r.className ?? 'min-w-0 break-words'} data-testid={r.testId}>{r.value}</dd>
          </div>
        ))}
      </dl>
      {p.problem && (
        <Alert variant="destructive" className="mt-4" data-testid={p.problem.testId}>
          <CircleX /><AlertTitle>{p.problem.title ?? 'The saved transport cannot send'}</AlertTitle>
          <AlertDescription><p>{p.problem.message}</p>{p.problem.hint && <p className="text-muted-foreground">{p.problem.hint}</p>}</AlertDescription>
        </Alert>
      )}
      {p.footnote}
      {p.children}
    </SectionCard>
  )
}

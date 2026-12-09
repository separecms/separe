import { Badge } from '@/components/ui/badge'
import type { InvitationStatus } from '@/lib/identity'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'

const INVITE: Record<InvitationStatus, Tone> = { pending: 'info', accepted: 'ok', revoked: 'plain', expired: 'warn' }
export function InvitationStatusBadge({ status }: { status: InvitationStatus }) {
  return <ToneBadge tone={INVITE[status]} className="capitalize">{status}</ToneBadge>
}

/** Small "scope" chips for a role: datasets and types it is limited to. `null` is no limit (`empty`), `[]` is nothing (`none`). */
export function ScopeChips({ label, values, empty = 'All', none = 'None' }: { label: string; values: string[] | null; empty?: string; none?: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-xs text-muted-foreground" data-scope={label}>
      <span>{label}:</span>
      {values?.length ? values.map((v) => <Badge key={v} variant="secondary" className="h-5 px-1.5 font-mono text-[10px] font-normal">{v}</Badge>) : <span className="text-foreground">{values ? none : empty}</span>}
    </span>
  )
}

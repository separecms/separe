// WS-G (TES-208): who created a token (a person or an agent credential), for token lists.
import { Bot, User } from 'lucide-react'
import { originLabel } from '@/lib/agent'
import type { CredentialOrigin } from '@/lib/types'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

/** "Created by" line for token lists: a person, an agent credential, or unknown (tokens from before 0.6). */
export function OriginLine({ origin, className }: { origin?: CredentialOrigin | null; className?: string }) {
  if (origin === undefined) return null
  const agent = !!origin && origin.kind !== 'user'
  const Icon = agent ? Bot : User
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground', className)} title={origin ? `${origin.kind === 'user' ? 'Person' : origin.kind === 'personal' ? 'Personal agent token' : 'API token'} ${origin.id}` : 'Created before origins were recorded'}>
      <Icon className="size-3 shrink-0" aria-hidden /><span className="truncate">{origin ? `by ${originLabel(origin)}` : 'creator unknown'}</span>
      {agent && <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">agent</Badge>}
    </span>
  )
}

// The colours of a status: one tinted badge per tone, so every status map of the Studio says only which tone a state
// has (`{ label, tone }`, the tones in lib/tone.ts) and every screen draws the same green, amber, red, blue and violet.
import type { ComponentProps } from 'react'
import { Badge } from '@/components/ui/badge'
import { TONE_CLASS, type Tone } from '@/lib/tone'
import { cn } from '@/lib/utils'
export { TONE_CLASS, TONE_DOT, TONE_TEXT, type Tone } from '@/lib/tone'

/** An outline badge in the colours of `tone`; `data-tone` carries the tone for tests and styles. */
export function ToneBadge({ tone, className, ...props }: Omit<ComponentProps<typeof Badge>, 'variant'> & { tone: Tone }) {
  return <Badge variant="outline" data-tone={tone} className={cn(TONE_CLASS[tone], className)} {...props} />
}

/** A status in words and its tone; null for the normal state, which shows no chip. */
export type StatusInfo = { label: string; tone: Tone } | null

/**
 * TES-824: a status as a chip only when it is not the normal one: "Disabled", "Invited", "Revoked", never "Active".
 * `map` gives each status its words and tone (null for the normal one); an unknown status shows as it is.
 */
export function StatusChip({ status, map, className, ...props }: Omit<ComponentProps<typeof Badge>, 'variant' | 'children'> & { status: string; map: Record<string, StatusInfo> }) {
  const s = status in map ? map[status] : { label: status, tone: 'plain' as Tone }
  if (!s) return null
  return <ToneBadge tone={s.tone} data-status={status} className={className} {...props}>{s.label}</ToneBadge>
}

/** The states of an account (a project member, a server user): active is the normal one. */
export const ACCOUNT_STATUS: Record<string, StatusInfo> = { active: null, invited: { label: 'Invited', tone: 'info' }, disabled: { label: 'Disabled', tone: 'bad' } }

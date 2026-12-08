// The colours of a status: one tinted badge per tone, so every status map of the Studio says only which tone a state
// has (`{ label, tone }`, the tones in lib/tone.ts) and every screen draws the same green, amber, red, blue and violet.
import type { ComponentProps } from 'react'
import { Badge } from '@/components/ui/badge'
import { TONE_CLASS, type Tone } from '@/lib/tone'
import { cn } from '@/lib/utils'
export { TONE_CLASS, TONE_DOT, type Tone } from '@/lib/tone'

/** An outline badge in the colours of `tone`; `data-tone` carries the tone for tests and styles. */
export function ToneBadge({ tone, className, ...props }: Omit<ComponentProps<typeof Badge>, 'variant'> & { tone: Tone }) {
  return <Badge variant="outline" data-tone={tone} className={cn(TONE_CLASS[tone], className)} {...props} />
}

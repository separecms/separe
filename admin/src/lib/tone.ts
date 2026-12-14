// The tones of a status (lib/ maps say which tone a state has; components/app/ToneBadge.tsx draws them).

/**
 * ok: done, active, healthy · warn: needs a look, expired, over a limit · bad: failed, revoked, blocked ·
 * info: in progress, changed, pending · violet: waiting for someone, scheduled · brand: locked by Separe ·
 * muted: finished without a result (archived, cancelled, switched off) · plain: an outline with muted text (skipped,
 * unchanged) · none: an outline in the text colour.
 */
export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'violet' | 'brand' | 'muted' | 'plain' | 'none'

// Written out in full so Tailwind sees every class.
export const TONE_CLASS: Record<Tone, string> = {
  ok: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  warn: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  bad: 'border-destructive/30 bg-destructive/10 text-destructive',
  info: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-400',
  violet: 'border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300',
  brand: 'border-brand/30 bg-brand/10 text-brand',
  muted: 'border-border bg-muted text-muted-foreground',
  plain: 'text-muted-foreground',
  none: '',
}
/** The text colour of a tone (an icon or a word in a tone, without the badge's border and fill). */
export const TONE_TEXT: Record<Tone, string> = {
  ok: 'text-emerald-700 dark:text-emerald-400', warn: 'text-amber-700 dark:text-amber-400', bad: 'text-destructive', info: 'text-sky-700 dark:text-sky-400',
  violet: 'text-violet-700 dark:text-violet-300', brand: 'text-brand', muted: 'text-muted-foreground', plain: 'text-muted-foreground', none: '',
}
/** The status dot of a tone (lists that show a dot instead of a badge). */
export const TONE_DOT: Record<Tone, string> = {
  ok: 'bg-emerald-500', warn: 'bg-amber-500', bad: 'bg-destructive', info: 'bg-sky-500', violet: 'bg-violet-500', brand: 'bg-brand',
  muted: 'bg-muted-foreground', plain: 'bg-muted-foreground', none: 'bg-muted-foreground',
}

/** The text colour of a tone alone (a change figure, a short warning inside a line), light and dark. */
export const TONE_TEXT: Record<Tone, string> = {
  ok: 'text-emerald-700 dark:text-emerald-400', warn: 'text-amber-700 dark:text-amber-400', bad: 'text-destructive', info: 'text-sky-700 dark:text-sky-400',
  violet: 'text-violet-700 dark:text-violet-300', brand: 'text-brand', muted: 'text-muted-foreground', plain: 'text-muted-foreground', none: '',
}

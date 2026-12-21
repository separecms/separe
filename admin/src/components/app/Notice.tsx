// The one coloured note: what happened or what to know, in a tone, with an icon and optional buttons. In the page it is
// a box; `bar` makes it a strip across a panel or the page. A failed action is ActionError (StateScreen.tsx), a plain
// remark without a tone is the shadcn Alert.
import type { ComponentProps, ComponentType, ReactNode } from 'react'
import { CircleAlert, CircleCheck, Info, TriangleAlert, type LucideIcon } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import type { Tone } from '@/lib/tone'
import { cn } from '@/lib/utils'

export type NoticeTone = Exclude<Tone, 'plain' | 'none'>

// The tones of lib/tone.ts as a light surface: the icon carries the colour, the text stays readable. Written out in full so Tailwind sees every class.
const SURFACE: Record<NoticeTone, string> = {
  ok: 'border-emerald-500/30 bg-emerald-500/5 *:[svg]:text-emerald-600 dark:bg-emerald-500/10 dark:*:[svg]:text-emerald-400',
  warn: 'border-amber-500/40 bg-amber-500/5 *:[svg]:text-amber-600 dark:bg-amber-500/10 dark:*:[svg]:text-amber-400',
  bad: 'border-destructive/40 bg-destructive/5 *:[svg]:text-destructive dark:bg-destructive/10 dark:*:[svg]:text-destructive',
  info: 'border-sky-500/40 bg-sky-500/5 *:[svg]:text-sky-600 dark:bg-sky-500/10 dark:*:[svg]:text-sky-400',
  violet: 'border-violet-500/30 bg-violet-500/5 *:[svg]:text-violet-600 dark:bg-violet-500/10 dark:*:[svg]:text-violet-300',
  brand: 'border-brand/30 bg-brand/5 *:[svg]:text-brand dark:bg-brand/10 dark:*:[svg]:text-brand',
  muted: 'border-border bg-muted/40 *:[svg]:text-muted-foreground dark:*:[svg]:text-muted-foreground',
}
const ICON: Record<NoticeTone, LucideIcon> = { ok: CircleCheck, warn: TriangleAlert, bad: CircleAlert, info: Info, violet: Info, brand: Info, muted: Info }

export function Notice({ tone = 'warn', icon, title, actions, size = 'default', bar, role = tone === 'bad' ? 'alert' : 'status', className, children, ...rest }: Omit<ComponentProps<'div'>, 'title'> & {
  tone?: NoticeTone
  /** Another icon than the tone's; `null` for none. */ icon?: ComponentType<{ className?: string; 'aria-hidden'?: boolean }> | null
  /** The first line. Without it the children are the message, in the text colour. */ title?: ReactNode
  /** Buttons at the end of the row (they wrap below when the box is narrow). */ actions?: ReactNode
  /** `sm`: small text, inside a card, a dialog or a panel. */ size?: 'default' | 'sm'
  /** A full-width strip: under a header (`top`) or above a footer (`bottom`). */ bar?: 'top' | 'bottom'
}) {
  const Icon = icon === undefined ? ICON[tone] : icon
  const sm = size === 'sm'
  return (
    <Alert role={role} data-tone={tone} {...rest} className={cn('flex flex-wrap items-start gap-x-2.5 gap-y-2 text-foreground *:[svg]:shrink-0', SURFACE[tone],
      sm && 'px-3 py-2 text-xs has-[>svg]:gap-x-2 *:[svg]:translate-y-px',
      bar && 'shrink-0 items-center rounded-none border-x-0 px-3 py-2 sm:px-4 *:[svg]:translate-y-0', bar === 'top' && 'border-t-0', bar === 'bottom' && 'border-b-0', className)}>
      {Icon && <Icon className={sm ? 'size-3.5' : 'size-4'} aria-hidden />}
      <div className="min-w-0 flex-1 basis-40 space-y-0.5 [overflow-wrap:anywhere]">
        {title && <AlertTitle>{title}</AlertTitle>}
        {children && <AlertDescription className={cn('space-y-1 [&_p:not(:last-child)]:mb-0', sm && 'text-xs', !title && 'text-foreground')}>{children}</AlertDescription>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </Alert>
  )
}

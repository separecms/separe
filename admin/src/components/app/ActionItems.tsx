// TES-785: a screen's actions (lib/actions.ts) as the items of its menu: the registry's icon and label, the shortcut's
// keys (TES-786) or the action's own note at the right, disabled with the screen's reason. The same list goes to the
// ⌘K palette (useScreenActions), so the menu and the palette never differ. TES-788: `ActionButtons` is the same list as
// buttons (the peek card's Open and Publish).
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenuItem, DropdownMenuShortcut } from '@/components/ui/dropdown-menu'
import { ACTIONS, actionKey, actionLabel, type ScreenAction } from '@/lib/actions'
import { ShortcutKeys } from './ShortcutKeys'

export function ActionItems({ actions, afterMenu, hideShortcuts = false }: {
  actions: ScreenAction[]
  /** Runs an `afterMenu` action once the menu has closed (the menu's onCloseAutoFocus). */
  afterMenu?: (run: () => void) => void
  /** On a touch screen the key hints say nothing. */
  hideShortcuts?: boolean
}) {
  return (
    <>
      {actions.filter((a) => !a.paletteOnly).map((a) => {
        const def = ACTIONS[a.id]
        const Icon = a.icon ?? def.icon
        return (
          <DropdownMenuItem key={actionKey(a)} disabled={!!a.disabled} variant={def.destructive ? 'destructive' : undefined} data-testid={a.testId} data-action={a.id}
            onSelect={() => (a.afterMenu && afterMenu ? afterMenu(a.run) : a.run())}>
            <Icon className={a.iconClassName} />{a.menuLabel ?? actionLabel(a)}
            {def.shortcut && !hideShortcuts
              ? <DropdownMenuShortcut className="tracking-normal"><ShortcutKeys id={def.shortcut} /></DropdownMenuShortcut>
              : a.meta ? <span className="ml-auto max-w-24 truncate pl-2 text-xs text-muted-foreground tabular-nums">{a.meta}</span> : null}
          </DropdownMenuItem>
        )
      })}
    </>
  )
}

/** A screen's actions as buttons, the first one primary; a disabled one says why in its tooltip. */
export function ActionButtons({ actions, busy }: { actions: ScreenAction[]; /** The key of the action that runs now. */ busy?: string | null }) {
  return (
    <>
      {actions.filter((a) => !a.paletteOnly).map((a, i) => {
        const def = ACTIONS[a.id]
        const Icon = a.icon ?? def.icon
        const why = typeof a.disabled === 'string' ? a.disabled : null
        const running = busy === actionKey(a)
        const button = (
          <Button type="button" size="sm" variant={i === 0 ? 'default' : def.destructive ? 'destructive' : 'outline'} disabled={!!a.disabled || !!busy}
            className="w-full" data-testid={a.testId} data-action={a.id} aria-busy={running || undefined} onClick={a.run}>
            {running ? <Loader2 className="animate-spin" /> : <Icon className={a.iconClassName} />}{a.menuLabel ?? actionLabel(a)}
          </Button>
        )
        // A disabled button gets no pointer or focus events: the tooltip sits on a wrapper the keyboard reaches.
        return (
          <span key={actionKey(a)} className="flex min-w-28 flex-1">
            {why ? (
              <Tooltip><TooltipTrigger asChild>
                <span tabIndex={0} className="flex w-full rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50" aria-label={`${a.menuLabel ?? actionLabel(a)}: ${why}`} data-testid={a.testId ? `${a.testId}-why` : undefined}>{button}</span>
              </TooltipTrigger><TooltipContent className="max-w-64">{why}</TooltipContent></Tooltip>
            ) : button}
          </span>
        )
      })}
    </>
  )
}

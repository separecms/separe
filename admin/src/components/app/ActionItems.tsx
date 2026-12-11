// TES-785: a screen's actions (lib/actions.ts) as the items of its menu: the registry's icon and label, the shortcut's
// keys (TES-786) or the action's own note at the right, disabled with the screen's reason. The same list goes to the
// ⌘K palette (useScreenActions), so the menu and the palette never differ.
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

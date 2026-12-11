// TES-786: a shortcut's keys as key caps, from the registry (lib/shortcuts.ts): in tooltips, menu items, the palette
// and the `?` sheet. One combo by default (the first); a sequence reads "G then C".
import { Fragment } from 'react'
import { Kbd, KbdGroup } from '@/components/ui/kbd'
import { SHORTCUTS, comboCaps, type ShortcutId } from '@/lib/shortcuts'
import { cn } from '@/lib/utils'
import { isMac } from './common'

/** The accessible form of a shortcut (`aria-keyshortcuts`): "Meta+K Control+K" for a ⌘ combo. */
export function ariaKeys(id: ShortcutId): string | undefined {
  const s = SHORTCUTS[id]
  const out: string[] = []
  for (const combo of s.keys) {
    if (/\s/.test(combo) || combo === '1…9') continue // sequences and ranges have no aria form
    const parts = combo.split('+')
    const key = parts.pop()!
    const k = key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1)
    const mods = parts.filter((m) => m !== 'mod').map((m) => (m === 'alt' ? 'Alt' : m === 'shift' ? 'Shift' : 'Control'))
    if (parts.includes('mod')) out.push(['Meta', ...mods, k].join('+'), ['Control', ...mods, k].join('+'))
    else out.push([...mods, k].join('+'))
  }
  return out.length ? out.join(' ') : undefined
}

export function ShortcutKeys({ id, all = false, className, capClassName }: { id: ShortcutId; /** every combo, not only the first */ all?: boolean; className?: string; capClassName?: string }) {
  const combos = all ? SHORTCUTS[id].keys : SHORTCUTS[id].keys.slice(0, 1)
  return (
    <KbdGroup className={cn('shrink-0', className)} data-shortcut={id}>
      {combos.map((combo, i) => {
        const caps = comboCaps(combo, isMac)
        const sequence = /\s/.test(combo)
        return (
          <Fragment key={combo}>
            {i > 0 && <span className="px-0.5 text-xs text-muted-foreground" aria-hidden>or</span>}
            {caps.map((c, j) => (
              <Fragment key={j}>
                {sequence && j > 0 && <span className="text-xs text-muted-foreground">then</span>}
                <Kbd className={capClassName}>{c}</Kbd>
              </Fragment>
            ))}
          </Fragment>
        )
      })}
    </KbdGroup>
  )
}

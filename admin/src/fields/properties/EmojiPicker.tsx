// The emoji picker of the Studio (page and note icons, comment reactions): a search box (a pasted emoji is offered as
// is), recently used emoji (this browser), categories, a skin tone, and the keyboard: from the search box the arrows
// move in the grid and Enter picks. Icons add Random and Remove; reactions add their own group first.
import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Shuffle, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { ALL_EMOJI, EMOJI, type EmojiGroup } from './emoji'

/** Emoji that take a skin tone (one person or hand, no sequence). */
const TONED = new Set(['👍', '👎', '👏', '🙏', '💪', '👋', '🙌', '👌', '✌️', '🤞', '👊', '✋', '🤙', '👆', '👉', '👈', '🫶'])
const TONES = ['', '🏻', '🏼', '🏽', '🏾', '🏿'] as const
const withTone = (e: string, tone: string) => (tone && TONED.has(e) ? e.replace(/️/g, '') + tone : e)
const COLS = 8
const TONE_KEY = 'separe.reactions.tone'
const read = (k: string): string | null => { try { return localStorage.getItem(k) } catch { return null } }
const write = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* private mode */ } }
const recentList = (key: string): string[] => { try { const v = JSON.parse(read(key) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 16) : [] } catch { return [] } }
const NO_GROUPS: EmojiGroup[] = []
const ONE_EMOJI = /^\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier}|‍\p{Extended_Pictographic}️?)*$/u

/** Every word of the query is a prefix of a word of the emoji's names. */
function wordsMatch(term: string, words: string): boolean {
  const list = words.split(/\s+/)
  return term.split(/\s+/).every((t) => list.some((w) => w.startsWith(t)))
}

/**
 * `value`: the current emoji (marked in the grid). `onRemove` adds Remove while there is a value; `random` adds Random.
 * `groups`: extra groups before the standard ones (the reactions). `recentKey`: where this picker keeps its recent emoji.
 */
export function EmojiPicker({ value, onPick, onRemove, random = true, groups: extra = NO_GROUPS, recentKey = 'separe.icons.recent' }: {
  value?: string; onPick: (emoji: string) => void; onRemove?: () => void; random?: boolean; groups?: EmojiGroup[]; recentKey?: string
}) {
  const [q, setQ] = useState('')
  const [tone, setTone] = useState(() => { const t = read(TONE_KEY) ?? ''; return (TONES as readonly string[]).includes(t) ? t : '' })
  const [active, setActive] = useState(0)
  const grid = useRef<HTMLDivElement>(null)
  const recent = useMemo(() => recentList(recentKey), [recentKey])
  const all = useMemo(() => [...extra, ...EMOJI], [extra])
  const sections = useMemo(() => {
    const term = q.trim().toLowerCase()
    if (term) {
      const pasted = ONE_EMOJI.test(q.trim()) ? [q.trim()] : []
      const found = all.flatMap((g) => g.items.filter(([, w]) => w.includes(term) || wordsMatch(term, w) || g.name.toLowerCase().startsWith(term))).map(([e]) => e)
      return [{ name: 'Results', items: [...new Set([...pasted, ...found])] }]
    }
    return [...(recent.length ? [{ name: 'Recently used', items: recent }] : []), ...all.map((g) => ({ name: g.name, items: g.items.map(([e]) => e) }))]
  }, [q, recent, all])
  const flat = sections.flatMap((s) => s.items)
  const pick = (e: string) => {
    const out = withTone(e, tone)
    write(recentKey, JSON.stringify([out, ...recentList(recentKey).filter((x) => x !== out)].slice(0, 16)))
    onPick(out)
  }
  const move = (d: number) => {
    const n = Math.max(0, Math.min(flat.length - 1, active + d))
    setActive(n)
    grid.current?.querySelector<HTMLElement>(`[data-index="${n}"]`)?.scrollIntoView({ block: 'nearest' })
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); move(1) }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1) }
    else if (e.key === 'ArrowDown') { e.preventDefault(); move(COLS) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-COLS) }
    else if (e.key === 'Enter') { e.preventDefault(); if (flat[active]) pick(flat[active]) }
  }
  let index = 0
  return (
    <div className="flex max-h-[min(26rem,70dvh)] w-full flex-col" onKeyDown={onKeyDown} data-testid="emoji-picker">
      <div className="flex items-center gap-1 border-b p-2">
        <Input autoFocus value={q} onChange={(e) => { setQ(e.target.value); setActive(0) }} placeholder="Search emoji" aria-label="Search emoji" className="h-8"
          role="combobox" aria-expanded aria-controls="emoji-grid" aria-activedescendant={flat[active] ? `emoji-${active}` : undefined} data-testid="emoji-search" />
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Skin tone: ${tone ? `tone ${TONES.indexOf(tone as typeof TONES[number])}` : 'default'} (change)`} title="Skin tone"
          onClick={() => { const next = TONES[(TONES.indexOf(tone as typeof TONES[number]) + 1) % TONES.length]; setTone(next); write(TONE_KEY, next) }} data-testid="emoji-tone">
          <span className="text-base leading-none">{withTone('👋', tone)}</span>
        </Button>
        {random && <Button type="button" variant="ghost" size="icon-sm" aria-label="Random emoji" title="Random" onClick={() => onPick(ALL_EMOJI[Math.floor(Math.random() * ALL_EMOJI.length)])}><Shuffle /></Button>}
        {onRemove && value && <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove icon" title="Remove" onClick={onRemove}><Trash2 /></Button>}
      </div>
      {!q && (
        <div className="flex shrink-0 gap-0.5 overflow-x-auto border-b px-1 py-1 [scrollbar-width:none]" role="tablist" aria-label="Emoji categories">
          {sections.map((s) => (
            <button key={s.name} type="button" role="tab" aria-selected={false} title={s.name} aria-label={s.name}
              onClick={() => grid.current?.querySelector<HTMLElement>(`[data-section="${CSS.escape(s.name)}"]`)?.scrollIntoView({ block: 'start' })}
              className="flex size-7 shrink-0 items-center justify-center rounded text-base hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{s.items[0]}</button>
          ))}
        </div>
      )}
      <div ref={grid} id="emoji-grid" role="listbox" aria-label="Emoji" className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {!flat.length && <p className="px-2 py-6 text-center text-sm text-muted-foreground">No emoji for “{q.trim()}”. Paste one to use it.</p>}
        {sections.map((s) => s.items.length > 0 && (
          <div key={s.name} data-section={s.name}>
            <p className="px-1 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">{s.name}</p>
            <div className="grid grid-cols-8 gap-0.5">
              {s.items.map((e) => {
                const i = index++
                return (
                  <button key={`${s.name}-${e}`} id={`emoji-${i}`} data-index={i} type="button" role="option" aria-selected={i === active} aria-label={e} tabIndex={-1}
                    onClick={() => pick(e)} onMouseEnter={() => setActive(i)} data-testid="emoji-option" data-current={value === e || undefined}
                    className={cn('flex aspect-square items-center justify-center rounded text-lg leading-none hover:bg-accent', (i === active || value === e) && 'bg-accent', i === active && 'ring-2 ring-ring/40')}>{withTone(e, tone)}</button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

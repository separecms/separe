// 0.54 (P, TES-448): one read-only value of a database row (a cell, a card, a list row). Its own module (C14), so
// the desk's list rows load without the cell editors (Cell.tsx).
// TES-863: a list of chips (tags, categories, people, sites) stays on one line: as many chips as fit, then "+N" with
// every value in its tooltip; no chip wraps inside itself. The Language and Sites columns read the row's own values.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { StatusBadge } from '@/components/app/common'
import { PropertyValue, isEmptyValue } from '@/fields/properties'
import { Chip } from '@/fields/properties/compact'
import type { ViewField } from './fields'
import { TimeAgo } from '@/components/app/TimeAgo'
import { useOptionalProject } from '@/lib/project'
import { HiddenValue } from '@/components/app/Private'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/** TES-863: the Language column's value: the document's language and, for a translation, its source's title. */
export interface LangValue { lang?: string; source?: string | null }

/** A read-only value. `empty` shows for no value (cards leave it out). */
export function CellValue({ vf, value, empty = '' }: { vf: ViewField; value: unknown; empty?: string }) {
  // TES-858: a private field for a reader without content:private-fields: "Hidden", not an empty cell.
  const p = useOptionalProject()
  if (vf.private && p && !p.can('content:private-fields')) return <HiddenValue />
  if (vf.meta === 'lang') return <LanguageValue value={value} />
  if (vf.meta === 'sites') return <SitesValue value={value} />
  if (vf.status) return typeof value === 'string' ? <StatusBadge status={value} /> : null
  if (vf.id === '_updatedAt' || vf.id === '_createdAt') return typeof value === 'string' ? <TimeAgo date={value} className="truncate text-muted-foreground" /> : null
  if (vf.field && Array.isArray(value) && value.length > 1) return <FitChips><PropertyValue field={vf.field} value={value} empty={empty} className="min-w-0 flex-nowrap" /></FitChips>
  if (vf.field) return <PropertyValue field={vf.field} value={value} empty={empty} className="min-w-0 flex-nowrap overflow-hidden" />
  return isEmptyValue(value) ? null : <span className="truncate">{typeof value === 'object' ? JSON.stringify(value) : String(value)}</span>
}

function LanguageValue({ value }: { value: unknown }) {
  const p = useOptionalProject()
  const v: LangValue = value && typeof value === 'object' ? value as LangValue : { lang: typeof value === 'string' ? value : undefined }
  const lang = v.lang || p?.defaultLocale
  if (!lang) return null
  const name = p?.locales.find((l) => l.id === lang)?.title ?? lang.toUpperCase()
  const tip = v.source !== undefined ? `${name}: a translation of “${v.source || 'Untitled'}”` : `${name}: the source language`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label={tip} data-testid="cell-lang" className={cn('inline-flex h-5 shrink-0 items-center rounded border px-1 font-mono text-[10px] font-semibold uppercase', v.source !== undefined ? 'text-muted-foreground' : 'border-foreground/30 text-foreground')}>{lang}</span>
      </TooltipTrigger>
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  )
}

function SitesValue({ value }: { value: unknown }) {
  const p = useOptionalProject()
  const ids = Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []
  if (!ids.length) return <span className="truncate text-muted-foreground" data-testid="cell-sites">No site</span>
  const all = !!p && p.sites.length > 1 && p.sites.every((s) => ids.includes(s.id))
  if (all) return <span data-testid="cell-sites"><Chip>All sites</Chip></span>
  const names = ids.map((id) => p?.sites.find((s) => s.id === id)?.name ?? id)
  return <FitChips testId="cell-sites"><span className="flex min-w-0 items-center gap-1">{names.map((n) => <Chip key={n}>{n}</Chip>)}</span></FitChips>
}

/**
 * Chips on one line: the ones that fit, then "+N" (its tooltip lists them all). `children` is one element whose own
 * children are the chips (PropertyValue's wrapper); they are measured after layout and whenever the cell or they change.
 */
export function FitChips({ children, testId }: { children: ReactNode; testId?: string }) {
  const box = useRef<HTMLSpanElement>(null)
  const [more, setMore] = useState<{ n: number; all: string[] }>({ n: 0, all: [] })
  useLayoutEffect(() => {
    const el = box.current
    const row = el?.firstElementChild?.firstElementChild as HTMLElement | null
    if (!el || !row) return
    const fit = () => {
      const chips = Array.from(row.children) as HTMLElement[]
      for (const c of chips) { c.style.display = ''; c.style.flexShrink = '0'; c.style.whiteSpace = 'nowrap' }
      const room = el.clientWidth
      const left = el.getBoundingClientRect().left
      const right = (c: HTMLElement) => c.getBoundingClientRect().right - left
      let n = 0
      if (chips.length && right(chips[chips.length - 1]) > room) {
        const limit = room - 34 // the "+N" badge
        let shown = 0
        for (const c of chips) { if (shown === 0 || right(c) <= limit) shown++; else break }
        // The first chip always shows (cut short when it alone is too wide).
        if (chips[0]) chips[0].style.flexShrink = shown === 1 ? '1' : '0'
        chips.slice(shown).forEach((c) => { c.style.display = 'none' })
        n = chips.length - shown
      }
      const all = chips.map((c) => c.textContent?.trim() ?? '').filter(Boolean)
      setMore((cur) => (cur.n === n && cur.all.join('\u0000') === all.join('\u0000') ? cur : { n, all }))
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    const mo = new MutationObserver(() => requestAnimationFrame(fit)) // titles of references arrive later
    mo.observe(row, { childList: true, subtree: true, characterData: true })
    return () => { ro.disconnect(); mo.disconnect() }
  }, [])
  return (
    <span ref={box} className="flex min-w-0 flex-1 items-center gap-1" data-testid={testId}>
      <span className="flex min-w-0 flex-1 items-center overflow-hidden">{children}</span>
      {more.n > 0 && (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex h-6 shrink-0 items-center rounded-md border px-1.5 text-xs text-muted-foreground tabular-nums" aria-label={`${more.n} more: ${more.all.join(', ')}`} data-testid="cell-more">+{more.n}</span>
          </TooltipTrigger>
          <TooltipContent className="max-w-72">{more.all.join(', ')}</TooltipContent>
        </Tooltip>
      )}
    </span>
  )
}

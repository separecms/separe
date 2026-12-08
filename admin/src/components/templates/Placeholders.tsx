// TES-482 (N1): placeholders in a template's editor. In a template, a date, date-time, person or reference input gets a
// small "Fill in on use" menu (Today, a week later, Now, the person who creates it, the page it is created under), and a
// value that is a placeholder shows as a chip with its meaning and a button to clear it, instead of an input that
// cannot show "@today". Outside templates nothing changes.
import type { ReactNode } from 'react'
import { Braces, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { WidgetProps } from '@/fields/context'
import { placeholderLabel } from './preview'

const DATE_CHOICES = [['@today', 'Today'], ['@today+1d', 'Tomorrow'], ['@today+7d', 'In a week'], ['@today+30d', 'In 30 days']] as const
type Kind = 'date' | 'datetime' | 'user' | 'reference' | 'references'

/** The placeholder kinds of a field kind, or null when it takes none. */
export function placeholderKind(kind: string, field: { type?: string; of?: { type?: string }[] }): Kind | null {
  if (kind === 'date' || kind === 'datetime' || kind === 'user' || kind === 'reference') return kind as Kind
  if (kind === 'array' && field.of?.length && field.of.every((m) => m.type === 'reference')) return 'references'
  return null
}

/** The placeholder a value holds, or null. */
function heldBy(kind: Kind, v: unknown): string | null {
  if (kind === 'date' || kind === 'datetime') return typeof v === 'string' && placeholderLabel(v) ? v : null
  if (kind === 'user') return v === '@me' || (v && typeof v === 'object' && (v as { id?: unknown }).id === '@me') ? '@me' : null
  if (kind === 'reference') return v && typeof v === 'object' && (v as { _ref?: unknown })._ref === '$parent' ? '$parent' : null
  return null
}

function Chip({ token, onClear, readOnly }: { token: string; onClear: () => void; readOnly?: boolean }) {
  const ph = placeholderLabel(token)!
  return (
    <span className="inline-flex h-7 items-center gap-1 rounded-md bg-primary/10 pr-0.5 pl-2 text-sm font-medium text-primary" data-testid="placeholder-chip" data-token={token} title={`${token}: filled in when a page is created from this template`}>
      <ph.Icon className="size-3.5" aria-hidden />{ph.label}
      {!readOnly && <button type="button" onClick={onClear} aria-label={`Clear ${ph.label}`} className="ml-0.5 flex size-6 items-center justify-center rounded hover:bg-primary/15"><X className="size-3.5" /></button>}
    </span>
  )
}

/** In a template: a placeholder value as a chip, or the input with a menu to put a placeholder in. */
export function WithPlaceholders({ kind, props, render }: { kind: Kind; props: WidgetProps; render: (p: WidgetProps) => ReactNode }) {
  const { value, onChange, readOnly } = props
  const children = render(props)
  if (kind === 'references') {
    const list = Array.isArray(value) ? value : []
    const has = list.some((r) => (r as { _ref?: unknown })?._ref === '$parent')
    const rest = list.filter((r) => (r as { _ref?: unknown })?._ref !== '$parent')
    const item = list.find((r) => (r as { _ref?: unknown })?._ref === '$parent')
    return (
      <span className="flex min-w-0 flex-wrap items-center gap-1">
        {has && <Chip token="$parent" readOnly={readOnly} onClear={() => onChange(rest.length ? rest : undefined)} />}
        <span className="min-w-0 flex-1">{has ? render({ ...props, value: rest.length ? rest : undefined, onChange: (v) => onChange([...(item ? [item] : []), ...(Array.isArray(v) ? v : [])]) }) : children}</span>
        {!has && !readOnly && <Menu label="Fill in on use" items={[['$parent', 'The page it is created under']]} onPick={() => onChange([...list, { _type: 'reference', _key: 'parent', _ref: '$parent', _weak: true }])} />}
      </span>
    )
  }
  const held = heldBy(kind, value)
  if (held) return <Chip token={held} readOnly={readOnly} onClear={() => onChange(undefined)} />
  if (readOnly) return <>{children}</>
  const items: (readonly [string, string])[] = kind === 'date' ? [...DATE_CHOICES, ['@now', 'Now']] : kind === 'datetime' ? [['@now', 'Now'], ...DATE_CHOICES] : kind === 'user' ? [['@me', 'The person who creates it']] : [['$parent', 'The page it is created under']]
  const set = (token: string) => onChange(kind === 'user' ? { _type: 'userRef', id: token } : kind === 'reference' ? { _type: 'reference', _ref: token, _weak: true } : token)
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="min-w-0 flex-1">{children}</span>
      <Menu label="Fill in on use" items={items} onPick={set} />
    </span>
  )
}

function Menu({ label, items, onPick }: { label: string; items: readonly (readonly [string, string])[]; onPick: (token: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-xs" className="shrink-0 text-muted-foreground" aria-label={`${label}: a placeholder`} data-testid="placeholder-menu"><Braces /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{label}</DropdownMenuLabel>
        {items.map(([token, text]) => (
          <DropdownMenuItem key={token} onSelect={() => onPick(token)} data-testid="placeholder-option" data-token={token}>
            {text}<span className="ml-auto font-mono text-xs text-muted-foreground">{token}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

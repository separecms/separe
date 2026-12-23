// TES-767: the small pieces of Security › Sign-ins and Live traffic: the page context (screen, URL filters, the client
// sheet and the Block dialog), click-to-filter values, result and hit badges, and how an address, a client and a time read.
import { createContext, useContext, type MouseEvent, type ReactNode } from 'react'
import { CircleCheck, CircleX, KeyRound, Lock, Mail, MapPinOff, ShieldAlert, UserX } from 'lucide-react'
import { ToneBadge } from '@/components/app/ToneBadge'
import { TimeAgo } from '@/components/app/TimeAgo'
import { cn } from '@/lib/utils'
import { formatDate, timeOnly } from '@/lib/time'
import { HITS, RESULT, SECURITY_DIM, securityValueLabel, type Hit, type SecurityDim, type SecurityEvent, type SecurityScreen } from '@/lib/security'
import type { UrlFiltersApi } from '@/lib/url-filters'

// ------------------------------------------------------------------------------------------------ page context
export interface SecurityUi {
  screen: SecurityScreen
  filters: UrlFiltersApi<SecurityDim>
  /** The client sheet of an address (in the URL: ?client=…&account=…). */
  openClient: (ip: string, account?: string | null) => void
  /** The Block dialog for an address (or its network). */
  openBlock: (target: string, network?: string | null) => void
  /** The firewall module is on (blocking, Live traffic). */
  firewallOn: boolean
}
const Ctx = createContext<SecurityUi | null>(null)
export const SecurityUiProvider = Ctx.Provider
export function useSecurityUi(): SecurityUi {
  const v = useContext(Ctx)
  if (!v) throw new Error('useSecurityUi outside a Security page')
  return v
}

/** A value that filters on click (Alt-click leaves it out), like every value of Analytics and Activity. */
export function Drill({ dim, value, children, className, mono }: { dim: SecurityDim; value: string; children?: ReactNode; className?: string; mono?: boolean }) {
  const { filters } = useSecurityUi()
  const label = securityValueLabel(dim, value)
  const onClick = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); filters.drill(dim, value, e.altKey) }
  return (
    <button type="button" onClick={onClick} title={`Show only ${SECURITY_DIM[dim].label.toLowerCase()} ${label} (Alt-click to leave it out)`} data-drill={dim}
      className={cn('max-w-full min-w-0 truncate rounded-sm text-left underline-offset-4 decoration-muted-foreground/50 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', (mono ?? SECURITY_DIM[dim].mono) && 'font-mono text-xs', className)}>
      {children ?? label}
    </button>
  )
}

// ------------------------------------------------------------------------------------------------ badges
const RESULT_ICON: Record<string, typeof CircleCheck> = {
  success: CircleCheck, password: KeyRound, unknown_account: UserX, account_disabled: UserX, account_inactive: UserX, two_factor: ShieldAlert,
  locked: Lock, rate_limited: Lock, link_expired: Mail, link_used: Mail, link_invalid: Mail, other_browser: Mail, address_not_allowed: MapPinOff,
}
/** How a sign-in ended: icon, word and tone (never the colour alone). Events without a result show their label. */
export function ResultBadge({ e, drill = true }: { e: Pick<SecurityEvent, 'result' | 'label' | 'kind'>; drill?: boolean }) {
  const r = e.result ? RESULT[e.result] : null
  const Icon = (e.result && RESULT_ICON[e.result]) || (e.kind === 'sign_in' ? CircleCheck : CircleX)
  const badge = (
    <ToneBadge tone={r?.tone ?? 'muted'} className="h-5 max-w-full gap-1 px-1.5 text-[11px] font-medium" data-result={e.result ?? ''}>
      <Icon className="size-3 shrink-0" aria-hidden /><span className="truncate">{r?.label ?? e.label}</span>
    </ToneBadge>
  )
  return drill && e.result ? <Drill dim="result" value={e.result} className="no-underline hover:no-underline">{badge}</Drill> : badge
}

/** The type of a hit in Live traffic: icon and word. */
export function HitBadge({ hit, drill = true, compact }: { hit: Hit; drill?: boolean; compact?: boolean }) {
  const h = HITS[hit]
  const badge = (
    <ToneBadge tone={h.tone} className="h-5 gap-1 px-1.5 text-[11px] font-medium" title={h.hint} data-hit={hit}>
      <h.icon className="size-3 shrink-0" aria-hidden /><span className={cn(compact && 'sr-only @xl:not-sr-only')}>{h.label}</span>
    </ToneBadge>
  )
  return drill ? <Drill dim="hit" value={hit} className="no-underline hover:no-underline">{badge}</Drill> : badge
}

// ------------------------------------------------------------------------------------------------ values
const regions = (() => { try { return new Intl.DisplayNames(['en'], { type: 'region' }) } catch { return null } })()
export const countryName = (code: string | null | undefined) => (code ? (() => { try { return regions?.of(code) ?? code } catch { return code } })() : null)

/** A country code that filters, with the name as its title. */
export function Country({ code, className }: { code: string | null | undefined; className?: string }) {
  if (!code) return <span className="text-muted-foreground">–</span>
  return <Drill dim="country" value={code} className={cn('font-mono text-xs', className)}><span title={countryName(code) ?? code}>{code}</span></Drill>
}

/** An address: the address filters, the host name under it; the network and Alt-click in its title. */
/** The address (a filter link), its country and its host name, in one cell. */
export function Address({ e }: { e: Pick<SecurityEvent, 'ip' | 'hostName' | 'country'> }) {
  if (!e.ip) return <span className="text-muted-foreground">–</span>
  return (
    <span className="flex min-w-0 flex-col">
      <span className="flex min-w-0 items-baseline gap-1.5"><Drill dim="ip" value={e.ip} className="min-w-0 truncate">{e.ip}</Drill>{e.country && <span className="shrink-0 text-xs"><Country code={e.country} /></span>}</span>
      {e.hostName && <span className="max-w-48 truncate font-mono text-[11px] text-muted-foreground" title={e.hostName}>{e.hostName}</span>}
    </span>
  )
}

/** The client, read from its user agent: "Chrome 131 on macOS", or the bot's name. */
export function ClientName({ e }: { e: Pick<SecurityEvent, 'ua' | 'userAgent'> }) {
  const label = e.ua.bot ? e.ua.bot.name : e.ua.label
  return (
    <span className="block min-w-0 truncate text-xs" title={e.userAgent ?? 'No user agent'}>
      {label}{e.ua.bot && <span className="text-muted-foreground"> · {e.ua.bot.category}</span>}
    </span>
  )
}

/** "Tuesday, December 8, 2026, 9:05:03 AM GMT+1": a security event's moment in full (tooltips). */
export const exactTime = (iso: string) => formatDate(iso, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })
/** The exact time (with the date when it is not today) and how long ago, both visible. */
export function When({ iso, count, last }: { iso: string; count?: number; last?: string }) {
  const d = new Date(iso)
  const today = d.toDateString() === new Date().toDateString()
  return (
    <span className="flex flex-col leading-tight" title={`${exactTime(iso)}${count && count > 1 && last ? `\nRepeated ${count} times until ${exactTime(last)}` : ''}`}>
      <time dateTime={iso} className="font-mono text-xs whitespace-nowrap tabular-nums">{today ? timeOnly(d, { seconds: true }) : formatDate(d, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })}</time>
      <span className="text-[11px] whitespace-nowrap text-muted-foreground"><TimeAgo date={iso} />{count && count > 1 ? ` · ${count}×` : ''}</span>
    </span>
  )
}

// TES-700: what the client details module recorded about a client, in words: "Firefox on macOS (desktop), Slovakia".
// Used by Submissions, the activity event page and the token lists. The server leaves the address out for agents;
// people see it as kept (truncated or a hash).
import { Monitor, Smartphone, Tablet, Terminal, type LucideIcon } from 'lucide-react'
import { countryName } from '@/lib/identity'
import { cn } from '@/lib/utils'

export interface ClientDetails {
  browser: string | null
  os: string | null
  device: string | null
  country: string | null
  ip?: string | null
  screen?: string | null
  at: string
}

const DEVICES: Record<string, { label: string; icon: LucideIcon }> = {
  desktop: { label: 'desktop', icon: Monitor }, mobile: { label: 'phone', icon: Smartphone }, tablet: { label: 'tablet', icon: Tablet }, script: { label: 'script', icon: Terminal },
}

/** "Firefox on macOS (phone)"; null when nothing about the browser is known. */
export function clientDevice(c: ClientDetails | null | undefined): string | null {
  if (!c || (!c.browser && !c.os)) return null
  const browser = c.device === 'script' ? 'A script' : c.browser === 'Browser' || c.browser === 'Unknown' || !c.browser ? 'Unknown browser' : c.browser
  const kind = c.device && DEVICES[c.device] && c.device !== 'script' ? ` (${DEVICES[c.device].label})` : ''
  return `${browser}${c.os ? ` on ${c.os}` : ''}${kind}`
}

/** The address as kept: "203.0.113.0" or "hash h:Zk3…". */
export function clientIp(ip: string | null | undefined): string | null {
  if (!ip) return null
  return ip.startsWith('h:') ? `hash ${ip.slice(2, 12)}` : ip
}

/** One line: device, country and (when given) the address. */
export function ClientLine({ client, className, showIp = true }: { client: ClientDetails | null | undefined; className?: string; showIp?: boolean }) {
  if (!client) return null
  const parts = [clientDevice(client), countryName(client.country), showIp ? clientIp(client.ip) : null].filter(Boolean) as string[]
  if (!parts.length) return null
  const Icon = (client.device && DEVICES[client.device]?.icon) || Monitor
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground', className)} title={client.ip?.startsWith('h:') ? 'The address is kept as a keyed hash' : undefined}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{parts.join(', ')}</span>
    </span>
  )
}

/** Rows for a details list (`<dl>`): Browser and system, Country, IP address, Screen. */
export function clientRows(client: ClientDetails | null | undefined): { label: string; value: string; mono?: boolean }[] {
  if (!client) return []
  return [
    clientDevice(client) ? { label: 'Browser and system', value: clientDevice(client)! } : null,
    countryName(client.country) ? { label: 'Country', value: countryName(client.country)! } : null,
    clientIp(client.ip) ? { label: client.ip?.startsWith('h:') ? 'IP address (hashed)' : 'IP address (truncated)', value: clientIp(client.ip)!, mono: true } : null,
    client.screen ? { label: 'Screen', value: client.screen.replace('x', ' × ') } : null,
  ].filter(Boolean) as { label: string; value: string; mono?: boolean }[]
}

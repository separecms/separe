// TES-767: a client address outside the Security pages (Analytics › Requests, a request's page): the address, and a
// menu to filter by it, open it in Live traffic, or block it (the shared Block dialog). Blocking and Live traffic need
// the firewall module and an instance admin. A truncated address (Analytics' default) stands for its network, so the
// menu offers the network.
import { useState } from 'react'
import { Link } from 'react-router'
import { Activity, Ban, ListFilter } from 'lucide-react'
import { isIpAddress, networkOf, truncatedNetwork } from '@/lib/security'
import { useInstanceModuleOn } from '@/lib/modules'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { BlockDialog } from './BlockDialog'

/** Live traffic of one address or network, the last 24 hours. */
export const liveTrafficHref = (ip: string) => `/instance/traffic?live=0&range=24h&ip=${encodeURIComponent(ip)}`

/** Can this person block and open Live traffic (instance admin, firewall module on)? */
export function useCanBlock(): boolean {
  const { me } = useAuth()
  const on = useInstanceModuleOn('firewall')
  return !!me?.user.isInstanceAdmin && on === true
}

export function AddressMenu({ ip, onFilter, className }: { ip: string; /** narrow the current list to the address */ onFilter?: () => void; className?: string }) {
  const can = useCanBlock()
  const [block, setBlock] = useState(false)
  if ((!can && !onFilter) || !isIpAddress(ip)) return <span className={cn('font-mono text-xs', className)}>{ip}</span>
  const net = truncatedNetwork(ip)
  const target = net ?? ip
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="xs" className={cn('-mx-1.5 max-w-full font-mono font-normal', className)} aria-label={`Address ${ip}: actions`} data-testid="address-menu" onClick={(e) => e.stopPropagation()}>
            <span className="truncate">{ip}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60" onClick={(e) => e.stopPropagation()}>
          {onFilter && <DropdownMenuItem onSelect={onFilter}><ListFilter />Show only this address</DropdownMenuItem>}
          {can && <DropdownMenuItem asChild><Link to={liveTrafficHref(target)} data-testid="open-live-traffic"><Activity />Open in Live traffic</Link></DropdownMenuItem>}
          {can && <DropdownMenuItem onSelect={() => setBlock(true)} data-testid="address-block"><Ban />{net ? 'Block its network…' : 'Block…'}</DropdownMenuItem>}
          {can && net && <p className="px-2 pb-1.5 pt-0.5 text-[11px] text-muted-foreground">Analytics keeps this address truncated, so it stands for {net}.</p>}
        </DropdownMenuContent>
      </DropdownMenu>
      {block && <BlockDialog target={{ target, network: net ? null : networkOf(ip) }} open={block} onOpenChange={setBlock} />}
    </>
  )
}

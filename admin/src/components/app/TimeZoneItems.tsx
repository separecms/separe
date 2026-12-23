// The time zones of a <Select>: UTC first, the browser's own zone marked. `also` keeps a stored zone that this browser
// does not list (an older name such as Europe/Kiev) in the list, so the select never looks empty.
import { useMemo } from 'react'
import { SelectItem } from '@/components/ui/select'
import { browserZone, timeZones } from '@/lib/releases'

export function TimeZoneItems({ also }: { also?: string }) {
  const zones = useMemo(timeZones, [])
  const here = browserZone()
  return (also && !zones.includes(also) ? [also, ...zones] : zones)
    .map((z) => <SelectItem key={z} value={z}>{z.replace(/_/g, ' ')}{z === here ? ' (this browser)' : ''}</SelectItem>)
}

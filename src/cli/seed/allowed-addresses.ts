// TES-993: Server admin › Allowed addresses in the demo: the limit is off, with two example entries, so the page shows a
// list and nobody who tries the demo is refused. Documentation ranges (RFC 5737, RFC 3849): none is a real network.
import type { App } from '../../server/context.ts'
import { allowedAddresses, checkEntries, setAllowedAddresses } from '../../auth/allowed-addresses.ts'

export function seedAllowedAddresses(app: App, owner: { id: string; email: string }): void {
  if (allowedAddresses(app).revision) return // a list somebody made stays as it is
  const entries = checkEntries([{ address: '203.0.113.0/24', note: 'Office, Berlin' }, { address: '2001:db8:20::/48', note: 'Company VPN' }], [], owner.id)
  setAllowedAddresses(app, { entries }, { by: owner.id, actor: { kind: 'user', id: owner.id, label: owner.email } })
}

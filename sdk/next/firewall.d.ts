// WS-W: types live in index.d.ts (separe/next); this file lets deep imports of ./firewall.js type-check.
export { withSepareFirewall } from './index.js'
export type { FirewallSnapshot, FirewallHelperOptions, SiteFirewallDecision } from './index.js'

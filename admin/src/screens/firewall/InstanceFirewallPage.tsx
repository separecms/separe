// WS-W (TES-267): instance firewall (instance admins): rules for every request this server receives.
// 0.17: a tab of the Server admin area (/instance/firewall).
import { FirewallPanel } from './FirewallPanel'

export function InstanceFirewallPanel() {
  return (
    <FirewallPanel scope="instance" base="/v1/instance/firewall" defaultPath="/v1/auth/login" helpTo="/help/self-hosting/firewall"
      intro="Rules for every request this server receives: sign-in, MCP and all projects. Projects add their own rules on top. Instance admins are never blocked; in an emergency, run separe-server instance off firewall on the server." />
  )
}

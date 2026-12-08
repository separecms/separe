// WS-W (TES-266): the project firewall: Settings › Firewall (0.32; it was a tab of Settings › Traffic).
import { useProject } from '@/lib/project'
import { FirewallPanel } from './FirewallPanel'

export function FirewallSettings() {
  const p = useProject()
  return (
    <FirewallPanel scope="project" base={`/v1/projects/${p.pid}/firewall`} defaultPath={`/p/${p.pid}/v1/data/query/${p.project.settings.defaultDataset}`}
      helpTo={p.to('help', 'self-hosting', 'firewall')}
      intro="Bot protection for this project: block AI crawlers and scrapers, rate limit anonymous traffic, ban abusive addresses. The same rules can run on your website through the Next.js helper." />
  )
}

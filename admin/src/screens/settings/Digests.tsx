// TES-819: Settings › Digests: the project's digests of the digests module (project admins). settings/digests/<id>
// opens one in the editor. Agents use the digest tools (scope project) on the same routes.
import { useParams } from 'react-router'
import { useProject } from '@/lib/project'
import { DigestsSettings } from '@/components/digests/DigestsSettings'

export function DigestsProjectSettings() {
  const p = useProject()
  const { sub } = useParams()
  return (
    <DigestsSettings base={`/v1/projects/${encodeURIComponent(p.pid)}`} level="project" openId={sub} pagePath={p.to('settings', 'digests')} project={{ id: p.pid, dataset: p.ds }}
      description="Scheduled emails with what happened in this project, for the people and roles you choose or for members who subscribe. Each recipient sees only what they may read." />
  )
}

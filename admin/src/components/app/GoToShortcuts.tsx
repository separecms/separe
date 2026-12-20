// TES-786: G then a letter goes to a screen of the project (G C Content, G M Media, …), for the screens this person may
// open (the sidebar's rules, lib/nav.ts). Mounted by the project layout; the keys are in lib/shortcuts.ts.
import { useNavigate } from 'react-router'
import { useShortcut } from '@/lib/hooks'
import { useProject } from '@/lib/project'
import { allTools, visibleSettings } from '@/lib/nav'
import { tasksTo } from '@/lib/inbox'
import type { ShortcutId } from '@/lib/shortcuts'

const GO: [ShortcutId, string][] = [['go.dashboard', 'dashboard'], ['go.content', 'content'], ['go.media', 'media'], ['go.releases', 'releases'], ['go.inbox', 'inbox']]

export function GoToShortcuts() {
  const p = useProject()
  const navigate = useNavigate()
  const tools = new Set(allTools(p).map((t) => t.id))
  return (
    <>
      {GO.map(([id, tool]) => <GoTo key={id} id={id} to={p.to(tool)} on={tool === 'inbox' || tools.has(tool)} navigate={navigate} />)}
      <GoTo id="go.tasks" to={tasksTo(p.to)} on navigate={navigate} />{/* TES-879: All tasks is a tab of the Inbox */}
      <GoTo id="go.settings" to={p.to('settings')} on={visibleSettings(p).length > 0} navigate={navigate} />
    </>
  )
}

function GoTo({ id, to, on, navigate }: { id: ShortcutId; to: string; on: boolean; navigate: (to: string) => void }) {
  useShortcut(id, (e) => { e.preventDefault(); navigate(to) }, on)
  return null
}

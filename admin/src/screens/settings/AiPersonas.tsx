// TES-777: Settings › AI › Personas: how the project's assistant answers (src/ai/personas.ts). Every member reads the
// list; project admins switch personas on and off, set the default and create the project's own.
import { useProject } from '@/lib/project'
import { PersonasView } from '@/components/ai/personas/PersonasView'
import { ReadOnlyNotice, SettingsHeader } from './shared'

export function AiPersonas() {
  const p = useProject()
  return (
    <div className="space-y-6">
      <SettingsHeader title="Personas" description="How the assistant answers: Separe, Short, Detailed, Technical and your own. People pick one in the chat; a persona never changes what the assistant may do." />
      <ReadOnlyNotice />
      <PersonasView scope={{ kind: 'project', pid: p.pid }} canWrite={p.can('admin')} instructionsTo={p.to('settings', 'ai', 'instructions')} />
    </div>
  )
}

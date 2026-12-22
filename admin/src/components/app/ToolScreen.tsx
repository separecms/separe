// TES-882: the one guard of the project's tools. Every route of a tool (lib/tools.ts) renders inside it: the sidebar and
// ⌘K leave out what the person may not open, and someone who reaches it by its address (a link, a bookmark) reads why:
// the tool's module is off, or their role cannot open it.
import type { ReactNode } from 'react'
import { useProject } from '@/lib/project'
import { refusal } from '@/lib/nav-tree'
import type { ProjectTool } from '@/lib/tools'
import { ModuleOff } from './ModuleOff'
import { RoleOff } from './RoleOff'

export function ToolScreen({ tool, children }: { tool: ProjectTool; children: ReactNode }) {
  const why = refusal(tool, useProject())
  if (why === 'module') return <div className="h-full overflow-y-auto"><div className="mx-auto max-w-2xl px-4 py-12"><ModuleOff module={tool.module!} /></div></div>
  if (why) return <RoleOff title={tool.label} perm={tool.perm} note={tool.refusedNote} />
  return <>{children}</>
}

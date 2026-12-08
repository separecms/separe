// TES-472: what a project screen shows when the person's role may not open it and they reach it by its URL (a link, a
// bookmark, a typed address). The sidebar and ⌘K hide these screens (lib/nav.ts navAllowed); without this guard the
// page rendered for them anyway, with actions they cannot use (Schema's "Add document type" for a contributor) or an
// empty state that blamed the project (Submissions for a translator: "no forms yet").
import { Lock } from 'lucide-react'
import { useOptionalProject } from '@/lib/project'
import { PROJECT_NAV, navAllowed } from '@/lib/nav'
import { EmptyState, ScreenTitle } from './common'

/** The "your role cannot open X" state, with the permission that opens it. */
export function RoleOff({ title, perm, children }: { title: string; perm?: string; children?: React.ReactNode }) {
  return (
    <div className="h-full overflow-y-auto"><div className="mx-auto max-w-2xl px-4 py-12">
      <ScreenTitle>{title}</ScreenTitle>
      <EmptyState icon={Lock} title={`Your role cannot open ${title}`} variant="card">
        <span data-testid="role-off" data-screen={title}>
          {children ?? <>Ask a project owner or admin for a role with {perm ? <>the <code className="font-mono text-xs">{perm}</code> permission</> : 'access to it'}.</>}
        </span>
      </EmptyState>
    </div></div>
  )
}

/** A project route of a sidebar tool: the page when the role may open it, the "your role cannot open" state otherwise. */
export function RequireTool({ id, children }: { id: string; children: React.ReactNode }) {
  const p = useOptionalProject()
  const tool = PROJECT_NAV.find((t) => t.id === id)
  // Modules are RequireModule's part (the "is off" state); this guard checks the permission only.
  if (!p || !tool || navAllowed(p, { perm: tool.perm })) return <>{children}</>
  return <RoleOff title={tool.label} perm={tool.perm} />
}

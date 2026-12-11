// 0.17: what a page of an optional module shows when the module is off and someone opens it by its URL: a neutral
// empty state that says so, and the way to turn it on for those who can (never the raw 404 module_disabled error).
import { Link } from 'react-router'
import { Blocks } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { useOptionalProject } from '@/lib/project'
import { MODULE_TITLES } from '@/lib/modules'
import type { ModuleName } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { StatePanel } from './StateScreen'

export function ModuleOff({ module, className }: { module: ModuleName; className?: string }) {
  const { me } = useAuth()
  const p = useOptionalProject()
  const title = MODULE_TITLES[module]
  // Off for this project only (an override in settings.modules): a project admin turns it back on in Settings › Modules & plugins.
  const projectOff = !!p && p.moduleSource(module) === 'project'
  const org = !!p && p.moduleSource(module) === 'organization'
  const action = projectOff
    ? p!.can('admin') && <Button asChild size="sm"><Link to={`${p!.to('settings', 'plugins')}#modules`}>Turn on</Link></Button>
    : !org && me?.user.isInstanceAdmin && <Button asChild size="sm"><Link to="/instance/modules">Turn on</Link></Button>
  // TES-808: the state family's layout; the way back to the dashboard for everyone, Turn on (last) for those who can.
  return (
    <StatePanel icon={Blocks} title={`${title} is off`} className={className} data-state="module_off"
      actions={(p || action) ? <>{p && <Button asChild variant="outline" size="sm"><Link to={p.to('dashboard')}>Go to the dashboard</Link></Button>}{action}</> : undefined}
      description={<span data-testid="module-off" data-module={module}>
        {projectOff ? `${title} is a module of Separe, turned off for this project.${p!.can('admin') ? '' : ' A project admin can turn it on in Settings › Modules & plugins.'}`
          : org ? `${title} is a module of Separe, not available to this project's organization. An organization administrator chooses its modules.`
          : `${title} is a module of Separe, off on this server.${me?.user.isInstanceAdmin ? '' : ' An instance admin can turn it on in Server admin › Modules & plugins.'}`}
      </span>} />
  )
}

/** A project route of an optional module: the page while the module is on, the "is off" state otherwise. */
export function RequireModule({ module, children }: { module: ModuleName; children: React.ReactNode }) {
  const p = useOptionalProject()
  if (!p || p.moduleOn(module)) return <>{children}</>
  return <div className="h-full overflow-y-auto"><div className="mx-auto max-w-2xl px-4 py-12"><ModuleOff module={module} /></div></div>
}

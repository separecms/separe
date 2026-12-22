// 0.17: what a page of an optional module shows when the module is off and someone opens it by its URL: a neutral
// empty state that says so, and the way to turn it on for those who can (never the raw 404 module_disabled error).
import { Link } from 'react-router'
import { Blocks } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { useOptionalProject } from '@/lib/project'
import { useInstanceModules } from '@/lib/modules'
import type { ModuleName } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { StatePanel } from './StateScreen'

export function ModuleOff({ module, className }: { module: ModuleName; className?: string }) {
  const { me } = useAuth()
  const p = useOptionalProject()
  const modules = useInstanceModules()
  const title = modules.data?.modules.find((m) => m.name === module)?.title ?? 'This module'
  // Off for this project only (an override in settings.modules): a project admin turns it back on in Settings › Modules & plugins.
  const projectOff = !!p && p.moduleSource(module) === 'project'
  const org = !!p && p.moduleSource(module) === 'organization'
  const action = projectOff
    ? p!.can('admin') && <Button asChild size="sm"><Link to={`${p!.to('settings', 'plugins')}#modules`}>Turn on</Link></Button>
    : !org && me?.user.isInstanceAdmin && <Button asChild size="sm"><Link to="/instance/modules">Turn on</Link></Button>
  if (modules.isLoading) return null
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

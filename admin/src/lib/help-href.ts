// Help about the open screen (TES-862): inside a project, the project's Help at the page for that screen (lib/tools.ts
// sectionHelp: the user manual's page where it has one); anywhere else, the Help home.
import { useLocation } from 'react-router'
import { docSlug } from './docs'
import { useOptionalProject } from './project'
import { sectionHelp } from './tools'

export function useHelpHref(): { href: string; active: boolean } {
  const project = useOptionalProject()
  const { pathname, search } = useLocation()
  if (!project) return { href: '/help', active: pathname === '/help' || pathname.startsWith('/help/') }
  const [section = '', ...rest] = pathname.split('/').slice(4) // /p/:pid/:ds/<section>/<rest>
  const page = section === 'help' ? '' : docSlug(sectionHelp(section, rest.join('/') + search))
  return { href: project.to('help') + (page && `/${page}`), active: section === 'help' }
}

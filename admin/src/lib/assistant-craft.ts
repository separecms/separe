// TES-1000: Craft's addresses, and whether it has a place here: the module's switch in this project, or on the server
// outside projects.
import { useInstanceModuleOn } from './modules'
import type { AssistantScope } from './assistant'
import { useOptionalProject } from './project'

/** Where Craft is, with a conversation or a new one. */
export const craftPath = (scope: AssistantScope, conversationId?: string | null) =>
  `${scope.kind === 'project' ? `/p/${encodeURIComponent(scope.pid)}/${encodeURIComponent(scope.ds)}` : ''}/craft${conversationId ? `/${encodeURIComponent(conversationId)}` : ''}`

/** Is this address Craft's, in a project or outside? (Known at once; the screen itself loads after it.) */
export const isCraftPath = (pathname: string) => /^(\/p\/[^/]+\/[^/]+)?\/craft(\/|$)/.test(pathname)

/** Is Craft on here? Whether this person may use it is the server's answer (the assistant's status). */
export function useCraftOn(scope: AssistantScope): boolean {
  const project = useOptionalProject()
  const instance = useInstanceModuleOn('craft')
  return scope.kind === 'project' ? !!project?.moduleOn('craft') : !!instance
}

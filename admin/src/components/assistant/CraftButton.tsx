// TES-1000: the way to Craft outside projects, beside Ask in the top bar (in a project it is a tool of the sidebar).
import { Hammer } from 'lucide-react'
import { Link, useLocation } from 'react-router'
import { Button } from '@/components/ui/button'
import { assistantShown, INSTANCE_SCOPE, useAssistantStatus } from '@/lib/assistant'
import { craftPath, isCraftPath, useCraftOn } from '@/lib/assistant-craft'

export function CraftButton() {
  const on = useCraftOn(INSTANCE_SCOPE)
  const status = useAssistantStatus(INSTANCE_SCOPE, on, 'craft')
  const active = isCraftPath(useLocation().pathname)
  if (!on || !assistantShown(status.data)) return null
  return (
    <Button asChild variant={active ? 'secondary' : 'ghost'} size="sm" className="hidden shrink-0 gap-1.5 px-2 lg:inline-flex" data-testid="craft-open-topbar">
      <Link to={craftPath(INSTANCE_SCOPE)} aria-current={active ? 'page' : undefined} title="Set up projects, organizations and this server in a conversation with the AI"><Hammer />Craft</Link>
    </Button>
  )
}

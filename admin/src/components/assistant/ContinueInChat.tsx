// TES-770: "Continue in chat" on an AI agent run and an automation run. It opens the assistant on a new conversation
// with the run as context (a removable chip): the assistant reads what the run did with the person's own access, so
// they can ask follow-ups or have it correct what the run wrote. Hidden while the assistant is not available here
// (the AI module off, AI not set up, or the person's role has no AI use).
import { MessagesSquare } from 'lucide-react'
import { openAssistant, useAssistantScope, useAssistantStatus, type AssistantRunRef } from '@/lib/assistant'
import { Button } from '@/components/ui/button'

export function ContinueInChatButton({ run }: { run: AssistantRunRef }) {
  const scope = useAssistantScope()
  const status = useAssistantStatus(scope, scope.kind === 'project')
  if (scope.kind !== 'project' || !status.data?.available) return null
  return (
    <Button variant="outline" size="sm" onClick={() => openAssistant({ run })} data-testid="run-continue-in-chat" title="Ask the assistant about this run: follow-up questions, or what to correct">
      <MessagesSquare />Continue in chat
    </Button>
  )
}

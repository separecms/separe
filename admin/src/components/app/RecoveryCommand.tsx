// The way back in, on the server: a command to copy and the same one for Docker (Sign-in methods, Allowed addresses).
import { Terminal } from 'lucide-react'
import { CopyButton } from './common'

export function RecoveryCommand({ command, testId }: { command: string; testId?: string }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2">
        <Terminal className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <code className="min-w-0 flex-1 font-mono text-xs break-all" data-testid={testId}>{command}</code>
        <CopyButton text={command} size="icon-sm" variant="ghost" label="Copy command" />
      </div>
      <p className="text-xs text-muted-foreground">Docker: <code className="font-mono break-all">docker compose exec separe {command}</code></p>
    </div>
  )
}

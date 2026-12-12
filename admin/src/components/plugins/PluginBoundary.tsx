// Error boundary around every piece of plugin UI: a crashing plugin shows a small notice, never a blank Studio.
// TES-809: the notice is the shared compact state (components/app/StateScreen.tsx): the plugin's name, where it crashed,
// Try again (draws it once more) and Details with Copy for its author.
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Puzzle, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { StatePanel } from '@/components/app/StateScreen'

interface Props { plugin: string; where: string; children: ReactNode; fallback?: ReactNode; compact?: boolean; /** What the fallback is (default: "the default input"). */ fallbackLabel?: string; /** 0.30: render nothing on a crash (header badges); the error is still logged. */ silent?: boolean }

export class PluginBoundary extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error(`[plugin:${this.props.plugin}] ${this.props.where} crashed`, error, info.componentStack) }
  render() {
    if (!this.state.error) return this.props.children
    if (this.props.silent) return null
    if (this.props.fallback !== undefined) return (
      <div className="space-y-1.5">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="plugin-fallback"><Puzzle className="size-3.5 text-destructive" aria-hidden />Plugin “{this.props.plugin}” failed; showing {this.props.fallbackLabel ?? 'the default input'}.</p>
        {this.props.fallback}
      </div>
    )
    const { plugin, where, compact } = this.props
    return (
      <StatePanel size="compact" framed={!compact} role="alert" data-testid="plugin-crash" data-state="crash" icon={Puzzle} tone="danger"
        title={`The “${plugin}” plugin stopped working`}
        description={compact ? undefined : `It crashed in ${where}. The rest of the Studio keeps working; copy the details for the plugin's author.`}
        actions={<Button type="button" size="xs" variant="outline" onClick={() => this.setState({ error: null })}><RotateCw aria-hidden />Try again</Button>}
        details={this.state.error} />
    )
  }
}

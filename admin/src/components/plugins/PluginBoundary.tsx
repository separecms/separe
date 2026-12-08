// Error boundary around every piece of plugin UI: a crashing plugin shows a small notice, never a blank Studio.
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Puzzle } from 'lucide-react'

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
        <p className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400"><Puzzle className="size-3.5" />Plugin “{this.props.plugin}” failed; showing {this.props.fallbackLabel ?? 'the default input'}.</p>
        {this.props.fallback}
      </div>
    )
    return (
      <div role="alert" className={this.props.compact ? 'text-xs text-destructive' : 'rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm'}>
        <div className="flex items-center gap-2 font-medium text-destructive"><Puzzle className="size-4" />Plugin “{this.props.plugin}” crashed in {this.props.where}</div>
        {!this.props.compact && <p className="mt-1 font-mono text-xs break-all text-muted-foreground">{this.state.error.message}</p>}
      </div>
    )
  }
}

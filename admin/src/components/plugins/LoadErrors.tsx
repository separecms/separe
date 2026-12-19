// 0.18 (TES-323): plugins that failed to load on the server (a bad module, an incompatible API version, an invalid
// manifest): Server admin › Modules & plugins and Settings › Modules & plugins (project admins) show them with the code, message and hint.
// TES-809: in the shared state design: a quiet card, red only on the icon, the code muted, and Details with Copy per plugin.
import { Puzzle } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { PluginLoadError } from '@/lib/plugins'
import { ErrorDetails, StateIcon } from '@/components/app/StateScreen'
import { TimeAgo } from '@/components/app/TimeAgo'

/** 0.21: absolute file paths are not shown (the server log has them). */
const isPath = (s: string) => /^(\/|[A-Za-z]:\\|file:)/.test(s)

/** Absolute paths in a message shortened to their last two segments. */
export const shortPaths = (s: string) => s.replace(/(?<![:\w/.])\/(?:[\w.@+-]+\/)+[\w.@+-]+/g, (m) => `…/${m.split('/').slice(-2).join('/')}`)

/** Plugins that failed to load: the documented "load errors appear in Server admin" (code, message, what to do). */
export function LoadErrors({ errors, className }: { errors: PluginLoadError[]; className?: string }) {
  return (
    <section role="alert" aria-labelledby="plugin-load-errors" className={cn('rounded-xl border bg-card', className)} data-testid="plugin-load-errors">
      <div className="flex items-start gap-3 px-4 pt-3 pb-3">
        <StateIcon icon={Puzzle} tone="danger" size="compact" />
        <div className="min-w-0 pt-0.5">
          <h2 id="plugin-load-errors" className="text-sm font-semibold">{errors.length === 1 ? 'A plugin failed to load' : `${errors.length} plugins failed to load`}</h2>
          <p className="text-sm text-muted-foreground">The rest of the server keeps working. Each plugin below says what to do.</p>
        </div>
      </div>
      <ul className="divide-y border-t">
        {errors.map((e, i) => (
          <li key={`${e.source}-${i}`} className="space-y-1 px-4 py-3 text-sm" data-testid="plugin-load-error" data-code={e.code}>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="font-medium">{e.name ?? (isPath(e.source) ? e.source.split(/[\\/]/).slice(-2).join('/') : e.source)}</span>
              {e.name && e.name !== e.source && !isPath(e.source) && <span className="font-mono text-xs break-all text-muted-foreground">{e.source}</span>}
              <code className="font-mono text-xs text-muted-foreground">{e.code}</code>
              {e.at && <TimeAgo date={e.at} className="text-xs text-muted-foreground" />}
            </div>
            <p className="font-mono text-xs break-words">{shortPaths(e.message)}</p>
            {e.hint && <p className="text-muted-foreground">{shortPaths(e.hint)}</p>}
            <ErrorDetails error={{ code: e.code, message: shortPaths(e.message) }} align="start" className="-ml-2" />
          </li>
        ))}
      </ul>
    </section>
  )
}

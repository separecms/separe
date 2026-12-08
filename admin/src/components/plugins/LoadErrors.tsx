// 0.18 (TES-323): plugins that failed to load on the server (a bad module, an incompatible API version, an invalid
// manifest): Server admin › Modules & plugins and Settings › Modules & plugins (project admins) show them with the code, message and hint.
import { XCircle } from 'lucide-react'
import { ago } from '@/lib/time'
import { cn } from '@/lib/utils'
import type { PluginLoadError } from '@/lib/plugins'
import { Badge } from '@/components/ui/badge'

/** 0.21: absolute file paths are not shown (the server log has them). */
const isPath = (s: string) => /^(\/|[A-Za-z]:\\|file:)/.test(s)

/** Absolute paths in a message shortened to their last two segments. */
export const shortPaths = (s: string) => s.replace(/(?<![:\w/.])\/(?:[\w.@+-]+\/)+[\w.@+-]+/g, (m) => `…/${m.split('/').slice(-2).join('/')}`)

/** Plugins that failed to load: the documented "load errors appear in Server admin" (code, message, what to do). */
export function LoadErrors({ errors, className }: { errors: PluginLoadError[]; className?: string }) {
  return (
    <section role="alert" aria-labelledby="plugin-load-errors" className={cn('rounded-xl border border-destructive/30 bg-destructive/5', className)} data-testid="plugin-load-errors">
      <h2 id="plugin-load-errors" className="flex items-center gap-2 px-4 pt-3 text-sm font-semibold text-destructive"><XCircle className="size-4" aria-hidden />{errors.length === 1 ? 'A plugin failed to load' : `${errors.length} plugins failed to load`}</h2>
      <ul className="divide-y divide-destructive/15">
        {errors.map((e, i) => (
          <li key={`${e.source}-${i}`} className="space-y-1 px-4 py-3 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="font-medium">{e.name ?? (isPath(e.source) ? e.source.split(/[\\/]/).slice(-2).join('/') : e.source)}</span>
              {e.name && e.name !== e.source && !isPath(e.source) && <span className="font-mono text-xs break-all text-muted-foreground">{e.source}</span>}
              <Badge variant="outline" className="h-5 border-destructive/30 px-1.5 font-mono text-[10px] font-normal text-destructive">{e.code}</Badge>
              {e.at && <time dateTime={e.at} className="text-xs text-muted-foreground">{ago(e.at)}</time>}
            </div>
            <p className="font-mono text-xs break-words">{shortPaths(e.message)}</p>
            {e.hint && <p className="text-muted-foreground">{shortPaths(e.hint)}</p>}
          </li>
        ))}
      </ul>
    </section>
  )
}

// TES-281: the step palette: every registered step type grouped like the canvas colours them, searchable, with the
// description from GET …/automations/step-types and its side-effect class. Plugin steps (plugin:<plugin>/<step>, 0.10)
// are grouped under their plugin's title (from the step meta, else the project's plugin list).
import { useQuery } from '@tanstack/react-query'
import { Globe, FilePen } from 'lucide-react'
import { useProject } from '@/lib/project'
import { pluginOf, type PluginStepMeta, type StepTypeMeta } from '@/lib/automations'
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { cn } from '@/lib/utils'
import { GROUPS, stepIcon } from './meta'

export function StepPalette({ open, onOpenChange, stepTypes, onPick, context }: {
  open: boolean; onOpenChange: (o: boolean) => void; stepTypes: StepTypeMeta[]; onPick: (type: string) => void; context?: string
}) {
  const p = useProject()
  const pluginSteps = stepTypes.filter((t) => pluginOf(t))
  const plugins = useQuery({ queryKey: ['plugins', p.pid, 'titles'], enabled: open && pluginSteps.some((t) => !pluginOf(t)?.title), staleTime: 300_000, retry: false,
    queryFn: () => p.papi.get<{ plugins: { name: string; title?: string }[] }>('/plugins').then((r) => new Map(r.plugins.map((x) => [x.name, x.title ?? x.name]))) })
  const byPlugin = new Map<string, { title: string; items: StepTypeMeta[] }>()
  for (const t of pluginSteps) {
    const pl = pluginOf(t as PluginStepMeta)!
    const entry = byPlugin.get(pl.name) ?? { title: pl.title ?? plugins.data?.get(pl.name) ?? pl.name, items: [] }
    entry.items.push(t)
    byPlugin.set(pl.name, entry)
  }
  const plugin = GROUPS.find((g) => g.id === 'plugin')!
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Add a step" description={context ?? 'Pick a step type'} className="sm:max-w-xl">
      <Command>
      <CommandInput placeholder="Search steps: email, patch, classify…" />
      <CommandList className="max-h-[min(60svh,28rem)]">
        <CommandEmpty>No step type matches.</CommandEmpty>
        {[
          ...GROUPS.map((g) => ({ key: g.id, heading: g.label, g, items: stepTypes.filter((t) => t.group === g.id && !pluginOf(t)) })),
          ...[...byPlugin.entries()].sort((a, b) => a[1].title.localeCompare(b[1].title)).map(([name, e]) => ({ key: `plugin:${name}`, heading: e.title, g: plugin, items: e.items })),
        ].map(({ key, heading, g, items }) => {
          if (!items.length) return null
          return (
            <CommandGroup key={key} heading={heading} data-palette-group={key}>
              {items.map((t) => {
                const Icon = stepIcon(t.type, t.group)
                const tg = GROUPS.find((x) => x.id === t.group) ?? g
                return (
                  <CommandItem key={t.type} value={`${t.title} ${t.type} ${heading} ${t.description}`} onSelect={() => { onOpenChange(false); onPick(t.type) }} className="items-start gap-3 py-2" data-step-type={t.type}>
                    <span className={cn('mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md', tg.cls)}><Icon className="size-4" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2"><span className="font-medium">{t.title}</span><span className="font-mono text-[11px] text-muted-foreground">{t.type}</span></span>
                      <span className="line-clamp-2 text-xs text-muted-foreground">{t.description}</span>
                    </span>
                    {t.sideEffect !== 'none' && (
                      <span className={cn('mt-1 shrink-0', t.sideEffect === 'external' ? 'text-rose-600 dark:text-rose-400' : 'text-sky-600 dark:text-sky-400')} title={t.sideEffect === 'external' ? 'Calls an external service' : 'Changes content'}>
                        {t.sideEffect === 'external' ? <Globe className="size-3.5" aria-label="Calls an external service" /> : <FilePen className="size-3.5" aria-label="Changes content" />}
                      </span>
                    )}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          )
        })}
      </CommandList>
      </Command>
    </CommandDialog>
  )
}

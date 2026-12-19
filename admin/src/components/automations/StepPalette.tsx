// TES-281: the step palette: every registered step type, searchable. TES-857: grouped by what a person wants to do (tell
// people, work with content, decide and wait, AI, connect other apps, advanced), each with its one-line summary. Plugin
// steps (plugin:<plugin>/<step>, 0.10) are grouped under their plugin's title (from the step meta, else the project's
// plugin list).
import { useQuery } from '@tanstack/react-query'
import { Globe, FilePen } from 'lucide-react'
import { useProject } from '@/lib/project'
import { pluginOf, type PluginStepMeta, type StepTypeMeta } from '@/lib/automations'
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { cn } from '@/lib/utils'
import { GROUPS, STEP_CATEGORIES, stepIcon } from './meta'
import { stepSummary } from './form-hints'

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
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Add a step" description={context ?? 'Pick a step type'} className="sm:max-w-2xl">
      <Command>
      <CommandInput placeholder="What should happen? Email, publish, wait, translate…" />
      <CommandList className="max-h-[min(70svh,36rem)]">
        <CommandEmpty>No step matches.</CommandEmpty>
        {[
          ...STEP_CATEGORIES.map((c) => ({ key: c.id, heading: c.label, g: GROUPS[0], items: stepTypes.filter((t) => (t.category ?? 'advanced') === c.id && !pluginOf(t)) })),
          ...[...byPlugin.entries()].sort((a, b) => a[1].title.localeCompare(b[1].title)).map(([name, e]) => ({ key: `plugin:${name}`, heading: e.title, g: plugin, items: e.items })),
        ].map(({ key, heading, g, items }) => {
          if (!items.length) return null
          return (
            <CommandGroup key={key} heading={heading} data-palette-group={key}>
              {items.map((t) => {
                const Icon = stepIcon(t.type, t.group)
                const tg = GROUPS.find((x) => x.id === t.group) ?? g
                return (
                  <CommandItem key={t.type} value={`${t.title} ${heading} ${stepSummary(t) ?? ''} ${t.type}`} onSelect={() => { onOpenChange(false); onPick(t.type) }} className="items-start gap-3 py-2" data-step-type={t.type}>
                    <span className={cn('mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md', tg.cls)}><Icon className="size-4" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{t.title}</span>
                      <span className="line-clamp-2 text-xs text-muted-foreground">{stepSummary(t) ?? t.description}</span>
                    </span>
                    {t.sideEffect !== 'none' && (
                      <span className={cn('mt-1 shrink-0', t.sideEffect === 'external' ? 'text-rose-600 dark:text-rose-400' : 'text-sky-600 dark:text-sky-400')} title={t.sideEffect === 'external' ? 'Reaches people or other services' : 'Changes content'}>
                        {t.sideEffect === 'external' ? <Globe className="size-3.5" aria-label="Reaches people or other services" /> : <FilePen className="size-3.5" aria-label="Changes content" />}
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

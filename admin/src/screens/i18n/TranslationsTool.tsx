// 0.17: one Translations tool (it was three sidebar entries and a hidden page). TES-641: one row of tabs: Status (the
// per-type matrix), Jobs, Review and Glossary (the translation workflow, shown while the translation module is on) and
// Dictionary (the website's UI strings). The sidebar shows the tool when the project has more than one language.
// Paths: translations/status/<type>, translations/jobs[/<id>], translations/review, translations/glossary,
// translations/dictionary[/<key>].
import { Navigate, useNavigate, useParams } from 'react-router'
import { BookA, BookOpenCheck, BookType, Grid3x3, ListChecks, type LucideIcon } from 'lucide-react'
import { useProject } from '@/lib/project'
import { documentTypes } from '@/lib/schema'
import { isDocI18n } from '@/lib/sites'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { TranslationsPage } from './TranslationsPage'
import { DictionaryKeyPage, DictionaryPage } from './DictionaryPage'
import { TranslationHub, useTranslationOverview, type WorkflowTab } from '@/screens/translation/TranslationHub'
import { JobPage } from '@/screens/translation/JobPage'
import { ModuleOff } from '@/components/app/ModuleOff'

type Tab = 'status' | WorkflowTab | 'dictionary'
const WORKFLOW = new Set<string>(['jobs', 'review', 'glossary'])

export function TranslationsTool() {
  const p = useProject()
  const { tab, type } = useParams()
  const navigate = useNavigate()
  const workflow = p.moduleOn('translation')
  const overview = useTranslationOverview(workflow)
  const review = overview.data?.review ?? 0
  const tabs: { id: Tab; label: string; icon: LucideIcon; count?: number }[] = [
    { id: 'status', label: 'Status', icon: Grid3x3 },
    ...(workflow ? [
      { id: 'jobs' as const, label: 'Jobs', icon: ListChecks },
      { id: 'review' as const, label: 'Review', icon: BookOpenCheck, count: review },
      { id: 'glossary' as const, label: 'Glossary', icon: BookType },
    ] : []),
    { id: 'dictionary', label: 'Dictionary', icon: BookA },
  ]
  const docI18n = documentTypes(p.schema).some((t) => isDocI18n(t))
  const fallback: Tab = docI18n ? 'status' : workflow ? 'jobs' : 'dictionary'
  const current = tabs.find((t) => t.id === tab)
  if (tab === 'jobs' && type && workflow) return <JobPage key={type} id={type} />
  if (tab === 'dictionary' && type) return <DictionaryKeyPage key={type} name={type} /> // 0.55: a key's page (…/~new adds one)
  if (tab && WORKFLOW.has(tab) && !workflow) return <div className="h-full overflow-y-auto"><div className="mx-auto max-w-2xl px-4 py-12"><ModuleOff module="translation" /></div></div>
  if (!current) return <Navigate to={p.to('translations', fallback)} replace />
  return (
    <div className="flex h-full flex-col" data-testid="translations-tool">
      <div className="shrink-0 overflow-x-auto overflow-y-hidden px-4 pt-2 [scrollbar-width:none] sm:px-6">
        <Tabs value={current.id} onValueChange={(v) => navigate(p.to('translations', v))}>
          <TabsList aria-label="Translations">
            {tabs.map((t) => (
              <TabsTrigger key={t.id} value={t.id} className="gap-1.5" data-testid={`translations-tab-${t.id}`}>
                <t.icon className="size-4" />{t.label}
                {!!t.count && <Badge variant="secondary" className="h-4 min-w-4 px-1 text-[10px] tabular-nums" aria-label={`${t.count} waiting`}>{t.count}</Badge>}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      <div className="min-h-0 flex-1">
        {current.id === 'status' ? <TranslationsPage /> : current.id === 'dictionary' ? <DictionaryPage /> : <TranslationHub key={current.id} tab={current.id} />}
      </div>
    </div>
  )
}

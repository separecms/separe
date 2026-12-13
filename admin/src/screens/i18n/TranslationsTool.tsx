// 0.17: one Translations tool (it was three sidebar entries and a hidden page). TES-641: one row of tabs: Status (the
// per-type matrix), Jobs, Review and Glossary (the translation workflow, shown while the translation module is on) and
// Dictionary (the website's UI strings), then Settings for admins (TES-824). The sidebar shows the tool when the project has more than one language.
// Paths: translations/status/<type>, translations/jobs[/<id>], translations/review, translations/glossary,
// translations/dictionary[/<key>].
import { Navigate, useNavigate, useParams } from 'react-router'
import { BookA, BookOpenCheck, BookType, Grid3x3, ListChecks } from 'lucide-react'
import { useProject } from '@/lib/project'
import { documentTypes } from '@/lib/schema'
import { isDocI18n } from '@/lib/sites'
import { PageTabs, SETTINGS_TAB, type PageTab } from '@/components/app/PageTabs' // TES-824
import { HeadingLevel, PAGE_WIDTH, PageHeader } from '@/components/app/layout'
import { cn } from '@/lib/utils'
import { TranslationSettings } from '@/screens/translation/dialogs'
import { TranslationsPage } from './TranslationsPage'
import { DictionaryKeyPage, DictionaryPage } from './DictionaryPage'
import { TranslationHub, useTranslationOverview, type WorkflowTab } from '@/screens/translation/TranslationHub'
import { JobPage } from '@/screens/translation/JobPage'
import { ModuleOff } from '@/components/app/ModuleOff'

type Tab = 'status' | WorkflowTab | 'dictionary' | 'settings'
const WORKFLOW = new Set<string>(['jobs', 'review', 'glossary', 'settings'])

export function TranslationsTool() {
  const p = useProject()
  const { tab, type } = useParams()
  const navigate = useNavigate()
  const workflow = p.moduleOn('translation')
  const overview = useTranslationOverview(workflow)
  const review = overview.data?.review ?? 0
  const tabs: PageTab<Tab>[] = [
    { id: 'status', label: 'Status', icon: Grid3x3 },
    ...(workflow ? [
      { id: 'jobs' as const, label: 'Jobs', icon: ListChecks },
      { id: 'review' as const, label: 'Review', icon: BookOpenCheck, count: review },
      { id: 'glossary' as const, label: 'Glossary', icon: BookType },
    ] : []),
    { id: 'dictionary', label: 'Dictionary', icon: BookA },
    ...(workflow && p.can('admin') ? [SETTINGS_TAB] : []), // TES-824: Settings is the last tab of a module page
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
      {/* TES-824: the module page pattern: the title above the tabs; each tab's own header is a second-level heading. */}
      <div className={cn('mx-auto w-full shrink-0 space-y-4 px-4 pt-6 sm:px-6 sm:pt-8', PAGE_WIDTH)}>{/* the column of the tabs' pages */}
        <PageHeader title="Translations" description="Which documents exist in each language, translation jobs and their review, the glossary, and the website's UI strings." />
        <PageTabs label="Translations" testIdPrefix="translations-tab-" tabs={tabs} value={current.id} onChange={(v) => navigate(p.to('translations', v))} />
      </div>
      <div className="min-h-0 flex-1">
        <HeadingLevel.Provider value={2}>
          {current.id === 'status' ? <TranslationsPage /> : current.id === 'dictionary' ? <DictionaryPage /> : current.id === 'settings' ? <TranslationSettings /> : <TranslationHub key={current.id} tab={current.id} />}
        </HeadingLevel.Provider>
      </div>
    </div>
  )
}

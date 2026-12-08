// WS-T (TES-246): the translation workflow (the optional translation module): bulk jobs, the review queue and the
// glossary, with provider settings. TES-641: Jobs, Review and Glossary are tabs of the Translations tool itself
// (translations/jobs, translations/review, translations/glossary); this renders one of them with its header and actions.
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Settings2, Sparkles } from 'lucide-react'
import { useProject } from '@/lib/project'
import { trKeys, translationApi } from '@/lib/translation'
import { Button } from '@/components/ui/button'
import { Page, PageHeader } from '@/components/app/common'
import { JobsTab } from './JobsTab'
import { ReviewTab } from './ReviewTab'
import { GlossaryTab } from './GlossaryTab'
import { NewJobDialog, SettingsDialog } from './dialogs'

export type WorkflowTab = 'jobs' | 'review' | 'glossary'

const HEADER: Record<WorkflowTab, { title: string; description: string }> = {
  jobs: { title: 'Translation jobs', description: 'Translate many documents at once with the server\'s AI or an agent. Every result waits for review before it goes live.' },
  review: { title: 'Review', description: 'Translated documents waiting for a person: accept them into the target language, or reject them.' },
  glossary: { title: 'Glossary', description: 'Terms that every translation keeps the same, or never translates.' },
}

/** The project's translation overview (jobs, review count); the tab strip reads it for the Review badge. */
export function useTranslationOverview(enabled = true) {
  const p = useProject()
  const tr = useMemo(() => translationApi(p.papi, p.ds), [p.papi, p.ds])
  return useQuery({ queryKey: trKeys.overview(p.pid, p.ds), queryFn: () => tr.overview(), enabled })
}

export function TranslationHub({ tab }: { tab: WorkflowTab }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const overview = useTranslationOverview()
  const [dialog, setDialog] = useState<'job' | 'settings' | 'term' | null>(null)
  const canWrite = p.can('content:write')
  const refresh = () => qc.invalidateQueries({ queryKey: trKeys.all(p.pid) })

  const actions = (
    <>
      {p.can('admin') && <Button variant="ghost" size="icon-sm" onClick={() => setDialog('settings')} aria-label="Translation settings" title="Translation settings" data-testid="translation-settings"><Settings2 /></Button>}
      {canWrite && tab !== 'glossary' && <Button size="sm" onClick={() => setDialog('job')} disabled={!overview.data?.types.length} data-testid="new-job"><Sparkles />Translate</Button>}
      {canWrite && tab === 'glossary' && <Button size="sm" onClick={() => setDialog('term')}><Plus />Add term</Button>}{/* the page's primary action in the header, as on the other tabs */}
    </>
  )

  return (
    <Page className="space-y-5" data-testid="translation-hub" data-tab={tab}>
      <PageHeader title={HEADER[tab].title} description={HEADER[tab].description} actions={actions} />
      {tab === 'jobs' ? <JobsTab overview={overview} onNew={canWrite ? () => setDialog('job') : undefined} />
        : tab === 'review' ? <ReviewTab onChange={refresh} />
        : <GlossaryTab adding={dialog === 'term'} onAddingChange={(o) => setDialog(o ? 'term' : null)} />}
      <NewJobDialog open={dialog === 'job'} onOpenChange={(o) => setDialog(o ? 'job' : null)} overview={overview.data} onStarted={(id) => { refresh(); navigate(p.to('translations', 'jobs', id)) }} />
      <SettingsDialog open={dialog === 'settings'} onOpenChange={(o) => setDialog(o ? 'settings' : null)} />
    </Page>
  )
}

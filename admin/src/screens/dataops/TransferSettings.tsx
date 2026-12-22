// Settings → Export / Import: download .tar.gz exports; TES-622: the import is the one import dialog (ItemsDialogs).
import { useMemo, useState } from 'react'
import { useSearchParams } from '@/lib/search-params'
import { AlertTriangle, Download, Upload } from 'lucide-react'
import { useProject } from '@/lib/project'
import { dataopsApi } from '@/lib/dataops'
import { openItemsImport } from '@/components/items/store'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ReadOnlyNotice, SettingRow, SettingsHeader } from '@/screens/settings/shared'

export function TransferSettings() {
  const p = useProject()
  const d = useMemo(() => dataopsApi(p.papi), [p.papi])
  const admin = p.can('admin')
  // ?dataset=<name> (from a dataset's detail page or row menu) preselects the dataset to export.
  const [params] = useSearchParams()
  const pre = params.get('dataset')
  const [scope, setScope] = useState<string>(pre && p.datasets.some((x) => x.name === pre) ? pre : p.ds)
  const [assets, setAssets] = useState(true)
  const [drafts, setDrafts] = useState(true)
  const [withComments, setWithComments] = useState(false) // feat/comment-attachments: off by default (private)
  const commentsModule = p.moduleOn('workspace.comments')
  const href = d.exportUrl({ dataset: scope === '__project' ? undefined : scope, assets, drafts, comments: commentsModule && withComments })
  return (
    <div className="space-y-6">
      <SettingsHeader title="Export / Import" description={<>Move content between projects and servers as <code className="text-xs">.tar.gz</code> archives (NDJSON + assets + schema). Exports from <code className="text-xs">sanity dataset export</code> import directly.</>} />
      <ReadOnlyNotice />
      <section aria-labelledby="exp-h" className="rounded-xl border px-5">
        <h2 id="exp-h" className="sr-only">Export</h2>
        <SettingRow label="Export" description="A dataset export needs read access; a whole-project export (all datasets and settings) needs admin. Secrets are never included.">
          <div className="space-y-4">
            <Select value={scope} onValueChange={setScope}><SelectTrigger className="w-full" aria-label="What to export"><SelectValue /></SelectTrigger>
              <SelectContent>{p.datasets.map((x) => <SelectItem key={x.id} value={x.name}>Dataset “{x.name}”</SelectItem>)}{admin && <SelectItem value="__project">Whole project (all datasets)</SelectItem>}</SelectContent></Select>
            <div className="flex flex-wrap gap-6">
              <label className="flex items-center gap-2 text-sm"><Switch checked={assets} onCheckedChange={setAssets} />Asset files</label>
              <label className="flex items-center gap-2 text-sm"><Switch checked={drafts} onCheckedChange={setDrafts} />Drafts</label>
              {commentsModule && <label className="flex items-center gap-2 text-sm"><Switch checked={withComments} onCheckedChange={setWithComments} data-testid="export-comments" />Comments</label>}
            </div>
            {commentsModule && withComments && (
              <p className="flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2.5 py-2 text-xs text-amber-800 dark:text-amber-300" role="note" data-testid="export-comments-warning">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />Comments are private: the archive holds their text, files and the names of the people who wrote them. Share it only with people who may read them.
              </p>
            )}
            <Button asChild><a href={href} download><Download />Download export</a></Button>
          </div>
        </SettingRow>
      </section>
      {p.can('content:write') && (
        <section aria-labelledby="imp-h" className="rounded-xl border px-5">
          <h2 id="imp-h" className="sr-only">Import</h2>
          <SettingRow label="Import" description={<>Separe exports (.tar.gz), Sanity exports or NDJSON into the {p.ds} dataset, through the write pipeline. You see a plan first; nothing is written until you confirm.{admin ? ' As an admin you can also apply the archive\'s schema and settings.' : ''}</>}>
            <Button variant="outline" onClick={openItemsImport} data-testid="transfer-import"><Upload />Import an archive…</Button>
          </SettingRow>
        </section>
      )}
    </div>
  )
}


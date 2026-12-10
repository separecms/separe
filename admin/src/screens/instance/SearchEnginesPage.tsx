// TES-765: Server admin › Search engines, for instance admins. The administration (the Studio, the APIs, MCP, OAuth,
// sign-in) is never indexed: always X-Robots-Tag: noindex, nofollow and disallowed in robots.txt. Public images, thumbs
// and share cards may be indexed (one switch hides them too); public files are crawlable but never indexed. Agents
// use get_settings / update_settings (scope instance, section searchEngines); GET/PATCH /v1/instance/search-engines.
import { useEffect, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { EyeOff, FileText, Image, Loader2, Lock } from 'lucide-react'
import { toast } from 'sonner'
import { api, describeError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ErrorState } from '@/components/app/common'
import { PageHeader, SectionCard } from '@/components/app/layout'

interface PathKind { prefixes: string[]; header: string | null; crawlable: boolean }
interface SearchEnginesView {
  settings: { hideMedia: boolean }
  default: { hideMedia: boolean }
  source: 'stored' | 'default' | 'preview'
  paths: { administration: PathKind; media: PathKind; files: PathKind }
  robotsTxt: string
}
const KEY = ['instance-search-engines'] as const

function PathRow({ icon: Icon, title, kind, indexed, testid }: { icon: typeof Lock; title: string; kind: PathKind; indexed: boolean; testid: string }) {
  return (
    <li className="flex items-start gap-3 py-3 first:pt-0 last:pb-0" data-testid={testid}>
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">{title}</span>
          <Badge variant={indexed ? 'default' : 'secondary'}>{indexed ? 'May be indexed' : 'Not indexed'}</Badge>
          {kind.crawlable && <Badge variant="outline">Crawlable</Badge>}
        </div>
        <p className="break-words font-mono text-xs text-muted-foreground">{kind.prefixes.join('  ')}</p>
      </div>
    </li>
  )
}

export function SearchEnginesPanel() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: KEY, queryFn: () => api<SearchEnginesView>('/v1/instance/search-engines') })
  const v = q.data
  const [hideMedia, setHideMedia] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  useEffect(() => { if (v) setHideMedia(v.settings.hideMedia) }, [v])
  const changed = !!v && hideMedia !== v.settings.hideMedia

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      const r = await api<SearchEnginesView>('/v1/instance/search-engines', { method: 'PATCH', body: { hideMedia } })
      qc.setQueryData(KEY, r)
      toast.success(r.settings.hideMedia ? 'Media hidden from search engines' : 'Images and share cards may be indexed')
    } catch (err) { setError(err) } finally { setBusy(false) }
  }

  return (
    <>
      <PageHeader title="Search engines" description="Your website runs elsewhere and has its own robots.txt. This server keeps its administration out of search engines, and you choose whether the media your website links to may be found." />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !v ? <div className="space-y-3" aria-busy="true" aria-label="Loading the search engine settings"><Skeleton className="h-56" /></div>
        : (
          <form onSubmit={save} className="space-y-6" data-testid="search-engines-settings">
            <SectionCard title="Media" description="Changes apply at once to every host this server answers: the CMS address, media hosts and project hosts."
              footer={<Button type="submit" disabled={busy || !changed} data-testid="search-engines-save">{busy && <Loader2 className="animate-spin" />}Save</Button>}>
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <Label htmlFor="se-hide-media">Hide media from search engines</Label>
                  <p className="text-xs text-muted-foreground">Images, thumbnails and share cards get <code className="font-mono">noindex</code>, so they stay out of image search. They stay reachable, so link previews of your pages keep their images. Off by default.</p>
                </div>
                <Switch id="se-hide-media" checked={hideMedia} onCheckedChange={setHideMedia} data-testid="search-engines-hide-media" />
              </div>
            </SectionCard>
            <SectionCard title="What search engines see" description="X-Robots-Tag on each response, and what robots.txt lets crawlers fetch.">
              <ul className="divide-y">
                <PathRow icon={Lock} title="Administration: Studio, APIs, MCP, sign-in" kind={v.paths.administration} indexed={false} testid="search-engines-administration" />
                <PathRow icon={hideMedia ? EyeOff : Image} title="Images, thumbnails and share cards" kind={v.paths.media} indexed={!hideMedia} testid="search-engines-media" />
                <PathRow icon={FileText} title="Files (documents such as PDFs)" kind={v.paths.files} indexed={false} testid="search-engines-files" />
              </ul>
            </SectionCard>
            <SectionCard title="robots.txt" description="What this server answers at /robots.txt, on every host.">
              <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs" data-testid="search-engines-robots">{v.robotsTxt}</pre>
            </SectionCard>
            {error ? <Alert variant="destructive"><AlertTitle>{describeError(error).title}</AlertTitle>{describeError(error).description && <AlertDescription>{describeError(error).description}</AlertDescription>}</Alert> : null}
          </form>
        )}
    </>
  )
}

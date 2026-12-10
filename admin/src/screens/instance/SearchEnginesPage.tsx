// TES-765: Server admin › Search engines, for instance admins. Keeps the server (the Studio, API, MCP, sign-in and media
// files) out of search engines: X-Robots-Tag: noindex, nofollow on every response and a robots.txt that disallows
// everything. One exception: public media files may be indexed. Agents use get_settings / update_settings
// (scope instance, section searchEngines); GET/PATCH /v1/instance/search-engines.
import { useEffect, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { api, describeError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ErrorState } from '@/components/app/common'
import { PageHeader, SectionCard } from '@/components/app/layout'

interface SearchEnginesView {
  settings: { noindex: boolean; indexMedia: boolean }
  default: { noindex: boolean; indexMedia: boolean }
  source: 'stored' | 'default'
  header: string | null
  robotsTxt: string
}
const KEY = ['instance-search-engines'] as const

export function SearchEnginesPanel() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: KEY, queryFn: () => api<SearchEnginesView>('/v1/instance/search-engines') })
  const v = q.data
  const [noindex, setNoindex] = useState(true)
  const [indexMedia, setIndexMedia] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  useEffect(() => { if (v) { setNoindex(v.settings.noindex); setIndexMedia(v.settings.indexMedia) } }, [v])
  const changed = !!v && (noindex !== v.settings.noindex || indexMedia !== v.settings.indexMedia)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      const r = await api<SearchEnginesView>('/v1/instance/search-engines', { method: 'PATCH', body: { noindex, indexMedia } })
      qc.setQueryData(KEY, r)
      toast.success(!r.settings.noindex ? 'Search engines may index this server' : r.settings.indexMedia ? 'Kept out of search engines, except media files' : 'Kept out of search engines')
    } catch (err) { setError(err) } finally { setBusy(false) }
  }

  return (
    <>
      <PageHeader title="Search engines" description="This server is your CMS: the Studio, the API, sign-in and the media files. Your website runs elsewhere and has its own robots.txt, so search engines only need to find that." />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !v ? <div className="space-y-3" aria-busy="true" aria-label="Loading the search engine settings"><Skeleton className="h-56" /></div>
        : (
          <form onSubmit={save} className="space-y-6" data-testid="search-engines-settings">
            <SectionCard title="Indexing" description="Changes apply at once to every host this server answers: the CMS address, media hosts and project hosts."
              footer={<Button type="submit" disabled={busy || !changed} data-testid="search-engines-save">{busy && <Loader2 className="animate-spin" />}Save</Button>}>
              <div className="space-y-5">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <Label htmlFor="se-noindex">Keep out of search engines</Label>
                    <p className="text-xs text-muted-foreground">Every response says <code className="font-mono">X-Robots-Tag: noindex, nofollow</code>, and <code className="font-mono">/robots.txt</code> disallows everything. On by default.</p>
                  </div>
                  <Switch id="se-noindex" checked={noindex} onCheckedChange={setNoindex} data-testid="search-engines-noindex" />
                </div>
                <div className="flex items-start justify-between gap-4 border-t pt-5">
                  <div className="min-w-0 space-y-1">
                    <Label htmlFor="se-media" className={!noindex ? 'text-muted-foreground' : undefined}>Media files may be indexed</Label>
                    <p className="text-xs text-muted-foreground">Images and files your website shows (<code className="font-mono">/images/</code>, <code className="font-mono">/thumbs/</code>, <code className="font-mono">/files/</code>) can appear in image search. Private files never can. Turn it on when your website's images load from this server and you want them found, or share previews need them.</p>
                  </div>
                  <Switch id="se-media" checked={noindex ? indexMedia : true} disabled={!noindex} onCheckedChange={setIndexMedia} data-testid="search-engines-media" />
                </div>
              </div>
            </SectionCard>
            {!noindex && (
              <Alert variant="destructive" data-testid="search-engines-warning">
                <TriangleAlert />
                <AlertTitle>Search engines may index this server</AlertTitle>
                <AlertDescription>The sign-in page, the Studio and API addresses can show up in search results. Server admin › Health warns while this is off.</AlertDescription>
              </Alert>
            )}
            <SectionCard title="robots.txt" description="What this server answers at /robots.txt now.">
              <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs" data-testid="search-engines-robots">{v.robotsTxt}</pre>
            </SectionCard>
            {error ? <Alert variant="destructive"><AlertTitle>{describeError(error).title}</AlertTitle>{describeError(error).description && <AlertDescription>{describeError(error).description}</AlertDescription>}</Alert> : null}
          </form>
        )}
    </>
  )
}

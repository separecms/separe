// TES-655: Server admin › Address search, for instance admins. The geocoder map fields use to find an address: the public
// OpenStreetMap Nominatim (default), another Nominatim-compatible search, or off. Agents use get_settings /
// update_settings (scope instance, section geocode).
import { useEffect, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { api, describeError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { ErrorState } from '@/components/app/common'
import { PageHeader, SectionCard } from '@/components/app/layout'

interface GeocodeView {
  settings: { enabled: boolean; url: string | null }
  effective: { enabled: boolean; url: string | null }
  default: string
  source: 'stored' | 'default'
}
type Choice = 'public' | 'custom' | 'off'
const KEY = ['instance-geocode'] as const
const choiceOf = (v: GeocodeView): Choice => (!v.settings.enabled ? 'off' : v.settings.url ? 'custom' : 'public')

export function GeocodePanel() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: KEY, queryFn: () => api<GeocodeView>('/v1/instance/geocode') })
  const v = q.data
  const [choice, setChoice] = useState<Choice>('public')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  useEffect(() => { if (v) { setChoice(choiceOf(v)); setUrl(v.settings.url ?? '') } }, [v])
  const changed = !!v && (choice !== choiceOf(v) || (choice === 'custom' && url.trim() !== (v.settings.url ?? '')))

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      const body = choice === 'off' ? { enabled: false } : { enabled: true, url: choice === 'custom' ? url.trim() : null }
      const r = await api<GeocodeView>('/v1/instance/geocode', { method: 'PATCH', body })
      qc.setQueryData(KEY, r)
      toast.success(r.effective.enabled ? 'Address search saved' : 'Address search is off', { description: r.effective.url ?? 'Map fields take coordinates by hand.' })
    } catch (err) { setError(err) } finally { setBusy(false) }
  }

  return (
    <>
      <PageHeader title="Address search" description="Map fields find coordinates for an address the editor types. The search goes from this server to a geocoder; the address is sent there, the editor's identity is not." />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !v ? <div className="space-y-3" aria-busy="true" aria-label="Loading the address search"><Skeleton className="h-48" /></div>
        : (
          <form onSubmit={save} className="space-y-6" data-testid="geocode-settings">
            <SectionCard title="Geocoder" description="Changes apply at once to every project on this server."
              footer={<Button type="submit" disabled={busy || !changed || (choice === 'custom' && !url.trim())} data-testid="geocode-save">{busy && <Loader2 className="animate-spin" />}Save</Button>}>
              <RadioGroup value={choice} onValueChange={(x) => setChoice(x as Choice)} className="space-y-3" aria-label="Geocoder">
                <label className="flex items-start gap-3 text-sm"><RadioGroupItem value="public" className="mt-0.5" data-testid="geocode-public" />
                  <span><span className="font-medium">OpenStreetMap Nominatim</span><span className="block text-xs text-muted-foreground break-all">The public service ({v.default}): free, at most one search a second for the whole server.</span></span></label>
                <label className="flex items-start gap-3 text-sm"><RadioGroupItem value="custom" className="mt-0.5" data-testid="geocode-custom" />
                  <span><span className="font-medium">Another Nominatim-compatible search</span><span className="block text-xs text-muted-foreground">Your own Nominatim or a provider with the same API. A private address works only where the server allows private networks.</span></span></label>
                {choice === 'custom' && (
                  <div className="space-y-1.5 pl-7">
                    <Label htmlFor="geocode-url">Search URL</Label>
                    <Input id="geocode-url" type="url" inputMode="url" placeholder="https://geo.example.com/search" value={url} onChange={(e) => setUrl(e.target.value)} data-testid="geocode-url" />
                    <p className="text-xs text-muted-foreground">Separe adds the query itself (q, format, limit, accept-language).</p>
                  </div>
                )}
                <label className="flex items-start gap-3 text-sm"><RadioGroupItem value="off" className="mt-0.5" data-testid="geocode-off" />
                  <span><span className="font-medium">Off</span><span className="block text-xs text-muted-foreground">Map fields take coordinates by hand; nothing leaves the server.</span></span></label>
              </RadioGroup>
            </SectionCard>
            {error ? <Alert variant="destructive"><AlertTitle>{describeError(error).title}</AlertTitle>{describeError(error).description && <AlertDescription>{describeError(error).description}</AlertDescription>}</Alert> : null}
          </form>
        )}
    </>
  )
}

// 0.18 (WS-O2): Organization › Usage (every member): quotas set by the superadmin and what the organization uses.
// No limit unless one is set. The superadmin edits the quotas from here or from Server admin › Organizations.
import { SourceUsage } from '@/components/media/other-files/SourceUsage' // TES-587
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Gauge, SlidersHorizontal } from 'lucide-react'
import { formatQuotaValue, orgApi, orgKeys, type OrgQuotas } from '@/lib/organizations'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState, SectionCard } from '@/components/app/common'
import { UsageBar } from '@/components/organizations/QuotaAlert'
import { SettingsHeader } from '@/screens/settings/shared'
import { QuotaDialog } from './AdminOrganizations'
import { useOrg } from './context'

const ROWS: { key: keyof OrgQuotas; usage: 'projects' | 'members' | 'storageBytes' | 'apiRequestsThisMonth'; label: string }[] = [
  { key: 'projects', usage: 'projects', label: 'Projects' },
  { key: 'members', usage: 'members', label: 'Members' },
  { key: 'storageBytes', usage: 'storageBytes', label: 'Storage' },
  { key: 'apiRequestsPerMonth', usage: 'apiRequestsThisMonth', label: 'API requests this month' },
]

export function OrgUsage() {
  const { oid, org, access } = useOrg()
  const q = useQuery({ queryKey: orgKeys.usage(oid), queryFn: () => orgApi.usage(oid) })
  const [edit, setEdit] = useState(false)
  const limited = q.data ? ROWS.some((r) => q.data!.quotas[r.key] !== undefined && q.data!.quotas[r.key] !== null) : false
  return (
    <>
      <SettingsHeader title="Usage" description="What the organization uses, against the quotas the instance administrator sets. Without a quota there is no limit."
        actions={access.superadmin && <Button variant="outline" onClick={() => setEdit(true)} data-testid="org-edit-quotas"><SlidersHorizontal />Edit quotas</Button>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <SectionCard title={<span className="flex items-center gap-2"><Gauge className="size-4 text-muted-foreground" />{org.name}</span>}
          description={q.data && !limited ? 'No quotas are set: the organization has no limits.' : undefined}>
          {q.isLoading || !q.data ? <div className="space-y-5" aria-busy="true">{ROWS.map((r) => <Skeleton key={r.key} className="h-9" />)}</div> : (
            <div className="space-y-5" data-testid="org-usage">
              {ROWS.map((r) => (
                <div key={r.key} className="space-y-1.5">
                  <UsageBar label={r.label} used={q.data!.usage[r.usage] ?? 0} limit={q.data!.quotas[r.key]} format={(v) => formatQuotaValue(r.key, v)} />
                  {/* feat/comment-attachments, TES-587: where the stored bytes come from (the library and every file source) */}
                  {r.key === 'storageBytes' && q.data!.usage.storageBySource && (
                    <div className="pt-1" data-testid="org-usage-storage-sources">
                      <SourceUsage rows={Object.entries(q.data!.usage.storageBySource).map(([id, bytes]) => ({ id, bytes: Number(bytes) }))} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      )}
      {access.superadmin && <QuotaDialog oid={edit ? oid : null} name={org.name} onClose={() => setEdit(false)} />}
    </>
  )
}

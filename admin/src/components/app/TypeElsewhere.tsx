// 0.54: a type with no documents in the open dataset may have them in another one (a knowledge base kept in a private
// dataset, while Structure lists the type in every dataset). The empty list then says where
// they are and switches the dataset in place. Datasets the person cannot read count as empty, so nothing leaks.
import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate } from 'react-router'
import { Database } from 'lucide-react'
import { useProject } from '@/lib/project'
import { Button } from '@/components/ui/button'

/** The first other dataset with documents of `type` (drafts included), looked up only while the list is empty. */
export function useTypeElsewhere(type: string | undefined, empty: boolean) {
  const { pid, ds, datasets, papi } = useProject()
  const others = datasets.filter((d) => d.name !== ds)
  return useQuery({
    queryKey: ['type-elsewhere', pid, ds, type],
    enabled: !!type && empty && others.length > 0,
    staleTime: 30_000,
    queryFn: async () => {
      for (const d of others) {
        const n = await papi.query<number>(d.name, 'count(*[_type == $type])', { type }, 'drafts', 'studio.desk.elsewhere').catch(() => 0)
        if (n > 0) return { dataset: d.name, count: n }
      }
      return null
    },
  })
}

/** "N documents of this type are in the X dataset" with a button that opens the same screen in that dataset. */
export function TypeElsewhere({ type }: { type: string }) {
  const { pid, ds } = useProject()
  const loc = useLocation()
  const navigate = useNavigate()
  const q = useTypeElsewhere(type, true)
  if (!q.data) return null
  const { dataset, count } = q.data
  const go = () => navigate(loc.pathname.replace(`/p/${pid}/${ds}`, `/p/${pid}/${dataset}`) + loc.search)
  return (
    <div className="flex max-w-xs flex-col items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm" data-testid="type-elsewhere">
      <p className="text-muted-foreground">
        {count} {count === 1 ? 'document' : 'documents'} of this type {count === 1 ? 'is' : 'are'} in the <strong className="font-medium text-foreground">{dataset}</strong> dataset.
      </p>
      <Button size="sm" variant="outline" onClick={go}><Database />Switch to {dataset}</Button>
    </div>
  )
}

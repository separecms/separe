// The llms.txt editor's state, shared by the llms.txt and llms-full.txt tabs: the saved configuration, the draft the
// editor changes, the site and language being edited, and a live preview of the draft (debounced, rendered by the
// server with the same code as the real files).
import { useEffect, useMemo, useState } from 'react'
import { usePluginApi, useProject, useQuery, useQueryClient } from '@separecms/studio'
import { defaultBlocks, fullPatch } from './lib/llmsconfig.js'
import { useDebounced } from './ui.js'

const NAME = 'geo'

/** `full`: also render llms-full.txt in the live preview (only while its tab is open: it converts every page). */
export function useLlmsEditor({ full = false } = {}) {
  const { pid, ds, can } = useProject()
  const geo = usePluginApi(NAME)
  const qc = useQueryClient()
  const [site, setSite] = useState(null)
  const [lang, setLang] = useState(null)
  const configQ = useQuery({
    queryKey: ['plugin', NAME, pid, ds, 'llms-config', site, lang],
    queryFn: () => geo.get('/llms/config', { query: { ...(site ? { site } : {}), ...(lang ? { lang } : {}) } }),
    retry: false, staleTime: 10_000,
  })
  const data = configQ.data
  const saved = data?.config
  const [draft, setDraft] = useState(null)
  const savedJson = saved ? JSON.stringify(saved) : null
  // A fresh saved configuration resets the draft (first load, after a save or restore), never while editing.
  const [base, setBase] = useState(null)
  useEffect(() => {
    if (!savedJson || savedJson === base) return
    if (draft && base && JSON.stringify(draft) !== base) { setBase(savedJson); return } // keep unsaved edits
    setDraft(JSON.parse(savedJson))
    setBase(savedJson)
  }, [savedJson])
  const dirty = !!draft && !!base && JSON.stringify(draft) !== base
  const siteIds = useMemo(() => (data?.sites ?? []).map((s) => s.id), [data])
  const patch = useMemo(() => (draft ? fullPatch(draft, siteIds) : null), [draft, siteIds])
  const debounced = useDebounced(patch, 350)
  const previewQ = useQuery({
    queryKey: ['plugin', NAME, pid, ds, 'llms-preview', site, lang, full, debounced],
    queryFn: () => geo.post('/llms/preview', { options: debounced, site: data?.site ?? undefined, lang: data?.lang ?? undefined, full }),
    enabled: !!debounced && !!data, retry: false, placeholderData: (prev) => prev,
  })
  const where = data ? { site: data.site, lang: data.lang, defaultLang: data.defaultLanguage, siteCount: (data.sites ?? []).length } : null
  const refresh = () => Promise.all([
    qc.invalidateQueries({ queryKey: ['plugin', NAME, pid, ds, 'llms-config'] }),
    qc.invalidateQueries({ queryKey: ['plugin', NAME, pid, ds, 'llms-preview'] }),
    qc.invalidateQueries({ queryKey: ['plugin', NAME, pid, 'llms-history'] }),
  ])
  const mode = draft?.llmsMode ?? 'generated'
  const blocks = draft && mode !== 'generated' && Array.isArray(draft.blocks) && draft.blocks.length ? draft.blocks : defaultBlocks(data?.routedTypes ?? [])
  return {
    geo, data, configQ, previewQ, preview: previewQ.data, draft, setDraft, dirty, patch, site, lang, where, mode, blocks,
    usingDefaults: mode === 'generated' || !(Array.isArray(draft?.blocks) && draft.blocks.length),
    pending: previewQ.isFetching || JSON.stringify(debounced) !== JSON.stringify(patch),
    setSite: (s) => { setSite(s); setLang(null) }, setLang,
    discard: () => { if (base) setDraft(JSON.parse(base)) },
    reset: () => { setBase(null); return refresh() },
    refresh,
    canEdit: data?.canEdit === true,
    canWrite: can('content:write'),
    /** Change the draft with a function of the current draft. */
    update: (fn) => setDraft((d) => fn(d ?? {})),
  }
}

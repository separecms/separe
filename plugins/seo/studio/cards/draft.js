// The unsaved settings of the Share images page: only what a person changed, next to what they saw when they changed it.
// One save sends both, so a colleague's other changes stay and a change of the same setting is asked about.
import { useMemo, useState } from 'react'
import { describeError, toast, usePluginApi, useProject, useQueryClient } from '@separecms/studio'
import { NAME, overviewKey } from './shared.js'

const NONE = { project: {}, sites: {}, base: { project: {}, sites: {} } }
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const count = (d) => Object.keys(d.project).length + Object.values(d.sites).reduce((n, s) => n + Object.keys(s).length, 0)
const filled = (sites) => Object.fromEntries(Object.entries(sites).filter(([, s]) => Object.keys(s).length))

/** Drop or replace one key at a scope of `{ project, sites }`. */
function put(o, site, k, v, drop) {
  const at = { ...(site ? o.sites[site] ?? {} : o.project) }
  if (drop) delete at[k]; else at[k] = v
  return site ? { ...o, sites: filled({ ...o.sites, [site]: at }) } : { ...o, project: at }
}

/** `settings` is what the server has now (overview.settings). */
export function useCardSettings(settings) {
  const { pid } = useProject()
  const cards = usePluginApi(NAME)
  const qc = useQueryClient()
  const [draft, setDraft] = useState(NONE)
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState(null) // { changed: [path], settings }
  const saved = settings ?? { project: {}, sites: {} }
  const at = (o, site) => (site ? o.sites?.[site] : o.project) ?? {}

  return useMemo(() => {
    /** The value of this scope alone (a website's own, or the one for all websites). */
    const own = (k, site = '') => (k in at(draft, site) ? at(draft, site)[k] : at(saved, site)[k]) ?? null
    /** What a card gets: the website's own value, else the one for all. */
    const value = (k, site = '') => (site ? own(k, site) : null) ?? own(k)
    const set = (k, v, site = '') => setDraft((d) => {
      const before = k in at(d.base, site) ? at(d.base, site)[k] : at(saved, site)[k] ?? null
      const back = same(v, before)
      const next = put(d, site, k, v ?? null, back)
      return { ...next, base: put({ ...d.base }, site, k, before, back) }
    })
    const reset = () => { setDraft(NONE); setConflict(null) }
    const send = async (d) => {
      setSaving(true)
      try {
        const r = await cards.put('/cards/settings', { project: d.project, sites: d.sites, base: d.base })
        await qc.invalidateQueries({ queryKey: overviewKey(pid) })
        reset()
        qc.invalidateQueries({ queryKey: ['plugin', NAME] }); qc.invalidateQueries({ queryKey: ['plugins'] })
        toast.success('Saved', { description: 'Pages name the new pictures from now on. Networks fetch them when they read a page again.' })
        return r
      } catch (e) {
        if (e?.code === 'seo_settings_changed') { setConflict(e.details); return null }
        const x = describeError(e)
        toast.error(x.title, { description: x.description })
        return null
      } finally { setSaving(false) }
    }
    /**
     * Save some settings of the project at once and leave the unsaved ones as they are. An unsaved change of the same
     * setting is dropped, or kept with `rebase[k]`, which adds what was saved to it.
     */
    const saveNow = async (project, rebase = {}) => {
      try {
        await cards.put('/cards/settings', { project, base: { project: Object.fromEntries(Object.keys(project).map((k) => [k, saved.project[k] ?? null])) } })
        setDraft((d) => Object.entries(project).reduce((x, [k, v]) => {
          const keep = k in x.project && rebase[k] ? rebase[k](x.project[k]) : v
          return { ...put(x, '', k, keep, same(keep, v)), base: put(x.base, '', k, v, same(keep, v)) }
        }, d))
        await qc.invalidateQueries({ queryKey: overviewKey(pid) })
        return true
      } catch (e) { const x = describeError(e); toast.error(x.title, { description: x.description }); return false }
    }
    const pathOf = (p) => (p.startsWith('sites.') ? { site: p.slice(6, p.lastIndexOf('.')), k: p.slice(p.lastIndexOf('.') + 1) } : { site: '', k: p })
    /** After a conflict: take a colleague's values, or write mine over them. */
    const takeTheirs = async () => {
      setDraft(conflict.changed.map(pathOf).reduce((d, { site, k }) => ({ ...put(d, site, k, null, true), base: put(d.base, site, k, null, true) }), draft))
      setConflict(null)
      await qc.invalidateQueries({ queryKey: overviewKey(pid) })
    }
    const keepMine = () => {
      const next = conflict.changed.map(pathOf).reduce((d, { site, k }) => ({ ...d, base: put(d.base, site, k, at(conflict.settings, site)[k] ?? null) }), draft)
      setDraft(next); setConflict(null)
      return send(next)
    }
    const changes = count(draft)
    return { own, value, set, reset, saving, dirty: changes > 0, changes, unsaved: { project: draft.project, sites: draft.sites }, save: () => send(draft), saveNow, conflict, takeTheirs, keepMine, closeConflict: () => setConflict(null) }
  }, [draft, saved, saving, conflict, pid]) // eslint-disable-line react-hooks/exhaustive-deps
}

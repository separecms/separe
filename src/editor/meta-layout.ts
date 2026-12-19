// Meta-validation of the article layout and the panels of the `editor` option (`lead`, `image`, `panels`; ./layout.ts),
// called from ./meta.ts. Each issue has the path of the key (`types[0].editor.panels[1].fields[0]`) and, when there is
// a next step, a hint.
import type { FieldDef, TypeDef } from '../schema/types.ts'
import { isObj } from '../lib/json.ts'
import { FEATURED_IMAGE_FIELD, featuredImageOption } from '../schema/type-options.ts'
import { MAX_PANELS, PANEL_KEYS, PANEL_NAME_RE, PANEL_POSITIONS } from './layout.ts'
import type { ResolvedEditor } from './expand.ts'

/** A meta-validation issue (the shape of src/schema/fields/registry.ts MetaIssue; this module stays Studio-safe). */
interface MetaIssue { path: string; message: string; code?: string; hint?: string }

const PANEL_SHAPE = '{ "name": "<panel>", "title"?: "<title>", "position"?: "sidebar" | "below", "group"?: "<tab>" | ["<tab>", …], "fields": ["<field>", …], "collapsed"?: true, "description"?: "<text>" }'

/**
 * `o`: the option as written, `p` its path, `r` the option resolved (the canvas's title and body), `extra` the names of
 * fields the type gets besides its own (built-in, included and computed ones), which a panel may show.
 */
export function checkLayout(o: Record<string, unknown>, p: string, t: TypeDef, r: ResolvedEditor | null, extra: ReadonlySet<string>): MetaIssue[] {
  const issues: MetaIssue[] = []
  const fields = (Array.isArray(t.fields) ? t.fields : []).filter((f): f is FieldDef => isObj(f) && typeof f.name === 'string')
  const byName = new Map(fields.map((f) => [f.name, f]))
  const article = o.mode === 'article'
  const list = (pred: (f: FieldDef) => boolean) => fields.filter((f) => pred(f) && f.hidden !== true).map((f) => f.name)

  // ---------------------------------------------------------------- the canvas: a body, the lead, the image
  if (article && !r?.body) issues.push({ path: `${p}.body`, message: 'An article needs a body: a Portable Text field (an array with a block member)', hint: 'Add { "name": "body", "type": "array", "of": [{ "type": "block" }] }, or name one with editor.body' })
  if (o.lead !== undefined && o.lead !== null) {
    const texts = list((f) => f.type === 'string' || f.type === 'text')
    const f = typeof o.lead === 'string' ? byName.get(o.lead) : undefined
    const hint = texts.length ? `String and text fields: ${texts.join(', ')}` : 'Add a text field, e.g. { "name": "excerpt", "type": "text" }'
    if (!article) issues.push({ path: `${p}.lead`, message: 'lead is part of the article layout; it needs mode: "article"', hint: 'Set editor.mode to "article", or remove editor.lead' })
    else if (typeof o.lead !== 'string' || !o.lead) issues.push({ path: `${p}.lead`, message: 'lead must name a top-level string or text field, or be null', hint })
    else if (!f) issues.push({ path: `${p}.lead`, message: `lead names "${o.lead}", which is not a top-level field of this type`, hint })
    else if (f.type !== 'string' && f.type !== 'text') issues.push({ path: `${p}.lead`, message: `lead must be a string or text field; "${o.lead}" is a ${f.type} field`, hint })
    else if (f.hidden === true) issues.push({ path: `${p}.lead`, message: `"${o.lead}" is a hidden field and cannot be the lead` })
    else if (o.lead === r?.title) issues.push({ path: `${p}.lead`, message: `"${o.lead}" is the title; the lead is a second field shown under it`, hint })
  }
  if (o.image !== undefined && o.image !== null) {
    const featured = featuredImageOption(t)
    const images = [...list((f) => f.type === 'image'), ...(featured?.builtIn ? [FEATURED_IMAGE_FIELD] : [])]
    const f = typeof o.image === 'string' ? byName.get(o.image) : undefined
    const builtIn = featured?.builtIn && o.image === featured.field
    const hint = images.length ? `Image fields: ${images.join(', ')}` : 'Add an image field, or turn on featuredImage: true'
    if (!article) issues.push({ path: `${p}.image`, message: 'image is part of the article layout; it needs mode: "article" (a form shows the featured image at its top)', hint: 'Set editor.mode to "article", or remove editor.image' })
    else if (typeof o.image !== 'string' || !o.image) issues.push({ path: `${p}.image`, message: 'image must name a top-level image field, or be null', hint })
    else if (!f && !builtIn) issues.push({ path: `${p}.image`, message: `image names "${o.image}", which is not a top-level field of this type`, hint })
    else if (f && f.type !== 'image') issues.push({ path: `${p}.image`, message: `image must be an image field; "${o.image}" is a ${f.type} field`, hint })
    else if (f?.hidden === true) issues.push({ path: `${p}.image`, message: `"${o.image}" is a hidden field and cannot be the image` })
  }

  // ---------------------------------------------------------------- the panels
  if (o.panels === undefined) return issues
  const sp = `${p}.panels`
  if (o.mode === 'document') return [...issues, { path: sp, message: 'A Notion-style page shows its fields as properties at the top; panels are for mode "article" or "form"', hint: 'Set editor.mode to "article" or "form", or remove editor.panels' }]
  if (!Array.isArray(o.panels)) return [...issues, { path: sp, message: `panels must be a list: [${PANEL_SHAPE}, …]` }]
  const tabs = new Set((Array.isArray(t.groups) ? t.groups : []).filter(isObj).map((g) => String(g.name)))
  if (o.panels.length > MAX_PANELS) issues.push({ path: sp, message: `At most ${MAX_PANELS} panels`, hint: 'Merge small panels, or keep fields on the type\'s tabs' })
  const canvas = new Map<string, string>(article ? ([[r?.title, 'the title'], [r?.lead, 'the lead'], [r?.body, 'the body'], [r?.image, 'the image at the top of the sidebar\'s summary']].filter(([n]) => !!n) as [string, string][]) : [])
  const known = [...fields.filter((f) => f.hidden !== true).map((f) => f.name), ...extra]
  const names = new Set<string>()
  const placed = new Map<string, string>()
  o.panels.forEach((panel: unknown, i: number) => {
    const at = `${sp}[${i}]`
    if (!isObj(panel)) return issues.push({ path: at, message: `Each panel is an object: ${PANEL_SHAPE}` })
    for (const k of Object.keys(panel)) if (!(PANEL_KEYS as readonly string[]).includes(k)) issues.push({ path: `${at}.${k}`, message: `Unknown panel key "${k}" (${PANEL_KEYS.join(', ')})` })
    const name = panel.name
    if (typeof name !== 'string' || !PANEL_NAME_RE.test(name)) issues.push({ path: `${at}.name`, message: 'A panel needs a name: a letter, then letters, digits, "_" or "-" (at most 64)', hint: 'For example "organize" or "people"' })
    else if (names.has(name)) issues.push({ path: `${at}.name`, message: `Two panels are named "${name}"`, hint: 'Panel names are unique: rename one of them' })
    else names.add(name)
    if (panel.title !== undefined && (typeof panel.title !== 'string' || !panel.title.trim())) issues.push({ path: `${at}.title`, message: 'title must be a non-empty string (leave it out to use the name)' })
    if (panel.description !== undefined && typeof panel.description !== 'string') issues.push({ path: `${at}.description`, message: 'description must be a string' })
    if (panel.position !== undefined && !(PANEL_POSITIONS as readonly unknown[]).includes(panel.position)) issues.push({ path: `${at}.position`, message: 'position must be "sidebar" (the default) or "below" (after the article or the form)' })
    if (panel.group !== undefined) {
      const list = Array.isArray(panel.group) ? panel.group : [panel.group]
      if (!list.length) issues.push({ path: `${at}.group`, message: 'group must name a tab or list tabs; leave it out to follow the fields' })
      list.forEach((g: unknown, k: number) => {
        const gp = Array.isArray(panel.group) ? `${at}.group[${k}]` : `${at}.group`
        if (typeof g !== 'string' || !tabs.has(g)) issues.push({ path: gp, message: `"${String(g)}" is not a tab of this type`, hint: tabs.size ? `Tabs: ${[...tabs].join(', ')}` : 'Declare tabs in "groups" on the type, or leave group out' })
      })
    }
    if (panel.collapsed !== undefined && typeof panel.collapsed !== 'boolean') issues.push({ path: `${at}.collapsed`, message: 'collapsed must be true or false' })
    if (!Array.isArray(panel.fields) || !panel.fields.length) return issues.push({ path: `${at}.fields`, message: 'fields must list at least one top-level field, e.g. ["categories", "tags"]' })
    const label = typeof name === 'string' ? name : `#${i + 1}`
    panel.fields.forEach((field: unknown, j: number) => {
      const fp = `${at}.fields[${j}]`
      if (typeof field !== 'string' || !field) return issues.push({ path: fp, message: 'Each entry is the name of a top-level field' })
      const f = byName.get(field)
      if (!f && !extra.has(field)) return issues.push({ path: fp, message: `Unknown field "${field}"`, hint: `Top-level fields: ${known.join(', ') || 'none'}` })
      if (f?.hidden === true) return issues.push({ path: fp, message: `"${field}" is a hidden field and cannot be in a panel` })
      if (canvas.has(field)) return issues.push({ path: fp, message: `"${field}" is ${canvas.get(field)}, shown in its own place; leave it out of the panels` })
      if (placed.has(field)) return issues.push({ path: fp, message: `"${field}" is already in the panel "${placed.get(field)}"`, hint: 'A field shows in one panel only' })
      placed.set(field, label)
    })
  })
  return issues
}

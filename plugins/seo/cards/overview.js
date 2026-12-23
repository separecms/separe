// What the Share images page and seo_card_templates show: templates and what uses them, types, the pages that are no
// document, the renderer, fonts, the cache and problems.
import { checkOgTheme } from '../../../sdk/og.js'
import { cardApplies } from '../studio/lib/applies.js'
import { stats } from './cache.js'
import { templateWarnings } from './check.js'
import { isColour } from './colour.js'
import { DEFAULT_THEME, allTemplates, checkStoredTemplate, pageConfig, resolveTheme, typeConfig } from './config.js'
import { cardFields } from './fields.js'
import { SUGGESTED_FONTS, fontList } from './fonts.js'
import { fieldWarnings, revisionOf, usage } from './library.js'
import { projectPages } from './pages.js'
import { rendererStatus } from './render.js'
import { cardSettings } from './settings.js'
import { storedTemplates } from '../studio/lib/templates.js'
import { BUNDLED_FONTS } from './typefaces.js'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** Covered types and their configuration, every template, the renderer state, the cache and problems in the settings. */
export async function overview(ctx) {
  const types = ctx.schema?.types?.() ?? []
  const options = ctx.options ?? {}
  const docTypes = types.filter((t) => t.type === 'document' && !t.plugin)
  const all = allTemplates(types, options)
  const used = usage(ctx)
  const stored = storedTemplates(options)
  const templates = all.map(({ def, ...t }) => {
    const u = used.get(t.name)
    return {
      ...t, size: def.size ?? { width: 1200, height: 630 }, format: def.format ?? 'jpeg', theme: def.theme ?? {},
      usedBy: u ? { types: u.types, pages: u.pages, isDefault: u.isDefault, count: u.count } : { types: [], pages: [], isDefault: false, count: 0 },
      ...(t.source === 'studio' ? { layout: def.layout, revision: revisionOf(stored.find((x) => x.name === t.name)) } : {}),
    }
  })
  const livePages = new Map([...used.values()].flatMap((u) => u.types).map((t) => [t.type, t.pages]))
  const rows = docTypes.map((t) => {
    const c = typeConfig({ typeDef: t, types, options, settings: ctx.project.settings ?? {} })
    const th = c.template ? resolveTheme({ siteOptions: options, template: c.template, typeOverrides: c.themeOverrides ?? {} }) : null
    return {
      type: t.name, title: t.title ?? t.name, covered: c.covered, reason: c.reason, source: c.source ?? null, hasUrl: !!c.hasUrl, ...(c.covered ? { pages: livePages.get(t.name) ?? 0 } : {}), fields: c.source === 'private' ? [] : cardFields(ctx, t.name),
      template: c.template ? { name: c.template.name, source: c.template.source } : null,
      mapping: c.mapping ? Object.fromEntries(Object.entries(c.mapping).map(([k, m]) => [k, m ? { expr: m.expr, source: m.source } : null])) : null,
      ...(c.problem ? { problem: c.problem } : {}), prefer: c.prefer ?? null, locked: th?.locked ?? [], themeSources: th?.sources ?? null, theme: th?.theme ?? null,
    }
  })
  const pages = projectPages(ctx).map(({ page, kind, type, path, lang }) => {
    const c = pageConfig({ page, types, options })
    return { page, kind, ...(type ? { type } : {}), title: type ? docTypes.find((t) => t.name === type)?.title ?? type : null, path, lang, covered: c.covered, template: { name: c.template.name, source: c.template.source }, ...(c.problem ? { problem: c.problem } : {}) }
  })
  const issues = []
  const names = new Set(templates.map((t) => t.name))
  for (const [i, t] of (Array.isArray(options.cardTemplates) ? options.cardTemplates : []).entries()) {
    const code = isObj(t) && all.find((x) => x.name === t.name && x.source === 'code')
    if (code) issues.push({ path: `cardTemplates[${i}]`, message: `The schema has a template named "${t.name}" too (${code.type}), and the schema wins: the one made here is not used`, hint: 'Delete it here, or give the one in code another name' })
    else for (const x of checkStoredTemplate(t).slice(0, 3)) issues.push({ path: `cardTemplates[${i}]${x.path ? `.${x.path}` : ''}`, message: `${isObj(t) ? t.name : 'A template'} is not valid and is not used: ${x.message}`, hint: 'Correct it with seo_card_template, or delete it' })
  }
  for (const t of all) if (t.source === 'studio') issues.push(...fieldWarnings(ctx, { name: t.name, title: t.title, layout: t.def.layout }, used.get(t.name) ?? { types: [] }))
  for (const p of Array.isArray(options.cardPages) ? options.cardPages : []) if (isObj(p) && !pages.some((x) => x.page === p.page)) issues.push({ path: `cardPages.${p.page}`, message: `No website of this project has the page "${p.page}"`, hint: 'Turn it off on the Share images page, or bring the page back (Settings › Languages & URLs, or the site settings)' })
  for (const p of pages) if (p.problem?.path === 'cardPages') issues.push({ path: `cardPages.${p.page}`, message: p.problem.message, hint: p.problem.hint })
  if (typeof options.template === 'string' && options.template && !names.has(options.template)) issues.push({ path: 'template', message: `Unknown template "${options.template}"`, hint: `Templates: ${[...names].join(', ')}` })
  for (const [i, r] of (Array.isArray(options.typeTemplates) ? options.typeTemplates : []).entries()) {
    if (!isObj(r)) continue
    if (r.template && !names.has(r.template)) issues.push({ path: `typeTemplates[${i}].template`, message: `Unknown template "${r.template}" for ${docTypes.find((t) => t.name === r.type)?.title ?? r.type}`, hint: `Its cards use the default template. Templates: ${[...names].join(', ')}` })
    if (r.type && !docTypes.some((t) => t.name === r.type)) issues.push({ path: `typeTemplates[${i}].type`, message: `Unknown document type "${r.type}"` })
    const owned = docTypes.find((t) => t.name === r.type && isObj(t.options?.og) && t.options.og.template)
    if (owned) issues.push({ path: `typeTemplates[${i}]`, message: `The schema sets the template of ${r.type} (options.og.template); this setting has no effect` })
  }
  for (const r of rows) if (r.problem?.path === 'options.og.template') issues.push({ path: `${r.type}.options.og.template`, message: r.problem.message, hint: r.problem.hint })
  // The settings take hex colours only; code may name any, and a name CSS does not have is drawn black.
  for (const r of rows) {
    for (const k of ['background', 'text', 'muted', 'accent', 'fallbackBackground']) {
      if (r.theme && !isColour(r.theme[k])) issues.push({ path: `${r.type}.options.og.${r.themeSources[k] === 'template' ? 'template.' : ''}theme.${k}`, message: `"${r.theme[k]}" is no colour, so cards draw it black`, hint: 'Use a CSS colour, e.g. "#2b3fd8"' })
    }
  }
  // The applies-to list: unknown types, private types and types the schema decides have no effect there.
  const list = cardApplies.appliesOption(options)
  for (const k of ['on', 'off']) {
    for (const t of list[k]) {
      const row = rows.find((r) => r.type === t)
      if (!row) issues.push({ path: `cardTypes.${k}`, message: `Unknown document type "${t}"`, hint: `Remove it: seo_card_types { "types": { "${t}": null } }` })
      else if (row.source === 'private') issues.push({ path: `cardTypes.${k}`, message: `${row.title} (${t}) is private: private types never get share images`, hint: 'Remove it from the list' })
      else if (row.source === 'code') issues.push({ path: `cardTypes.${k}`, message: `The schema decides for ${row.title} (${t}) (options.og), so this entry has no effect`, hint: 'Remove it, or change options.og in code' })
    }
  }
  const themeIssues = checkOgTheme(Object.fromEntries(['background', 'text', 'muted', 'accent', 'fallbackBackground', 'headingFont', 'bodyFont'].filter((k) => typeof options[k] === 'string' && options[k]).map((k) => [k, options[k]])))
  issues.push(...themeIssues)
  for (const t of all) if (t.source === 'code') issues.push(...await templateWarnings(ctx, t))
  const installed = fontList(ctx)
  const siteRows = Array.isArray(options.sites) ? options.sites.map((s, i) => [s, `sites[${i}].`]) : []
  for (const [o, prefix] of [[options, ''], ...siteRows]) {
    for (const k of ['headingFont', 'bodyFont']) {
      const v = isObj(o) ? o[k] : null
      if (typeof v !== 'string' || !v || BUNDLED_FONTS[v] || /^file-/.test(v)) continue
      const g = installed.find((f) => f.family === v)
      if (!g) issues.push({ path: `${prefix}${k}`, message: `The font "${v}" is not installed, so cards use Inter`, hint: `Install it from Google Fonts: seo_card_font { "family": "${v}" }, or the Share images page` })
      else if (!g.inDataset) issues.push({ path: `${prefix}${k}`, message: `The font "${v}" is installed in ${g.datasets.join(', ')}, not in this dataset, so its cards use Inter`, hint: `Install it here too: seo_card_font { "family": "${v}" } with this dataset` })
    }
  }
  return {
    renderer: await rendererStatus(),
    defaults: DEFAULT_THEME,
    fonts: Object.keys(BUNDLED_FONTS),
    googleFonts: { installed, suggested: SUGGESTED_FONTS, browse: 'https://fonts.google.com' },
    settings: cardSettings(options),
    templates, types: rows, pages, reasons: cardApplies.REASONS, issues,
    cache: stats(ctx.cacheDir),
  }
}

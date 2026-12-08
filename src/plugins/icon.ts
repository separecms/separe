// 0.31 (TES-356): plugin icons. `icon` in a manifest or a plugin definition is either a lucide icon name ("Search") or
// a relative path to an SVG file inside the plugin package ("./icon.svg"; a definition may also pass
// `new URL('./icon.svg', import.meta.url)`). A custom icon is read once (when the plugin loads or is listed), limited
// to ICON_MAX_BYTES, run through the media SVG sanitizer and refused when the sanitizer had to remove anything
// (scripts, event handlers, external references, foreign elements) or the file is malformed. A refused icon falls back
// to the default icon with a warning on the plugin.
//
// The accepted SVG is inlined in the catalog and plugin list responses as a `data:image/svg+xml;base64,…` URL
// (`iconUrl`) instead of being served from a route: icons are tiny, there is no file route that could expose anything
// else of the plugin folder, and no access question (the Studio's CSS mask could not send a bearer token). The Studio
// paints it as a monochrome CSS mask filled with currentColor, never as inline markup.
// Reference: docs/reference/plugin-catalog.md#icons.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sanitizeSvg } from '../media/svg.ts'
import { BUILTIN_PLUGINS, bundledPlugin } from './builtin.ts'
import { iconFormProblem, isIconPath } from './manifest.ts'

export { iconFormProblem, isIconPath }

/** Largest icon file accepted (bytes). Hand-drawn 24 × 24 icons are well under 1 KB. */
export const ICON_MAX_BYTES = 8 * 1024

export interface PluginIcon {
  /** The declared value: a lucide name, a relative path, or (definition URL) the file name. Null when none. */
  icon: string | null
  /** The sanitized custom SVG as a data URL, or null (lucide name, no icon, or refused). */
  iconUrl: string | null
  /** Why a custom icon was refused (the plugin shows the default icon). */
  warning?: string
}

const NONE: PluginIcon = { icon: null, iconUrl: null }
const cache = new Map<string, PluginIcon>()

/**
 * Resolve a plugin's icon. `value` is the manifest's or definition's `icon`; `baseDir` the folder relative paths
 * resolve against (the manifest file's folder, else the module's). Never throws.
 */
export function resolvePluginIcon(value: unknown, baseDir: string | null | undefined): PluginIcon {
  if (value === undefined || value === null || value === '') return NONE
  let file: string
  let root: string | null
  let declared: string
  if (value instanceof URL) {
    if (value.protocol !== 'file:') return { icon: null, iconUrl: null, warning: 'icon: a URL must be a file URL, e.g. new URL(\'./icon.svg\', import.meta.url)' }
    file = fileURLToPath(value)
    root = dirname(file) // the definition's own code chose the file
    declared = `./${file.split(sep).pop()}`
  } else if (typeof value === 'string') {
    if (!isIconPath(value)) return { icon: value, iconUrl: null }
    declared = value
    const form = iconFormProblem(value)
    if (form.error) return { icon: value, iconUrl: null, warning: form.error }
    if (!baseDir) return { icon: value, iconUrl: null, warning: `icon ${value}: the plugin folder is unknown (an inline definition); pass icon: new URL('${value}', import.meta.url) in the definition` }
    root = baseDir
    file = resolve(baseDir, value)
  } else {
    return { icon: null, iconUrl: null, warning: 'icon must be a string' }
  }
  const refuse = (why: string): PluginIcon => ({ icon: declared, iconUrl: null, warning: `icon ${declared} was not used: ${why}` })
  try {
    if (!existsSync(file)) return refuse('the file does not exist')
    // The real file must stay inside the plugin folder (no symlink out of it).
    const real = realpathSync(file)
    const realRoot = realpathSync(root)
    const rel = relative(realRoot, real)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return refuse('the file is outside the plugin folder')
    const st = statSync(real)
    if (!st.isFile()) return refuse('not a file')
    if (st.size > ICON_MAX_BYTES) return refuse(`${st.size} bytes is over the ${ICON_MAX_BYTES}-byte limit (simplify or optimize the SVG)`)
    // Catalog listings resolve icons of plugins that are not loaded on every request: cache by file and change time.
    const key = `${real}\u0000${declared}\u0000${st.mtimeMs}\u0000${st.size}`
    let hit = cache.get(key)
    if (!hit) {
      hit = checkIconSvg(readFileSync(real), declared)
      if (cache.size > 200) cache.clear()
      cache.set(key, hit)
    }
    return hit
  } catch (e) {
    return refuse((e as Error).message)
  }
}

/** Sanitize icon bytes; refuse when the sanitizer removed anything, the XML is malformed or there is no viewBox. */
export function checkIconSvg(bytes: Uint8Array, declared = 'icon.svg'): PluginIcon {
  const refuse = (why: string): PluginIcon => ({ icon: declared, iconUrl: null, warning: `icon ${declared} was not used: ${why}` })
  if (bytes.byteLength > ICON_MAX_BYTES) return refuse(`${bytes.byteLength} bytes is over the ${ICON_MAX_BYTES}-byte limit (simplify or optimize the SVG)`)
  let out: ReturnType<typeof sanitizeSvg>
  try { out = sanitizeSvg(bytes) } catch (e) { return refuse((e as Error).message) }
  const r = out.report
  const removed = [...r.removedElements.map((x) => `<${x}>`), ...r.removedAttributes.map((x) => `${x}=`)]
  if (r.externalReferences) removed.push(`${r.externalReferences} external reference${r.externalReferences > 1 ? 's' : ''}`)
  if (removed.length) return refuse(`unsafe or unsupported content (${removed.slice(0, 6).join(', ')}); export a plain SVG with paths and shapes only`)
  if (!/^<svg\b[^>]*\sviewBox="[^"]+"/.test(out.svg)) return refuse('the <svg> element needs a viewBox (e.g. viewBox="0 0 24 24")')
  return { icon: declared, iconUrl: `data:image/svg+xml;base64,${Buffer.from(out.bytes).toString('base64')}` }
}

/**
 * 0.31 (TES-356): the folder a plugin's relative paths resolve against: the manifest file's, else the module's, else
 * (a first-party plugin imported as an object) its folder in plugins/.
 */
export function pluginFolder(name: string, manifestFile?: string, modulePath?: string, manifest?: { firstParty?: unknown; builtin?: unknown } | null): string | null {
  if (manifestFile) return dirname(manifestFile)
  if (modulePath) return dirname(modulePath)
  if (manifest?.firstParty === true || manifest?.builtin === true) {
    const b = bundledPlugin(name) ?? BUILTIN_PLUGINS.find((x) => x.name === name)
    if (b) return dirname(b.module)
  }
  return null
}

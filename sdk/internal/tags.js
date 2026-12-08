// Security audit 0.18 R-07: every cache tag Separe emits starts with the project, so projects sharing a CDN zone or a
// website's data cache never expire each other's answers (src/cache/tags.ts on the server):
//   separe:<projectId>                root tag (everything of the project)
//   separe:<projectId>:type:<type>    separe:<projectId>:doc:<id>    separe:<projectId>:untyped
//   separe:<projectId>:routes | :redirects | :dictionary              separe:<projectId>:ds:<dataset>
// A custom `tagPrefix` replaces the `separe:<projectId>` part. Project ids never contain `:`.

const ROOT = /^separe:[^:]+/

/** The project's root tag, `separe:<projectId>`. */
export const projectRoot = (projectId) => `separe:${projectId}`

/** `tagPrefix` when set, else the root tag of the client's project (`separe:<projectId>`), else null. */
export function optionalPrefixFor(client, tagPrefix) {
  if (tagPrefix) return tagPrefix
  const cfg = typeof client?.config === 'function' ? client.config() : undefined
  const projectId = cfg && typeof cfg === 'object' && typeof cfg.then !== 'function' ? cfg.projectId : undefined
  return projectId ? projectRoot(projectId) : null
}

/** Like optionalPrefixFor, but throws without a project id (tags without the project would never be revalidated). */
export function prefixFor(client, tagPrefix) {
  const prefix = optionalPrefixFor(client, tagPrefix)
  if (!prefix) throw new Error('Separe cache tags need the project id: create the client with `projectId`, or pass `tagPrefix`')
  return prefix
}

/** The root (`separe:<projectId>`) of a Separe tag, or null. */
export function rootOf(tag) {
  const m = typeof tag === 'string' ? ROOT.exec(tag) : null
  return m ? m[0] : null
}

/** True for a project's root tag (`separe:<projectId>`, no further segment). */
export const isRootTag = (tag) => typeof tag === 'string' && /^separe:[^:]+$/.test(tag)

/** Separe tags with their `separe:<projectId>` part replaced by `prefix` (unchanged without a prefix). */
export function rebaseTags(tags, prefix) {
  return prefix ? tags.map((t) => (typeof t === 'string' ? t.replace(ROOT, prefix) : t)) : tags
}

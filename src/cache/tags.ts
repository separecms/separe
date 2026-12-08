// Security audit 0.18 R-07: every cache tag the server emits starts with its project, `separe:<projectId>`, so
// projects that share a CDN zone (or a website's data cache) never purge each other's answers. One scheme for
// response headers (Cache-Tag, Surrogate-Key), CDN purges, the query API's `cacheTags`, live events and the SDK:
//
//   separe:<pid>                 every public answer of the project (root tag)
//   separe:<pid>:ds:<dataset>    every public answer of one dataset
//   separe:<pid>:untyped         queries that may read documents of any type
//   separe:<pid>:type:<type>     queries and documents of a type
//   separe:<pid>:doc:<id>        a document (without `drafts.`)
//   separe:<pid>:routes | :redirects | :dictionary
//   separe:<pid>:plugin:<name>   a plugin's routes; plugin tags become separe:<pid>:<tag>
//   separe:<pid>:asset:<sha1>    an asset file (/images, /files, /thumbs)
// Project ids never contain `:`, so the root of any tag is its first two segments.

/** The project's root tag, `separe:<projectId>`. */
export const projectTag = (projectId: string) => `separe:${projectId}`
/** A tag in the project's namespace: `separe:<projectId>:<rest>`. */
export const projectScoped = (projectId: string, rest: string) => `separe:${projectId}:${rest}`
export const datasetTag = (projectId: string, dataset: string) => projectScoped(projectId, `ds:${dataset}`)
export const untypedTag = (projectId: string) => projectScoped(projectId, 'untyped')
export const typeTag = (projectId: string, type: string) => projectScoped(projectId, `type:${type}`)
export const docTag = (projectId: string, id: string) => projectScoped(projectId, `doc:${id.replace(/^drafts\./, '')}`)
export const pluginTag = (projectId: string, plugin: string) => projectScoped(projectId, `plugin:${plugin}`)
/** H (0.15): the CDN cache tag of an asset file, on /images, /files and /thumbs responses; purged when the file is deleted. */
export const assetCacheTag = (projectId: string, sha1: string) => projectScoped(projectId, `asset:${sha1}`)
/** A tag a plugin passes (`api.cache({ tags })`), moved into the project's namespace; a leading `separe:` is dropped. */
export const pluginCustomTag = (projectId: string, tag: string) => projectScoped(projectId, tag.replace(/^separe:/, ''))
/** True when `tag` is the project's root tag or lies in its namespace. */
export const inProject = (projectId: string, tag: string) => tag === projectTag(projectId) || tag.startsWith(`${projectTag(projectId)}:`)

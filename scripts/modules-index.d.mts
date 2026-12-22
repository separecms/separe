// Types for scripts/modules-index.mjs (used by test/modules-index.test.ts).
export declare const INDEX_FORMAT: number
export declare const MODULES_INDEX: string
export declare const PLUGINS_INDEX: string
export declare const DOCS_URL: string
export type Read = (path: string) => string | null
export interface DocsLink { page: string; path: string | null; url: string }
export interface ModuleChangelogEntry { version: string; date: string; notes: string; entries: { kind: string; text: string }[] }
export interface ModuleIndexEntry {
  name: string; title: string; summary: string; description: string; whenOff: string; offSummary: string; category: string
  requires: string[]; defaultOn: boolean; instanceOnly: boolean; manage: { label: string; path: string } | null; docs: DocsLink | null
  /** TES-891: the parts of the module, each with a switch in it */
  parts?: Pick<ModuleIndexEntry, 'name' | 'title' | 'summary' | 'description' | 'whenOff' | 'offSummary' | 'defaultOn' | 'docs'>[]
  changelog: ModuleChangelogEntry[]
}
export declare const WHOLE_MODULES: string[]
export interface ModulesIndex { format: number; kind: 'modules'; version: string; date: string; categories: { id: string; title: string; description: string }[]; modules: ModuleIndexEntry[] }
export interface PluginIndexEntry {
  name: string; title: string; description: string; version: string | null; icon: string | null; iconUrl: string | null; category: string | null
  author: { name: string; url?: string; email?: string } | null; license: string | null; keywords: string[]; homepage: string | null; docs: string | null
  compatibility: Record<string, unknown> | null; permissions: string[]; permissionPurposes: Record<string, string>
  network: { outbound: boolean; hosts: string[]; optionHosts: string[]; siteHosts: boolean; purposes: Record<string, string> }
  extensionPoints: string[]; provides: Record<string, unknown>; tools: { name: string; title: string; description: string | null }[]
  llm: 'required' | 'optional' | null; test: { title: string; description: string | null } | null; instanceOnlyOptions: string[]; firstParty: boolean
  settings: { id: string; title: string; description: string | null; scope: string; icon: string | null; component: boolean; tool: string | null; generated: boolean }[]
  origin: 'builtin' | 'bundled'; builtin: boolean; defaultEnabled: boolean; kinds: string[]; about: Record<string, unknown> | null; guide: DocsLink | null
  source: string; readme: boolean; changelog: { version: string; date: string | null; markdown: string }[]
}
export interface PluginsIndex { format: number; kind: 'plugins'; version: string; date: string; plugins: PluginIndexEntry[] }
export declare function docsLink(read: Read, docs: unknown): DocsLink | null
export declare function modulesIndex(o: { version: string; date: string; read: Read; previous?: unknown; release?: { version: string; date: string; notes: string; modules: Record<string, { kind: string; text: string }[]> } | null }): ModulesIndex
export declare function indexedPlugins(root: string): string[]
export declare function pluginEntry(root: string, name: string, read: Read): PluginIndexEntry
export declare function pluginsIndex(root: string, o: { version: string; date: string; read: Read }): PluginsIndex
export declare function buildIndexes(root: string, o?: { version?: string; date?: string; read?: Read; release?: { version: string; date: string; notes: string; modules: Record<string, { kind: string; text: string }[]> } | null; dir?: string }): { path: string; text: string }[]

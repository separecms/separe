// Types for scripts/release.mjs (used by test/release.test.ts).
export declare const SECTIONS: string[]
export declare function stripAttribution(line: string): string
export declare function parseFragment(text: string, name?: string): { sections: Record<string, string[]>; warnings: string[] }
export declare function fragmentFiles(dir: string): string[]
export declare function buildSection(version: string, date: string, fragments: { name: string; text: string }[], unreleased?: string, opts?: { allowEmpty?: boolean; where?: string }): { section: string; warnings: string[] }
export declare function insertSection(changelog: string, version: string, section: string): string
export declare function unreleasedEntries(changelog: string): string
export declare function sectionOf(changelog: string, version: string): string | null
export declare const PACKAGE_MANIFESTS: string[]
export declare function bumpPackageText(text: string, version: string): string
export declare function release(root: string, version: string, opts?: { date?: string; dryRun?: boolean }): {
  version: string; date: string; section: string; page: { path: string; text: string }; warnings: string[]; files: string[]
  bumped: { path: string; before: string }[]; commands: string[]
  /** TES-753: this release's entries per module (fragments tagged `Module:`), and the index files it writes. */
  modules: Record<string, ModuleChangeEntry[]>; indexes: string[]
  plugins: { name: string; title: string; before: string | null; version: string; level: string; section: string; newChangelog: boolean; files: string[]; paths: string[] }[]
}
export declare const SDK_VERSION_FILE: string
export declare function bumpSdkVersionText(text: string, version: string): string
export declare const README_FILE: string
export declare function bumpReadmeText(text: string, version: string): string
// TES-419: plugin versions and changelogs.
export type BumpLevel = 'minor' | 'patch'
export interface PluginReleasePlan {
  name: string; title: string; before: string | null; version: string; level: BumpLevel | 'first'; section: string; warnings: string[]
  newChangelog: boolean; files: string[]; writes: { path: string; text: string }[]
}
export declare const PLUGINS_DIR: string
export declare const REPOSITORY_URL: string
export declare function pluginNames(root: string): string[]
export declare function pluginChangelogHeader(name: string, title?: string): string
export declare function bumpLevel(fragments: { name: string; text: string }[]): BumpLevel | null
export declare function compareVersions(a: string, b: string): number
export declare function bumpVersion(version: string, level: BumpLevel): string
export declare function latestVersion(changelog: string): string | null
export declare function setJsonVersion(text: string, version: string): string
export declare function planPluginRelease(root: string, name: string, date: string): PluginReleasePlan | null
export declare function tutorialCopies(root: string, rel: string, version: string): { path: string; text: string }[]
export declare function pluginsSection(plans: PluginReleasePlan[], separeVersion: string): string
// Two levels (0.55): the fragments' summaries in CHANGELOG.md, their bodies in docs/releases/<version>.md.
export interface SummaryEntry { kind: string; text: string }
export declare const RELEASES_DIR: string
export declare function parseSummary(text: string): { found: boolean; entries: SummaryEntry[]; rejected: string[]; body: string }
export declare function buildSummary(version: string, date: string, fragments: { name: string; text: string }[], unreleased?: string, opts?: { allowEmpty?: boolean; plugins?: string }): string
export declare function detailsLink(version: string): string
export declare function rebaseLinks(md: string, fromDir: string, toDir: string, fix?: (path: string, anchor: string | undefined) => { path: string; anchor?: string } | null | undefined): string
// TES-479: fragment links in any of their forms, and the links a release would write broken.
export declare function fragmentLinkResolver(exists: (path: string) => boolean, dirs: string[]): (path: string, anchor: string | undefined) => { path: string; anchor?: string } | undefined
export declare function brokenLinks(md: string, file: string, read: (path: string) => string | null): string[]
export declare function releasePage(version: string, date: string, body: string, fix?: (path: string, anchor: string | undefined) => { path: string; anchor?: string } | null | undefined): string
export declare function releasesIndexHeader(date: string): string
export declare function addToReleasesIndex(index: string, version: string, date: string): string
export declare function absoluteLinks(md: string, version: string): string
/** 0.84: the upgrade-test reminder printed by a release (null without git or a previous tag). */
export declare function upgradeReminder(root: string, version: string): string[] | null
// TES-753: `Module:` tags in fragments.
export interface ModuleChangeEntry { kind: string; text: string }
export declare function parseModuleTag(text: string): { found: boolean; names: string[]; unknown: string[]; text: string }
export declare function moduleTagProblems(fragments: { name: string; text: string }[]): string[]
export declare function moduleEntries(fragments: { name: string; text: string }[], version: string, fix?: (path: string, anchor: string | undefined) => { path: string; anchor?: string } | null | undefined): Record<string, ModuleChangeEntry[]>

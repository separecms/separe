// Types for scripts/publish-skills.mjs (used by test/publish-skills.test.ts).
export declare const REPO_URL: string
export declare function filesUnder(dir: string): string[]
export declare function buildSkillsTree(outDir: string, opts?: { skillsDir?: string }): { skills: string[]; range: string; files: string[]; problems: string[] }
export declare function compareVersions(a: string, b: string): number
export declare function validateTree(dir: string): string[]
export interface TreeDiff { added: { file: string; lines: number }[]; changed: { file: string; plus: number; minus: number }[]; removed: { file: string }[]; unchanged: number }
export declare function diffTrees(before: string | null, after: string): TreeDiff
export declare function formatDiff(d: TreeDiff, label: string): string
export declare function pushMirror(opts?: { repo?: string; allowUntagged?: boolean; log?: (s: string) => void }): { tag: string; skills: string[]; files: string[] }

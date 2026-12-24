import { createContext, useContext } from 'react'
import type { Dataset, Locale, ModuleName, ModuleState, Project, Role, SchemaDef, Site } from './types'
import type { ProjectApi } from './api'
import type { OrgRef } from './organizations'

export type TranslateMode = 'translate' | 'copy' | 'ignore'

export interface ProjectCtxValue {
  pid: string
  ds: string
  papi: ProjectApi
  project: Project
  role: Role
  perms: Set<string>
  can: (perm: string) => boolean
  datasets: Dataset[]
  dataset?: Dataset
  /** The resolved schema the desk and editor render (taxonomies with their term fields, term references marked). */
  schema: SchemaDef
  /** The schema exactly as stored (the Schema screen's code and raw JSON). */
  storedSchema: SchemaDef
  /** 0.17: "code" (deployed from the site's separe.config.ts; read-only here) or "live" (edited in the Studio or over MCP). */
  schemaOwner: 'code' | 'live'
  schemaVersion: number
  /**
   * TES-343: `legacy` = pre-0.17 schema shapes the server reads in the current ones (stored on the next save);
   * `structureProblems` = Structure items pointing at document types the schema lacks (Content skips them).
   */
  schemaNotices: { structureProblems: { path: string; type: string }[] }
  /** TES-247: per document-i18n type, what translation does with each top-level field. */
  translateModes: Record<string, Record<string, TranslateMode>>
  locales: Locale[]
  defaultLocale: string
  /** WS-B: custom role name, and type scope checks (true when unrestricted). */
  customRole?: { id: string; name: string }
  canReadType: (type: string) => boolean
  canWriteType: (type: string) => boolean
  /** TES-583: may this person make new documents of the type? As canWriteType, less what their write limit rules out. */
  canCreateType: (type: string) => boolean
  /** TES-583: may this person change the field? False when their limit lists other fields. */
  canWriteField: (name: string) => boolean
  /** TES-583: a limit on fields leaves actions on a whole document (unpublish, Trash) to others. */
  fieldsOnly: boolean
  /** The role has a limit on changes. An agent's call runs as the agent, so this person decides only those of an agent with the same limits. */
  limited: boolean
  /** TES-583: may this person change texts in the language? False when their limit lists other languages. */
  canWriteLocale: (id: string) => boolean
  /** TES-583: what a new document of the type starts with, so that it is inside the person's write limit. */
  startValues: (type: string) => Record<string, unknown>
  /** TES-684: the type's lock (null: no lock or override). */
  typeLock: (type: string) => import('./type-locks').TypeLockView | null
  /** TES-684: documents of the type are read-only now (locked, and not in a temporary unlock). */
  typeLocked: (type: string) => boolean
  /** WS-C: configured sites, the site switcher value (null = all sites) and its setter. */
  sites: Site[]
  site: string | null
  setSite: (site: string | null) => void
  /** 0.17 (WS-C): is an optional module on for this project? (src/modules.ts; off by default) */
  /** Where the module's state comes from (default, env, instance, or project for a per-project override). */
  moduleSource: (name: ModuleName) => ModuleState['source'] | undefined
  moduleOn: (name: ModuleName) => boolean
  /** 0.18: the project's organization (servers without organizations: undefined). */
  organization?: OrgRef
  /** 0.18: the organization is suspended, so the project is read-only (`can` grants only read permissions). */
  suspended: boolean
  /** TES-894: like `can`, for what only takes access away (revoking, removing people): also in a suspended organization. */
  canTakeAway: (permission: string) => boolean
  /** TES-830: the project's brand and the effective one (GET /v1/projects/:pid `brand`). */
  brand?: import('./branding').BrandView
  /** QQ: the server's upload limits in MB (SEPARE_MAX_IMAGE_MB, SEPARE_MAX_FILE_MB), when the server sends them. */
  mediaLimits?: { maxImageMb: number; maxFileMb: number }
  /** TES-417: the project API's addresses (site address, project host), when the server sends them. */
  api?: import('./types').ProjectApiInfo
  /** Build a path inside the current project/dataset. */
  to: (...segs: (string | undefined)[]) => string
}
export const ProjectCtx = createContext<ProjectCtxValue | null>(null)
export const useProject = () => {
  const v = useContext(ProjectCtx)
  if (!v) throw new Error('useProject outside a project')
  return v
}
export const useOptionalProject = () => useContext(ProjectCtx)

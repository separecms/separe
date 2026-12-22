// Schema definition format (see internal/ARCHITECTURE.md §4).
import type { FormOptions, Visibility } from '../forms/types.ts'
import type { ConditionalFlag } from './fields/shared/conditions.ts'
import type { EditorOption } from '../editor/expand.ts'

/** The 0.2 built-in field types. WS-L: the authoritative list is the field type registry (src/schema/fields/registry.ts). */
export const FIELD_TYPES = [
  'string', 'text', 'number', 'boolean', 'date', 'datetime', 'url', 'email', 'slug',
  'reference', 'array', 'object', 'image', 'file', 'block', 'color', 'geopoint', 'json',
] as const
export type FieldType = (typeof FIELD_TYPES)[number]

/** WS-L: a collapsible group of fields in the editor (`fieldset` on a field names one). */
export interface Fieldset { name: string; title: string; description?: string; collapsible?: boolean; collapsed?: boolean; columns?: number
  /** TES-858, fieldsets of document types: "private" makes every field in it private (src/schema/private-fields.ts). */
  visibility?: Visibility }

export interface Rule {
  /** TES-517 C8: `true`, or a condition: required only while it holds. */
  required?: ConditionalFlag
  min?: number | string
  max?: number | string
  length?: number
  regex?: string
  regexName?: string
  invert?: boolean
  integer?: boolean
  unique?: boolean
  level?: 'error' | 'warning'
  message?: string
}

export interface CustomRule { expr: string; message: string; level?: 'error' | 'warning' }

/** WS-A: a named validator contributed by a plugin: { "plugin": "<plugin>.<validator>", "options"?: {...} }. */
export interface PluginRule { plugin: string; options?: Record<string, unknown>; level?: 'error' | 'warning'; message?: string }

export interface FieldDef {
  name: string
  type: string
  title?: string
  description?: string
  /** The editor tab(s) the field shows on: a group name, or TES-859 a list of them (one value on every tab). */
  group?: string | string[]
  /**
   * TES-517 C8 (as in Sanity): `true` never shows the field in the Studio (it is still validated); a condition hides it
   * while the condition holds, and a field hidden by its condition is not validated (its value is kept).
   */
  hidden?: ConditionalFlag
  /** `true`, or a condition: read-only in the Studio while it holds. */
  readOnly?: ConditionalFlag
  deprecated?: { reason: string }
  initialValue?: unknown
  localized?: boolean
  options?: Record<string, unknown>
  validation?: Rule | Rule[] | (Rule | CustomRule | PluginRule)[]
  fields?: FieldDef[]
  of?: MemberDef[]
  to?: { type: string }[]
  /** TES-482 (N3), the `mention` member of a block: people can be mentioned too ({ _type: "mention", user }); without `to`, only people. */
  people?: boolean
  weak?: boolean
  /** WS-I: allow a strong reference from a public type to a private type (it dereferences to null for anonymous readers). */
  allowPrivateRef?: boolean
  // 0.17: set on the expanded schema only, on references to a taxonomy (and arrays of them); see src/taxonomy/expand.ts.
  /** Expanded schema: the taxonomy this reference (or array of references) picks terms from. */
  taxonomy?: string
  /** `user`: several members. Expanded schema: an array of term references. */
  multiple?: boolean
  /** Expanded schema: from `options.allowCreate` of a term reference. */
  allowCreate?: boolean
  /** Expanded schema: from `options.leafOnly` of a term reference. */
  leafOnly?: boolean
  /** `user` (multiple): item count bounds. */
  min?: number
  max?: number
  /**
   * TES-483: who may read the field's value in the profile type (the object type with `profile: true`): "public"
   * (the website, when the profile is public in the project), "members" (people signed in to the Studio; the default)
   * or "private" (the person and administrators). No effect in other types.
   */
  audience?: 'public' | 'members' | 'private'
  /**
   * TES-858, top-level fields of document types: "private" keeps the value from anonymous readers, websites and tokens
   * without `content:private-fields` (src/schema/private-fields.ts). A field in a private group or fieldset is private
   * too; it cannot be "public" there. Default "public".
   */
  visibility?: Visibility
  // WS-L field-level additions (docs/reference/schema/fields.md#field-definition)
  /** Editor grid width: "1/4" | "1/3" | "1/2" | "2/3" | "3/4" | "full" (default). */
  width?: string
  /** Name of a fieldset declared on the enclosing type or object. */
  fieldset?: string
  placeholder?: string
  /** Object-like fields: collapsible fieldsets for their sub-fields. */
  fieldsets?: Fieldset[]
  icon?: string
  /**
   * TES-482, top-level `reference` fields and arrays of references of document types: the relation also shows on each
   * target type as a computed, read-only field of this name (Notion's "Show on"). Nothing is stored on the target.
   */
  inverse?: { name: string; title?: string }
  /** Expanded schema, `inverse` fields only: the reference field this field is the other side of. */
  from?: { type: string; path: string; multiple?: boolean; /** TES-569: a byline: the reference sits in each item's `person` */ via?: string }
  /** Expanded schema, `inverse` fields only: the GROQ-lite expression that lists the documents (inside a projection of the target). */
  groq?: string
  /**
   * TES-482 (N2), expanded schema, rollups and formulas: what the value is (`string`, `number`, `boolean`, `date`; `list`
   * for a rollup's show_original). `groq` is then the compiled expression, in a projection of the document. Formulas
   * declare it in `options.returns`.
   */
  returns?: string
}

// WS-G page builder: presentation metadata on array members (see src/schema/pagebuilder.ts).
export interface MemberPreview { image?: string; description?: string; category?: string }
export interface MemberPreset { title: string; value: Record<string, unknown>; description?: string; image?: string }

export type MemberDef = Omit<FieldDef, 'name'> & {
  name?: string
  /** WS-G: thumbnail, description and category shown in the Studio's section picker. */
  preview?: MemberPreview
  /** WS-G: pre-filled starting points offered in the section picker. */
  presets?: MemberPreset[]
}

export interface TypeDef {
  name: string
  type: 'document' | 'object'
  title?: string
  description?: string
  /** true: one document (id = type name). WS-C "perSite": one per site, id `<type>--<siteId>`. */
  singleton?: boolean | 'perSite'
  /** WS-C: documents carry `_sites: string[]` (project site ids). */
  siteScoped?: boolean
  /** WS-C: "document" = each translation is its own document with `_lang` / `_translationOf`. Default "field" (localized fields). */
  i18n?: 'field' | 'document'
  /** TES-247: document-level i18n only. Fields with `options.translate: "copy"` stay in sync from the source document on save (per field `_syncUnlinked` opts out). */
  translationSync?: boolean
  icon?: string
  /** TES-858: `visibility: "private"` on a group of a document type makes every field in it private. */
  groups?: { name: string; title: string; default?: boolean; visibility?: Visibility }[]
  /** WS-L: collapsible fieldsets (fields join one with `fieldset`). */
  fieldsets?: Fieldset[]
  fields: FieldDef[]
  /**
   * `select` builds list rows and cards. 2026-11-22, object types: `image`, `description` and `category` are the
   * section picker's thumbnail, line and tab, inherited by every array member that lists the type (page builder).
   */
  preview?: { select?: { title: string; subtitle?: string; media?: string } } & MemberPreview
  /** 2026-11-22, object types: the section picker's presets, inherited by every array member that lists the type. */
  presets?: MemberPreset[]
  orderings?: { name: string; title: string; by: { field: string; direction: 'asc' | 'desc' }[] }[]
  validation?: (CustomRule | PluginRule)[]
  /**
   * TES-483: marks the object type that defines the project's custom profile fields (the profiles module; one per
   * schema). Its fields are edited on a person's profile, validated like a document's, and read with the profile;
   * each field's `audience` says who sees it.
   */
  profile?: boolean
  /**
   * TES-866, object types: how the type builder offers the type under **Add a field**. `false`: not at all (a part of
   * another type). An object: its line and search words, the tab its field goes to, and `singleton: true` for a type
   * that only makes sense on a singleton (site settings). Editing and validation do not read it.
   */
  palette?: false | { description?: string; keywords?: string; tab?: string; singleton?: boolean }
  /** WS-I: "private" documents are never returned to anonymous readers, even in public datasets. Default "public". */
  visibility?: Visibility
  /**
   * TES-455: each document may be public or private (system field `_visibility`); `visibility` is the default of its
   * documents. Not on form types. src/content/visibility.ts decides; the visibility action changes it.
   */
  perDocumentVisibility?: boolean
  /** WS-I: public form intake (POST /p/:pid/v1/forms/:dataset/:type). Form types must be private. */
  form?: FormOptions
  /** WS-A: set on types contributed by a plugin (read-only marker; stripped on save). */
  plugin?: string
  /**
   * WS-H, 0.17: a taxonomy (categories, regions, code lists). Its documents are terms with built-in title, slug, code,
   * description, parent (hierarchical), order; references to it accept term ids, slugs or codes (src/taxonomy/expand.ts).
   */
  taxonomy?: { hierarchical?: boolean; maxDepth?: number }
  /**
   * 0.37 (K1, TES-375): a page tree (knowledge bases, docs, handbooks). Pages get a built-in `parent` reference to the
   * same type and, when orderable (default), a hidden `order` number (src/tree/expand.ts); cycles and maxDepth are
   * validated, deleting a page with child pages is refused (src/tree/service.ts re-parents them on request).
   */
  tree?: { maxDepth?: number; orderable?: boolean }
  /**
   * 0.43 (TES-413): the featured image (src/schema/featured.ts). `true` adds a built-in image field `featuredImage`
   * (hotspot, alt); a field name marks an existing top-level image field; the object form adds `required` and `title`.
   * The expanded schema carries `{ field }`. The Studio shows it at the top of the editor and as the document's media;
   * the SEO plugin uses it as the share image after seo.ogImage.
   */
  featuredImage?: boolean | string | { field?: string; required?: boolean; title?: string }
  /**
   * 0.54 (TES-443): Notion-style pages (src/editor/expand.ts). `mode: "document"` shows a cover, an emoji icon, a large
   * title, the properties and the body full width; `icon` and `cover` add built-in fields. The
   * expanded schema carries the option with its defaults resolved (title, body, properties).
   */
  editor?: EditorOption
  /**
   * TES-480, document types: reusable groups (object types) whose fields are spread into this type, after its own
   * fields. The values are top-level fields of the document (`metaTitle`, not `seo.metaTitle`). An entry is the group's
   * name or `{ type, group?, fieldset? }` (a tab or fieldset of this type for the group's fields). src/taxonomy/expand.ts.
   */
  include?: (string | { type: string; group?: string | string[]; fieldset?: string })[]
  /** 0.29: document-type options (src/schema/dates.ts). */
  options?: TypeOptions
  /**
   * TES-560: AI rules of a document type (src/ai/provenance.ts). `requireHumanReview: true`: a version an AI agent wrote
   * or changed is published only after a person reviewed it (409 human_review_required on every publish path).
   */
  ai?: { requireHumanReview?: boolean }
}

/** 0.29: per-type publishing options of a document type. */
interface TypeOptions {
  /**
   * Fields the publish action maintains. `published` (a date or datetime field) is set to the publish time when it is
   * empty and never overwritten; `updated` (a datetime field) is set on every publish unless the publish is a minor change.
   * TES-501: `planned` (a date or datetime field) holds when a draft is planned or due; the publishing calendar reads and
   * moves it, publishing leaves it alone. Without it a draft's `published` field is its planned date.
   */
  dates?: { published?: string; updated?: string; planned?: string }
  /** false: no single-document schedules for this type (the Studio hides Schedule; the API answers scheduling_disabled). Default true. */
  schedule?: boolean
  /**
   * TES-623: false turns off the private comment threads of this type's documents. With the comments module on, every
   * document type except forms has them. Comments are stored outside the content: they never reach GROQ, history or websites.
   */
  comments?: boolean
  /**
   * TES-684: true locks the type: every write to its documents is refused for everyone (409 document_type_locked) while
   * reads keep working. A project admin can unlock it in the Studio, also for a while (src/content/type-lock.ts).
   */
  locked?: boolean
  /**
   * TES-567: a corrections and updates log: a built-in array field (`corrections`, or the name in `field`) of `correction`
   * items `{ date, kind, text }`, newest first (src/schema/corrections.ts). The expanded schema carries `{ field }`.
   */
  corrections?: boolean | { field?: string }
  /**
   * TES-559: the name of a top-level datetime field: a document whose value there lies in the future cannot be published
   * before that time (409 embargoed on every publish path; scheduled publishes at or after it pass). src/content/embargo.ts
   */
  embargo?: string
  /** Plugin options (e.g. aiAssist), checked by their plugin. */
  [key: string]: unknown
}

export interface SchemaDefinition { types: TypeDef[] }

export interface ValidationIssue {
  path: string
  keyedPath: string
  code: string
  level: 'error' | 'warning'
  message: string
  hint?: string
  received?: unknown
  /** WS-G: an error inside a hidden array item, reported as a warning. */
  downgraded?: boolean
  /** TES-514, `reference_missing`: the reference is weak (it never blocks publishing). */
  weak?: boolean
  /** TES-709, `unknown_field`: the field names at that level. Only when the context asks (ValidationContext.expectedFields); never stored or answered. */
  expected?: string[]
  /** `unique` on a slug: a free value of the same field (`<slug>-2`, …). */
  suggestion?: string
}

export interface ValidationResult {
  valid: boolean
  errors: ValidationIssue[]
  warnings: ValidationIssue[]
  /** TES-514: more issues than the limit were found; the lists hold the first ones. */
  truncated?: boolean
}

export interface Locale { id: string; title: string }

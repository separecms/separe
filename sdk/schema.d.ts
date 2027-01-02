// separe/schema: typed schema-as-code helpers and the server plugin contract (plugin API 2, which loads API-1 plugins).
// The helpers are identity functions over the JSON schema format; the types below are the
// public, versioned plugin API (docs/reference/plugin-api.md). Additive changes keep the version; breaking ones bump it.
import type { Context, Hono } from 'hono'
import type { CountryCode } from './countries.js' // TES-445
// 0.15 (WS-G): website forms in code (sugar over defineType).
export type { FormDefinition, FormFieldSpec, FormSettings, FormType, InferFormValues } from './forms.js'

// ------------------------------------------------------------------------------------------------ schema format

export type FieldType =
  | 'string' | 'text' | 'number' | 'boolean' | 'date' | 'datetime' | 'url' | 'email' | 'slug'
  | 'reference' | 'array' | 'object' | 'image' | 'file' | 'block' | 'color' | 'geopoint' | 'json'
  // Value types Sanity has no primitive for (docs/reference/schema/field-types.md#field-types)
  | 'range' | 'embed' | 'link' | 'user' | 'time' | 'message'
  | 'video' // TES-386
  | 'audio' // audio-field
  | 'country' // TES-445
  | 'byline' // TES-569

export type Level = 'error' | 'warning'

/** Built-in constraints. Every key is optional; use an array of rules to give each its own level and message. */
export interface Rule {
  /** `true`, or a condition: required only while it holds. */
  required?: ConditionalFlag
  min?: number | string
  max?: number | string
  length?: number
  regex?: string
  regexName?: string
  invert?: boolean
  integer?: boolean
  /** Scalars: unique across documents. Arrays: no repeated items; arrays of references are unique unless `false`. */
  unique?: boolean
  level?: Level
  message?: string
}

/** GROQ-lite expression rule: `@` is the value, `^` the parent/document. */
export interface CustomRule { expr: string; message: string; level?: Level }

/** A named validator contributed by a plugin, e.g. `{ plugin: 'reading-time.length', options: { max: 2000 } }`. */
export interface PluginRule {
  plugin: `${string}.${string}`
  /** Passed to the validator as `ctx.ruleOptions`. */
  options?: Record<string, unknown>
  /** Default level for issues the validator returns without one (default `error`). */
  level?: Level
  /** Message used when the validator returns `false`. */
  message?: string
}

export type ValidationRule = Rule | CustomRule | PluginRule

// ------------------------------------------------------------------------------------------------ WS-L field layout & conditions

export type FieldWidth = '1/4' | '1/3' | '1/2' | '2/3' | '3/4' | 'full'
export type ConditionOp = '==' | '!=' | '>' | '>=' | '<' | '<=' | 'in' | 'notIn' | 'contains' | 'empty' | 'notEmpty' | 'matches'
/** `field`: a sibling name (`a.b` goes deeper), `^.name` (parent object) or `/a.b` (document root). */
export interface ConditionRule { field: string; op: ConditionOp; value?: unknown }
export type Condition = ConditionRule | { all: Condition[] } | { any: Condition[] } | { not: Condition }
/** `hidden`, `readOnly` and `validation.required`: `true` (always) or a condition (while it holds), as in Sanity. */
export type ConditionalFlag = boolean | Condition
export interface Fieldset { name: string; title: string; description?: string; collapsible?: boolean; collapsed?: boolean; columns?: number
  /** Fieldsets of document types: "private" makes every field in it private (see FieldBase.visibility). */
  visibility?: 'public' | 'private' }

/** Keys every field may set. */
export interface FieldBase {
  name: string
  title?: string
  description?: string
  /** Tab (type `groups`), or a list of tabs: the field shows on each of them, with one value. */
  group?: string | string[]
  /** `true`: never shown in the Studio (still validated). A condition: hidden, and not validated, while it holds. */
  hidden?: ConditionalFlag
  /** `true`, or a condition: read-only in the Studio while it holds. */
  readOnly?: ConditionalFlag
  deprecated?: { reason: string }
  initialValue?: unknown
  localized?: boolean
  validation?: ValidationRule | ValidationRule[]
  width?: FieldWidth
  /** A fieldset declared on the enclosing type or object. */
  fieldset?: string
  placeholder?: string
  /**
   * TES-483, fields of the profile type (`profile: true`): who reads the value. "public": the website, when the
   * profile is public; "members" (default): people signed in to the Studio; "private": the person and administrators.
   */
  audience?: 'public' | 'members' | 'private'
  /**
   * Top-level fields of document types: "private" keeps the value from anonymous readers, websites and tokens without
   * the permission `content:private-fields`. A field in a private group or fieldset is private too. Default "public".
   */
  visibility?: 'public' | 'private'
}

/** TES-247: what translation does with a field (default: `translate` for text-like fields, `copy` for the rest). */
export type TranslateMode = 'translate' | 'copy' | 'ignore'
/**
 * TES-432: how full-text search indexes a field. `false`: not indexed (nor anything inside it); `{ weight }` (1–10):
 * indexed with this weight, inherited by the fields inside it; `true`: indexed with the default weight (slugs, URLs,
 * emails, code and select values are only indexed this way). Defaults: the title 10, other top-level strings 5,
 * top-level text fields 2, rich text and nested fields 1.
 */
export type SearchFieldOption = boolean | { weight: number }
type Opts<T> = T & { component?: string; /** TES-247: translate | copy (kept in sync with `translationSync`) | ignore */ translate?: TranslateMode; /** TES-432: search weight */ search?: SearchFieldOption }
/** A list value: plain, or { value, title } (page-builder variants may add an image and a description for the visual picker). */
type ListEntry = string | { value: string; title?: string; image?: string; description?: string }
export type LinkKind = 'internal' | 'external' | 'email' | 'phone' | 'file' | 'anchor'
type Targets = { type: string }[]

/** A string. `options.list` restricts it to fixed values (Sanity): a dropdown, or radio buttons with `layout: 'radio'`. */
export interface StringField extends FieldBase { type: 'string'; options?: Opts<{ list?: ListEntry[]; layout?: 'dropdown' | 'radio'; direction?: 'horizontal' | 'vertical'; placeholder?: string; prepend?: string; append?: string }> }
export interface TextField extends FieldBase { type: 'text'; options?: Opts<{ rows?: number; list?: ListEntry[]; placeholder?: string }> }
export interface NumberField extends FieldBase { type: 'number'; options?: Opts<{ list?: (number | { value: number; title?: string })[]; prepend?: string; append?: string; step?: number }> }
export interface RangeField extends FieldBase { type: 'range'; options?: Opts<{ min?: number; max?: number; step?: number; prepend?: string; append?: string }> }
export interface EmailField extends FieldBase { type: 'email'; options?: Opts<{ placeholder?: string }> }
export interface UrlField extends FieldBase { type: 'url'; options?: Opts<{ scheme?: string[]; allowRelative?: boolean; placeholder?: string }> }
export interface SlugField extends FieldBase { type: 'slug'; options?: Opts<{ source?: string; maxLength?: number }> }
export interface ColorField extends FieldBase { type: 'color'; options?: Opts<{ alpha?: boolean; palette?: (string | { value: string; title?: string })[]; paletteOnly?: boolean }> }
export interface BooleanField extends FieldBase { type: 'boolean'; options?: Opts<{ layout?: 'switch' | 'checkbox'; onLabel?: string; offLabel?: string }> }
export interface ImageField extends FieldBase { type: 'image'; fields?: FieldDef[]; options?: Opts<{ hotspot?: boolean; accept?: string; /** TES-233: largest file in bytes */ maxSize?: number }> }
export interface FileField extends FieldBase { type: 'file'; fields?: FieldDef[]; options?: Opts<{ accept?: string; /** TES-233: largest file in bytes */ maxSize?: number }> }
/** `providers`: provider ids, host names, or the preset `social` (every social network, TES-388). */
export interface EmbedField extends FieldBase { type: 'embed'; options?: Opts<{ providers?: string[] }> }
/** TES-386: an uploaded video or (options.external) a YouTube, Vimeo, HLS, Mux or video file URL, with a poster, tracks and playback hints. */
export interface VideoField extends FieldBase { type: 'video'; fields?: FieldDef[]; options?: Opts<{ /** true: any external source; a list: only those */ external?: boolean | Array<'youtube' | 'vimeo' | 'mux' | 'hls' | 'url'>; accept?: string; maxSize?: number }> }
/** audio-field: an uploaded audio file with a title, cover image, duration and chapters. */
export interface AudioField extends FieldBase { type: 'audio'; fields?: FieldDef[]; options?: Opts<{ /** default: any audio type */ accept?: string; /** bytes */ maxSize?: number; /** seconds */ maxDuration?: number; /** false hides the cover image (default true) */ cover?: boolean }> }
/** A reference. To a taxonomy (a document type with `taxonomy`), writes accept term ids, slugs or codes; leafOnly / allowCreate tune the term picker. */
export interface ReferenceField extends FieldBase { type: 'reference'; to: Targets; weak?: boolean; allowPrivateRef?: boolean; /** A two-way relation: each target type shows this relation as a computed, read-only field of this name (top-level fields of document types). */ inverse?: InverseOption; options?: Opts<{ filter?: string; filterParams?: Record<string, unknown>; leafOnly?: boolean; allowCreate?: boolean }> }
/** TES-569: several people with roles, in display order (`[{ _key, _type: 'bylineCredit', person, role }]`); the first author is the lead author. */
export interface BylineField extends FieldBase { type: 'byline'; to: Targets; weak?: boolean; /** A two-way relation: each target type lists the documents that credit it. */ inverse?: InverseOption; options?: Opts<{ /** Roles besides author, photos, editing and contributor. */ roles?: Array<string | { title: string; value: string }> }> }
export interface LinkField extends FieldBase { type: 'link'; /** internal links: allowed target types (default all). */ to?: Targets; options?: Opts<{ kinds?: LinkKind[]; text?: 'optional' | 'required' | 'none' }> }
export interface UserField extends FieldBase { type: 'user'; multiple?: boolean; min?: number; max?: number; options?: Opts<{ roles?: string[] }> }
export interface DateField extends FieldBase { type: 'date'; options?: Opts<{ min?: string; max?: string; displayFormat?: string }> }
export interface DatetimeField extends FieldBase { type: 'datetime'; options?: Opts<{ min?: string; max?: string; displayFormat?: string; timeStep?: number }> }
export interface TimeField extends FieldBase { type: 'time'; options?: Opts<{ seconds?: boolean; step?: number; min?: string; max?: string }> }
/**
 * The map field. `geometry` "point" (default) stores `{ _type: "geopoint", lat, lng, … }`; "points", "line", "polygon"
 * and "any" store a GeoJSON geometry (MultiPoint, LineString, Polygon, or any of Point/MultiPoint/LineString/Polygon).
 * `bounds` limits the map and the stored positions.
 */
export interface GeopointField extends FieldBase { type: 'geopoint'; options?: Opts<{ geometry?: 'point' | 'points' | 'line' | 'polygon' | 'any'; search?: boolean; defaultCenter?: { lat: number; lng: number }; defaultZoom?: number; bounds?: { west: number; south: number; east: number; north: number } }> }
/** TES-445: an ISO 3166-1 alpha-2 code ("SK"). `countries` limits the choice, `exclude` removes codes, `priority` pins codes at the top of the picker. */
export interface CountryField extends FieldBase { type: 'country'; options?: Opts<{ countries?: CountryCode[]; exclude?: CountryCode[]; priority?: CountryCode[] }> }
export interface ObjectField extends FieldBase { type: 'object'; fields: FieldDef[]; fieldsets?: Fieldset[]; options?: Opts<{ layout?: 'block' | 'row' | 'table'; collapsible?: boolean; collapsed?: boolean; columns?: number }> }
export interface MessageField extends FieldBase { type: 'message'; /** Markdown shown to editors. */ description: string; options?: { tone?: 'info' | 'warning' | 'success' } }
/**
 * An array (Sanity). Rows: of one named object; a page builder: of several named objects; several references: of
 * reference; a gallery: of image with `layout: 'grid'`; checkboxes: of string with `options.list`; tags: `layout: 'tags'`.
 */
export interface ArrayField extends FieldBase { type: 'array'; of: MemberDef[]; /** An array of references: a two-way relation (see ReferenceField.inverse). */ inverse?: InverseOption; options?: Opts<{ layout?: 'tags' | 'grid' | 'list'; list?: ListEntry[]; visibility?: boolean
  /** 0.44 (TES-424): one item is primary (top-level arrays of references): adds a built-in reference field, `categories` → `primaryCategory`. */
  primary?: boolean | { title?: string; field?: string } }> }
export interface JsonField extends FieldBase { type: 'json'; options?: Opts<Record<string, unknown>> }
/** TES-482 (N2): what a rollup calculates over the related documents. */
export type RollupCalc = 'count' | 'count_values' | 'sum' | 'avg' | 'min' | 'max' | 'earliest' | 'latest' | 'percent_checked' | 'percent_empty' | 'show_original'
/**
 * TES-482 (N2): a computed property over the documents of a relation (nothing is stored). `relation`: a reference field,
 * an array of references or an inverse relation of the type; `property`: a field of the related type (count needs none);
 * `where`: a GROQ-lite condition on the related document (`^` is this one). No rollup of a rollup.
 */
export interface RollupField extends FieldBase { type: 'rollup'; options: { relation: string; calc: RollupCalc; property?: string; where?: string } }
/**
 * TES-482 (N2): a computed property (nothing is stored): a GROQ-lite expression over the document's own fields, its
 * rollups, other formulas and inverse relations. `returns` is what it gives.
 */
export interface FormulaField extends FieldBase { type: 'formula'; options: { expression: string; returns: 'string' | 'number' | 'boolean' | 'date' } }

/** Field definitions by type: `defineField` checks a field against the entry for its `type`. */
export interface FieldTypeMap {
  string: StringField; text: TextField; number: NumberField; range: RangeField; email: EmailField; url: UrlField; slug: SlugField; color: ColorField
  boolean: BooleanField
  image: ImageField; file: FileField; embed: EmbedField
  video: VideoField
  audio: AudioField
  reference: ReferenceField; byline: BylineField; link: LinkField; user: UserField
  date: DateField; datetime: DatetimeField; time: TimeField; geopoint: GeopointField; country: CountryField
  object: ObjectField; message: MessageField
  array: ArrayField; json: JsonField
  rollup: RollupField; formula: FormulaField
}
/** The typed definition for a type name; object types and plugin types use the generic FieldDef. */
/** The other side of a relation: the name (and title) of the computed field each target type gets. Nothing is stored there. */
export interface InverseOption { name: string; title?: string }

/**
 * Link kinds of a Portable Text block member (`{ type: 'block', options: { links } }`): `internal` turns on links to
 * documents of the listed types (`true`: any type), `external: false` turns URL links off. Default: URLs only.
 */
export interface BlockLinks { internal?: boolean | { to?: Targets; filter?: string; filterParams?: Record<string, unknown> }; external?: boolean }

/**
 * An inline mention of a document (or, with `people: true`, of a person) inside rich text, declared in a block member's `of`:
 * `{ type: 'block', of: [{ type: 'mention', to: [{ type: 'post' }] }] }`. Without `to`, `people: true` mentions people only.
 */
export interface MentionMember { type: 'mention'; to?: Targets; /** People can be mentioned too (`{ _type: 'mention', user }`). */ people?: boolean; options?: { filter?: string; filterParams?: Record<string, unknown> } }

/** A stored mention: a weak reference without a title (read it with `@->title`); `block` names one block of the target. */
export interface MentionValue { _type: 'mention'; _key: string; _ref: string; _weak?: boolean; block?: string }
/** A stored mention of a person: the user id only (null for anonymous readers); the name is read when the text is shown. */
export interface PersonMentionValue { _type: 'mention'; _key: string; user: string | null }
/** A stored link to a document (a markDef of a block); `block` names one block of the target. */
export interface InternalLinkValue { _type: 'link'; _key: string; kind: 'internal'; reference: { _type: 'reference'; _ref: string; _weak?: boolean }; block?: string }

export type FieldDefFor<T extends string> = T extends keyof FieldTypeMap ? FieldTypeMap[T] : FieldDef
export type KnownFieldDef = FieldTypeMap[keyof FieldTypeMap]

// Stored value shapes of the WS-L types (typegen emits the same interfaces).
export interface LinkValue { _type?: 'link'; kind: LinkKind; reference?: { _type: 'reference'; _ref: string }; href?: string; text?: string; newTab?: boolean; anchor?: string }
export interface UserRef { _type: 'userRef'; id: string }
export interface EmbedValue { _type?: 'embed'; url: string; provider?: string; title?: string; thumbnailUrl?: string; thumbnailWidth?: number; thumbnailHeight?: number; html?: string; width?: number; height?: number; fetchedAt?: string; authorName?: string; authorHandle?: string; authorUrl?: string; text?: string; publishedAt?: string; postId?: string }
export type { VideoValue } from './video.js' // TES-386
export type { AudioValue } from './audio.js' // audio-field

/** The generic field definition (any type name, all keys optional). */
export interface FieldDef extends Omit<FieldBase, 'validation' | 'width'> {
  name: string
  type: FieldType | (string & {})
  width?: FieldWidth | (string & {})
  title?: string
  description?: string
  group?: string | string[]
  hidden?: ConditionalFlag
  readOnly?: ConditionalFlag
  deprecated?: { reason: string }
  initialValue?: unknown
  localized?: boolean
  /** Type specific options. `options.component` picks a Studio plugin input by name. */
  options?: Record<string, unknown> & { component?: string }
  validation?: ValidationRule | ValidationRule[]
  fields?: FieldDef[]
  /** array: member types. */
  of?: MemberDef[]
  to?: { type: string }[]
  weak?: boolean
  /** Reference fields and arrays of references: a two-way relation shown on the target types. */
  inverse?: InverseOption
  multiple?: boolean
  min?: number
  max?: number
  fieldsets?: Fieldset[]
  /** 0.30, plugin options only: a top-level option that takes a value per site (stored in the `sites` option). */
  perSite?: boolean
}

export type MemberDef = Omit<FieldDef, 'name'> & {
  name?: string
  /** Page builder sections (array members): picker thumbnail and text, or the Studio list preview (`select`). */
  preview?: { image?: string; description?: string; category?: string; select?: Record<string, string> }
  presets?: { title: string; value: Record<string, unknown>; description?: string; image?: string }[]
}

/** 0.54: the `editor` option of a document type (Notion-style pages). */
/**
 * A panel of the editor: a titled group of top-level fields that folds, in the sidebar (the default) or below the
 * article or the form (docs/reference/schema/types.md#article-layout-and-panels).
 */
export interface EditorPanel {
  /** A letter, then letters, digits, `_` or `-`; unique in the type. */
  name: string
  /** Default: from the name ("seoAndSharing" → "Seo and sharing"). */
  title?: string
  /** Default `'sidebar'`. */
  position?: 'sidebar' | 'below'
  /** The tabs (groups) it shows on. Default: a sidebar panel on every tab, a panel below on its fields' tabs. */
  group?: string | string[]
  /** Top-level fields, in order; a field is in one panel at most. */
  fields: string[]
  /** Starts folded. Default false. */
  collapsed?: boolean
  description?: string
}

export interface EditorOption {
  /**
   * `'form'` (the default): the fields in a form. `'article'`: a writing canvas (the title as a large heading, the lead
   * and the body in a reading column) with a sidebar. `'document'`: a Notion-style page.
   */
  mode?: 'form' | 'article' | 'document'
  /** Article and document mode: the title field (a string field). The resolved schema has `null` when the type has none. */
  title?: string | null
  /** Article and document mode: the Portable Text field that is the text (`null` in the resolved schema: none). */
  body?: string | null
  /** Article mode: the standfirst under the title (a string or text field); `null` for none (the default). */
  lead?: string | null
  /** Article mode: the image at the top of the sidebar (an image field). Default: the featured image; `null` for none. */
  image?: string | null
  /** Article and form mode: panels of fields in the sidebar or below the article or the form. */
  panels?: EditorPanel[]
  properties?: string[]
  icon?: boolean
  cover?: boolean
  /**
   * Mentions (`@`) and links to documents in the body: `true` for every document type except form submission types and
   * singletons, or `{ to }` for the listed types. Adds the mention member and internal links to the body's block member.
   * People can be mentioned in a `mode: 'document'` body by default; `{ people: false }` (or `false`) turns that off.
   */
  mentions?: boolean | { to?: Targets; people?: boolean }
}

export interface TypeDef {
  name: string
  type: 'document' | 'object'
  title?: string
  description?: string
  /** true: one document (id = type name); "perSite": one per site. */
  singleton?: boolean | 'perSite'
  /** Documents carry `_sites` (the project's site ids). */
  siteScoped?: boolean
  /** "document": one document per language (`_lang`, `_translationOf`). Default "field" (localized fields). */
  i18n?: 'field' | 'document'
  /** TES-247 (with `i18n: 'document'`): fields with `options.translate: 'copy'` stay in sync from the source document on save. */
  translationSync?: boolean
  /** "private": never returned to anonymous readers (form submissions). With `perDocumentVisibility`: the default of its documents. */
  visibility?: 'public' | 'private'
  /**
   * Each document is public or private on its own (system field `_visibility`, set in the Studio or with the visibility
   * action); `visibility` is the default. In a page tree (`tree`), a page without its own inherits from the nearest
   * parent page that has one. Not for form types (docs/guides/access-control/private-content.md#private-documents).
   */
  perDocumentVisibility?: boolean
  /**
   * TES-560, document types: `requireHumanReview: true` publishes a version an AI agent wrote or changed only after a
   * person reviewed it (409 human_review_required for agents, automations and schedules; docs/guides/ai-disclosure.md).
   */
  ai?: { requireHumanReview?: boolean }
  /**
   * TES-483, one object type per schema: its fields are the project's custom profile fields (the `profiles` module).
   * People fill them in on their profile; each field's `audience` says who reads it (docs/guides/profiles.md).
   */
  profile?: boolean
  /** Public form intake for private types (defineForm writes it for you). */
  form?: Record<string, unknown>
  /**
   * A taxonomy (categories, tags, code lists): its documents are terms with built-in title, slug, code, description,
   * parent (hierarchical) and order; `fields` are extra term fields (docs/guides/taxonomies.md).
   */
  taxonomy?: { hierarchical?: boolean; maxDepth?: number }
  /**
   * 0.37, document types: a page tree (knowledge base, docs, handbook). Pages get a built-in `parent` reference to the
   * same type and, unless `orderable: false`, a hidden `order` number; cycles and `maxDepth` (1–20) are validated and a
   * page with child pages cannot be deleted until they move (docs/guides/knowledge-base.md).
   */
  tree?: { maxDepth?: number; orderable?: boolean }
  /**
   * 0.43, document types: the featured image (like WordPress). `true` adds a built-in image field `featuredImage`
   * (hotspot, alt text); a field name marks an existing top-level image field (e.g. `'mainImage'`); the object form adds
   * `required` and a `title`. The Studio shows it at the top of the editor and in lists; the SEO plugin uses it as the
   * share image after `seo.ogImage` (docs/reference/schema/types.md#featured-image).
   */
  featuredImage?: boolean | string | { field?: string; required?: boolean; title?: string }
  /**
   * 0.62, document types: reusable groups (object types) whose fields are spread into this type, after its own fields.
   * The values are top-level fields of the document (`metaTitle`, not `seo.metaTitle`), and a change to the group
   * reaches every type that includes it. An entry is the group's name, or `{ type, group?, fieldset? }` to put its
   * fields in a tab or fieldset of this type (docs/reference/schema/types.md#include).
   */
  include?: (string | { type: string; group?: string | string[]; fieldset?: string })[]
  /**
   * 0.54, document types: Notion-style pages. `mode: 'document'` shows a cover, an emoji icon, a large title, the
   * properties at the top and the body full width (`'form'`, the default, keeps the normal editor). `title` names a
   * string field (default: the field named `title`), `body` a Portable Text field (default: the first), `properties`
   * the fields shown as properties, in order (default: every other field). `icon` and `cover` add built-in fields: an
   * emoji string and an image with hotspot (docs/guides/notion-style-pages.md). Every property is a field of the type. Not for singletons, taxonomies or form types.
   * `mode: 'article'` is a writing canvas for long text: `title`, `lead` and `body` in a reading column, the `image` and
   * the `panels` in a sidebar or below (docs/guides/studio/editor.md#article-layout-and-sidebar).
   */
  editor?: EditorOption
  /**
   * 0.29, document types: `dates.published` names a date or datetime field the publish action fills with the publish
   * time when it is empty (never overwritten); `dates.updated` a datetime field set on every publish unless it is a
   * minor change. `dates.planned` (a date or datetime field) holds when a draft is planned or due: the publishing
   * calendar shows the draft on that day; without it a draft's published date is its planned date.
   * `schedule: false` turns single-document scheduling off for the type (docs/reference/schema/types.md#type-options).
   * `comments: true` turns on private comment threads for documents of the type (the comments part of the workspace module; not on form types).
   * `locked: true` (TES-684) makes the documents of the type read-only for everyone (409
   * document_type_locked); a project admin can unlock it in the Studio, also for a while. Not on form types.
   * `embargo: "<datetime field>"` (TES-559): a document whose value in that field is in the future cannot be published
   * before then (409 embargoed on every publish path); a publish scheduled at or after it passes. Not on form types.
   */
  options?: {
    dates?: { published?: string; updated?: string; planned?: string }; schedule?: boolean; comments?: boolean | { discussion?: boolean; tab?: boolean }
    locked?: boolean
    /** TES-569: the type's authorship field: a byline field, or a reference (or a list of references) whose people are all authors. Default: the first byline field, else a reference named author or authors. */
    byline?: string
    embargo?: string
    /**
     * TES-567: a corrections and updates log. `true` adds a built-in array field `corrections` of `correction` items
     * `{ _key, date, kind: "correction" | "update" | "clarification", text }`, newest first; `{ field }` names the field.
     * The Studio asks "What changed?" when a published document is published again. Not on form types
     * (docs/reference/schema/types.md#corrections).
     */
    corrections?: boolean | { field?: string }
    /**
     * 0.99 (TES-557), the feeds module: the type's RSS, Atom and JSON feed. `true` switches it on with the defaults; the
     * object sets `limit` (1–100, default 20), `fullContent`, `title`, `description` and the `fields` of an item, and
     * `enabled: false` sets them without switching it on; `false` locks the feed off (Settings › Feeds cannot turn it on).
     * Settings › Feeds changes every other value (docs/guides/feeds.md).
     */
    feed?: boolean | {
      enabled?: boolean; limit?: number; fullContent?: boolean; title?: string; description?: string
      fields?: { title?: string; summary?: string; content?: string; image?: string; author?: string; categories?: string[]; published?: string; updated?: string }
    }
    /**
     * 0.44, document types, with Share images on (the SEO plugin): the generated share card. `false` turns cards off for
     * the type; `true` uses the defaults; the object names the template (a built-in name or `defineOgTemplate(...)` from
     * `separe/og`) and the GROQ-lite expressions that fill it (docs/guides/share-images.md).
     */
    og?: import('./og.js').OgTypeOptions
    /**
     * 0.54, document types, with the SEO plugin: whether SEO applies to the type, over the admin's "Applies to" list.
     * `false` turns it off, `true` or an object on; `sitemap: false` keeps the type's pages out of the sitemap, or sets
     * their priority and change frequency. Private types never get SEO (docs/guides/seo.md#which-types-get-seo).
     */
    seo?: boolean | { sitemap?: boolean | { priority?: number; changefreq?: 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never' } }
    [key: string]: unknown
  }
  icon?: string
  /** Editor tabs. `visibility: "private"`: every field in the tab is private (document types). */
  groups?: { name: string; title: string; default?: boolean; visibility?: 'public' | 'private' }[]
  /** WS-L: collapsible fieldsets (fields join one with `fieldset`). */
  fieldsets?: Fieldset[]
  fields: FieldDef[]
  /** `select` builds list rows and cards. Object types: `image`, `description` and `category` for the page builder's section picker. */
  preview?: { select?: { title: string; subtitle?: string; media?: string }; image?: string; description?: string; category?: string }
  orderings?: { name: string; title: string; by: { field: string; direction: 'asc' | 'desc' }[] }[]
  validation?: (CustomRule | PluginRule)[]
  /** Read-only marker on types contributed by a plugin (set by the server, ignored on save). */
  readonly plugin?: string
}

export interface SchemaDefinition { types: TypeDef[] }

/** A field. Known types are checked against their typed definition (FieldTypeMap); object and plugin types are free-form. */
export function defineField<const F extends { name: string; type: string }>(field: F & FieldDefFor<F['type']>): F
export function defineArrayMember<const M extends MemberDef>(member: M): M
export function defineType<const T extends Omit<TypeDef, 'fields'> & { fields?: FieldDef[] }>(type: T): T & { fields: FieldDef[] }
export function defineSchema(schema: SchemaDefinition | TypeDef[]): SchemaDefinition

// ------------------------------------------------------------------------------------------------ site config

export interface SepareConfig {
  /** Project id on the server. */
  projectId?: string
  /** Default dataset for CLI commands. */
  dataset?: string
  /** Remote server used by `separe deploy`, `separe pull` and `separe schema …`. */
  api?: {
    url: string
    /** Name of the env var holding a token with `schema:write` (default `SEPARE_TOKEN`). */
    tokenEnv?: string
  }
  schema?: SchemaDefinition | TypeDef[]
  /** Instance plugins (server config) or the plugins this site expects (site config). */
  plugins?: PluginEntry[]
  /** The Structure (`defineStructure(...)` from 'separe/structure'); deployed with the schema by `separe schema deploy`. */
  structure?: import('./structure.js').Structure | ((S: import('./structure.js').StructureBuilder) => unknown)
  /**
   * TES-725: the project dashboard (`defineDashboard(...)` from 'separe/dashboard'); deployed with the schema by
   * `separe schema deploy`, after which the Studio shows it read-only. Left out: the deploy leaves the dashboard as it
   * is. `null`: the default dashboard, managed in code.
   */
  dashboard?: import('./dashboard.js').Dashboard | import('./dashboard.js').TabbedDashboard | { sections: import('./dashboard.js').DashboardSection[] } | { tabs: import('./dashboard.js').DashboardTab[] } | null
  /** TES-818: the project settings file `separe deploy` sends and `separe pull settings` writes (default `separe.settings.json`). */
  settings?: string
  /**
   * TES-818: the automations `separe deploy` sends: a folder of `<id>.json` files (default `automations`), or the
   * definitions themselves. A definition with `enabled: true` is enabled after the deploy.
   */
  automations?: string | Record<string, unknown>[]
  /** TES-818: the dictionary part of `separe deploy`. */
  i18n?: {
    /**
     * Register the translation keys found in the code: `true` reads `src` (or the repository) with the default
     * functions; an object names the folders (`paths`), the translation functions, the file extensions, the language
     * of the default texts and whether to list keys the code no longer uses (`unused`).
     */
    extract?: true | { paths?: string[]; functions?: string[]; ext?: string[]; lang?: string; unused?: boolean }
  }
}

/**
 * A plugin reference in `plugins: [...]`:
 * - a plugin object (`definePlugin(...)`),
 * - a module specifier resolved from the config file (`'./plugins/seo-insights/index.js'`, `'separe-plugin-x'`)
 *   whose default export is a plugin or a zero-argument factory returning one,
 * - `{ use, options, enabled }`: instance-level option defaults and the default enablement for projects that have
 *   not chosen (default `true`); `parts: { "<part>": false }` is the same default for one part of a plugin.
 */
export type PluginEntry = SeparePlugin<any> | string | { use: SeparePlugin<any> | string; options?: Record<string, unknown>; enabled?: boolean; parts?: Record<string, boolean>; /** Grant (true) or deny (false) private documents to the plugin's hooks; overrides the plugin's own `includePrivate`. */ includePrivate?: boolean }

/** Returns the config with `schema` normalized to `{ types }`. */
export function defineConfig<const C extends SepareConfig>(config: C): Omit<C, 'schema'> & ('schema' extends keyof C ? { schema: SchemaDefinition } : {})

// ------------------------------------------------------------------------------------------------ plugin contract

export const PLUGIN_API_VERSION: 2
/** Plugin API versions this server loads. */
export const SUPPORTED_PLUGIN_API_VERSIONS: readonly number[]

/**
 * 0.18 (plugin API 2): an error with an HTTP status, a stable snake_case code and a next step. Over HTTP it becomes
 * `{ error: { code, message, hint, details } }` with that status, over MCP an `isError` result; it is not counted as a
 * plugin failure. Codes start with the plugin name (`seo_no_site_url`) or are generic (`bad_request`, `not_found`, …);
 * other codes get the plugin name as a prefix.
 */
export class PluginError extends Error {
  constructor(status: number, code: string, message: string, opts?: { hint?: string; details?: unknown; /** TES-534: false in a ctx.jobs handler: do not retry (the job fails now). */ retry?: false; /** TES-549: in a ctx.jobs handler: run again after this many ms, without counting an attempt (waiting for capacity). */ defer?: number })
  readonly status: number
  readonly code: string
  readonly hint?: string
  readonly details?: unknown
  readonly retry?: false
  readonly defer?: number
}

export type Doc = Record<string, unknown> & { _id: string; _type: string; _rev?: string; _createdAt?: string; _updatedAt?: string }
export type Permission = 'content:read' | 'content:write' | 'content:publish' | 'assets:write' | 'schema:write' | 'admin' | 'content:create' /* WS-I: write-only */ | 'analytics:read' /* WS-N */ | 'firewall:write' /* WS-W */
  | 'automations:read' | 'automations:write' | 'automations:run' /* TES-281 */
  | 'email:read' | 'email:manage' /* WS-N */ | 'files:manage' /* TES-587 */
  | 'dictionary:register' /* WS-I 0.15: register missing dictionary keys only */
export type Perspective = 'published' | 'drafts' | 'raw'

/** Per-project key/value storage owned by one plugin (JSON values, SQLite backed, survives restarts). */
export interface PluginStore {
  get<T = unknown>(key: string): T | undefined
  set(key: string, value: unknown): void
  delete(key: string): void
  /** Entries whose key starts with `prefix`, sorted by key. */
  list<T = unknown>(prefix?: string): { key: string; value: T; updatedAt: string }[]
}

export interface PluginLogger {
  info(message: string, data?: unknown): void
  /** Warnings and errors also show up in Settings › Modules & plugins (health). */
  warn(message: string, data?: unknown): void
  error(message: string, data?: unknown): void
}

/** Content access with the permissions of the acting principal. Writes made here do not re-trigger this plugin's hooks. */
export interface PluginContentApi {
  /**
   * `perspective`: default "drafts". `visibility: "public"` (with the perspective "published") reads only what an
   * anonymous visitor may see, whatever the caller may: no private types, documents or fields. Use it for everything a
   * website publishes, because a website calls with a token of its own.
   */
  query<T = unknown>(query: string, params?: Record<string, unknown>, perspective?: Perspective, opts?: { visibility?: 'public' }): T
  getDocument(id: string): Doc | null
  /**
   * A value computed from the documents the caller reads in `perspective` (default "drafts"), kept with the caller's
   * view of the dataset: until the next write a call returns it without running `compute`. After writes, `compute`
   * gets the previous value and the `_id`s of the documents that changed, came or left since, to update it from them
   * (`prev` is undefined on the first call and after changes too large to follow: compute it from scratch). Readers who
   * see different documents never share a value. `compute` may update `prev.value` in place (if it throws, the next
   * call passes the same value and ids again), so return copies of what your callers keep.
   */
  memo<T>(key: string, compute: (prev?: { value: T; changed: string[] }) => T, opts?: { perspective?: Perspective }): T
  actions(actions: unknown[], opts?: { dryRun?: boolean; strict?: boolean; transactionId?: string }): unknown
  mutate(mutations: unknown[], opts?: { dryRun?: boolean; strict?: boolean }): unknown
}

/** v2: the route index as the caller sees it (private types and read scopes applied). */
export interface PluginRoutesApi {
  /** Resolve a path like `GET /routes/:dataset/resolve`: status, document, language, alternates, redirects. */
  resolve(req: string | { path: string; host?: string; site?: string; lang?: string }, opts?: { perspective?: 'published' | 'drafts' }): Record<string, unknown>
  /** A document's URL per language, like `GET /routes/:dataset/doc/:id`. */
  docUrls(id: string, opts?: { site?: string; perspective?: 'published' | 'drafts' } | string): { id: string; groupId: string | null; type: string | null; site: string; urls: Record<string, { url: string; path: string; fallback?: boolean }> }
  /** Routed documents, like `GET /routes/:dataset/list`. */
  list(opts?: { site?: string; lang?: string; type?: string; offset?: number; limit?: number; perspective?: 'published' | 'drafts' }): { items: unknown[]; total: number; next: number | null }
  /** Published sitemap rows before plugin `sitemap` hooks (with `id`, `type`, `lang`). */
  sitemapRows(opts?: { site?: string; origin?: string }): PluginSitemapEntry[]
  /** The project's sites with their URL and languages. */
  sites(): { id: string; url: string; defaultLanguage: string; languages: string[] }[]
  /** One site (default: the first). */
  site(id?: string): { id: string; url: string; defaultLanguage: string; languages: string[] } | null
}

/** v2: the media pipeline with the caller's permissions (assets:write to change anything). */
export interface PluginAssetsApi {
  /** Upload bytes, or import a URL, like the media library does (sniffing, metadata stripping, dedupe). */
  upload(input: Uint8Array | ArrayBuffer | string | { url: string }, opts?: { kind?: 'image' | 'file'; filename?: string; title?: string; altText?: string }): Promise<{ document: Doc; deduplicated: boolean }>
  /** An asset document with the caller's read rules; null when missing or not readable. */
  get(id: string): Doc | null
  /** Patch editable metadata (title, altText, altTextI18n, description, tags, creditLine, source, license, hotspot, crop). */
  update(id: string, set: Record<string, unknown>): Doc | null
  /** The original file. Private assets only for plugins with includePrivate; a private file of the media library (`visibility: 'private'` on the asset) also with `allowPrivate`. */
  read(id: string, opts?: { maxBytes?: number; allowPrivate?: boolean }): Promise<{ bytes: Uint8Array; mimeType: string; document: Doc }>
  /**
   * Save bytes as the next version of a library file (the media library's replace): a new asset that inherits the
   * metadata, every reference repointed, the old file kept as an earlier version. scope "all" (default) also rewrites
   * published documents and needs content:publish; "drafts" only drafts. dryRun returns the plan (documents, newId,
   * needs, allowed); bytes may be null on a dry run, to check before the new file exists.
   */
  replace(id: string, bytes: Uint8Array | ArrayBuffer | null, opts?: { scope?: 'all' | 'drafts'; dryRun?: boolean; filename?: string }): Promise<PluginReplaceResult>
}

/** What ctx.assets.replace did (or, with dryRun, would do). */
export interface PluginReplaceResult {
  previousId: string
  /** Absent on a dry run without bytes. */
  newId?: string
  scope: 'all' | 'drafts'
  documents: { id: string; type: string; draft: boolean }[]
  /** Dry runs: the permissions the change needs, and whether the caller has them (else `required`, `denied` and a `hint`). */
  needs?: string[]
  allowed?: boolean
  required?: string
  denied?: string[]
  hint?: string
  aspectRatioChanged: boolean
  dimensions?: { width: number; height: number; aspectRatio: number }
  dryRun: boolean
  /** The new asset (not on a dry run). */
  asset?: Doc
}

export interface PluginLlmRequest {
  system?: string
  /** The user message (`prompt` is an alias). */
  input?: string
  prompt?: string
  /** JSON Schema of the answer (structured output). Without it the answer is text: `result.text`. */
  jsonSchema?: Record<string, unknown>
  /** Base64 images for vision. */
  images?: { mediaType: string; data: string }[]
  maxTokens?: number
  /**
   * Separe 0.83: "all" (default) adds the project's instructions for the plugin surface (tone, house rules) after
   * `system`; "none" sends `system` alone (classification, focal points: tone rules would distort them).
   */
  instructions?: 'all' | 'none'
}
export interface PluginLlmResult { output: unknown; text?: string; usage: { inputTokens?: number; outputTokens?: number }; model: string; provider: string; costUsd: number | null }

/**
 * v2: the server's LLM provider (Server admin › AI) under the project's AI governance (0.37): the caller needs `ai:use` in the
 * project, the project needs AI on, and its budget for the period must not be spent. Every call is in the project's AI log as
 * `plugin:<name>`. Calls count toward the caller's AI-action rate limit.
 */
export interface PluginLlmApi {
  /** 0.37: whether this caller may use AI in this project now. */
  readonly available: boolean
  readonly model: string | null
  readonly provider: string | null
  /** TES-549: why this caller may not use AI now (ai_forbidden, ai_disabled, ai_budget_exceeded, llm_not_configured, module_disabled), or null. */
  readonly refusal: { code: string | null; message: string | null; hint: string | null } | null
  /** Why the project's AI budget allows no more spending now (`ai_budget_exceeded`), or null. Ask before you call an AI service of your own that you report with `record()`. */
  readonly budgetRefusal: { code: string; message: string; hint: string | null } | null
  /** Text (no jsonSchema) or structured output. Throws 409 llm_not_configured, 403 ai_disabled, 403 ai_forbidden or 402 ai_budget_exceeded. */
  complete(req: PluginLlmRequest): Promise<PluginLlmResult>
  /** Like complete(), but images are required. */
  vision(req: PluginLlmRequest & { images: { mediaType: string; data: string }[] }): Promise<PluginLlmResult>
  /** Calls, tokens and cost (null when no price is known) per day for this plugin in this project. */
  usage(days?: number): { date: string; calls: number; inputTokens: number; outputTokens: number; costUsd: number | null }[]
  /**
   * Report a call the plugin made to another AI service (an image provider), so the project's AI log, its usage view
   * and its AI budget include it. Needs a caller; returns the AI log id.
   */
  record(e: { kind?: string; provider?: string; model?: string; costUsd?: number | null; count?: number; status?: 'ok' | 'error'; errorCode?: string; latencyMs?: number; details?: Record<string, unknown> }): { id: string }
  /**
   * 0.20: a core AI action (the pipeline behind `run_agent_action`) as the caller: schema-derived output, validation with one
   * retry, drafts only. With `dryRun: true` nothing is written and the result carries a `proposalId` to apply or discard.
   * `provider` runs the same pipeline with the plugin's own model adapter (mocks, other models).
   */
  action(req: PluginAiActionRequest, opts?: { provider?: { name: string; model: string; complete(req: { system: string; input: string; jsonSchema: object; images?: { mediaType: string; data: string }[]; maxTokens?: number }): Promise<{ output: unknown; usage?: { inputTokens?: number; outputTokens?: number }; model?: string }> } }): Promise<PluginAiActionResult>
  /** 0.20: write a dry-run proposal to the draft exactly as previewed (only the principal that previewed it; 404 proposal_not_found otherwise). */
  applyProposal(proposalId: string): PluginAiActionResult
  /** 0.20: forget a dry-run proposal. */
  discardProposal(proposalId: string): { ok: true }
}

/** 0.20: what ctx.llm.action takes (the run_agent_action request). */
export interface PluginAiActionRequest {
  action: 'generate' | 'transform' | 'translate' | 'altText' | 'summarize' | 'seo'
  documentId?: string
  /** generate of a new document */
  type?: string
  instruction?: string
  /** Field paths, e.g. `title`, `seo.metaDescription`, `title.en`. */
  paths?: string[]
  locale?: string
  from?: string
  to?: string[]
  protectedPhrases?: string[]
  assetId?: string
  /** altText: an image field of documentId */
  path?: string
  maxLength?: number
  /** Reference material in a `<context>` block the model treats as data (at most 24,000 characters). */
  context?: string
  dryRun?: boolean
}
export interface PluginAiActionResult {
  action: string
  dryRun: boolean
  documentId: string | null
  documents: { id: string; type: string; created: boolean; patch: { set: Record<string, unknown> }; attributes?: Record<string, unknown> }[]
  changes: { documentId: string; path: string; label: string; before: unknown; after: unknown }[]
  proposalId?: string
  suggestion?: { altText: string; assetId: string }
  validation: { valid: boolean; errors: unknown[]; warnings: unknown[] }
  provider: string
  model: string
  usage: { inputTokens?: number; outputTokens?: number }
  costUsd?: number | null
}

/** 0.20: the project schema as the caller may see it (copies). */
export interface PluginSchemaApi {
  readonly version: number
  types(): TypeDef[]
  type(name: string): TypeDef | null
  /**
   * The field that names documents of a type, by the rule the whole of Separe uses: the editor's title field, else the field
   * `preview.select.title` names, else the first of title, name, label, heading, headline and siteName. Null without one.
   */
  titleField(type: string): string | null
  /**
   * TES-569: the authorship field of a type: `options.byline`, else its first byline field, else `fallback`, else a
   * reference (or list of references) named `author` or `authors`. Null when the type has none.
   */
  authorship(type: string, opts?: { fallback?: string }): { field: string; kind: 'byline' | 'reference' | 'references'; /** the people's document types */ to: string[]; roles: { value: string; title: string }[] } | null
  /** TES-569: the credits of a document in display order (each person once per role); a single author field gives role "author". */
  authorsOf(doc: { _type: string; [key: string]: unknown }, opts?: { fallback?: string }): { ref: string; role: string; roleTitle: string }[]
  /**
   * The top-level fields of a document type anyone may see, whoever asks: without private fields and what reads them.
   * With a document, the fields its `hidden` conditions hide are left out too. For what a plugin draws or sends in public.
   */
  publicFields(type: string, doc?: Record<string, unknown>): FieldDef[]
  /** Whether anyone may read the document: a public type, and its own visibility when the type has one. */
  isPublic(doc: { _type: string; [key: string]: unknown }): boolean
}

export interface PluginCacheApi {
  get<T = unknown>(key: string): T | undefined
  /** ttl in seconds (default 300). Entries are dropped when content is published unless keepOnPublish. */
  set(key: string, value: unknown, opts?: { ttl?: number; tags?: string[]; keepOnPublish?: boolean }): void
  delete(key: string): void
  /** Drop every entry, or those with a tag. Returns how many. */
  invalidate(opts?: { tag?: string }): number
  /** Cached value, or compute, store and return it. */
  wrap<T>(key: string, fn: () => T | Promise<T>, opts?: { ttl?: number; tags?: string[]; keepOnPublish?: boolean }): Promise<T>
}

export type PluginBrandImage = { /** The stored file (SVG or WebP). */ url: string; /** Its PNG copy, 96 px high. */ png: string; icon32?: string; icon180?: string }
/** `ctx.brand`: the project's own display name and images; a part the project did not set is null. */
export interface PluginBrand {
  name: string | null
  logo: PluginBrandImage | null
  /** The logo for dark backgrounds. */
  logoDark: PluginBrandImage | null
  /** The square image. */
  mark: PluginBrandImage | null
  /** The bytes of an image's PNG copy; null when the slot is empty or its file is missing. */
  read(slot: 'logo' | 'logoDark' | 'mark'): Promise<Uint8Array | null>
}
export interface PluginContext<O = Record<string, unknown>> {
  plugin: { name: string; version: string; apiVersion: number }
  project: {
    id: string; name: string; settings: Record<string, unknown>
    /** v2: the project's locales and default locale. */
    locales: string[]; defaultLocale: string | null
    /** v2: which optional modules are on in the project. */
    readonly modules: Record<string, boolean>
  }
  /** The project's organization. `only`: the server has no other one, so nothing it shares needs a border. */
  readonly organization: { id: string; slug: string | null; name: string | null; only: boolean }
  /** `null` where a plugin runs for the project and not for one dataset. */
  dataset: { name: string; visibility: 'public' | 'private' } | null
  /**
   * Effective options: field defaults ← instance config ← project settings (secrets included). 0.30: `image` options
   * carry their asset's `url`, `width`, `height` and `alt`; per-site values are in `sites` (see `siteOptions`).
   */
  options: O
  /** 0.30: the options of one site: its per-site values (fields with `perSite: true`) over the project-wide ones. */
  siteOptions(site?: string | null): O
  /** The project's own Brand (Settings › General), without its organization's. The image URLs are public. */
  readonly brand: PluginBrand
  /** `label` (0.32): the user's name (or email), the token's label, `System` or `Anonymous`. */
  actor: { kind: 'user' | 'token' | 'anonymous' | 'system'; id: string; label: string; via?: 'agent' }
  /** The plugin's parts that are on in the project, by name (empty: the plugin has no parts). */
  readonly parts: Record<string, boolean>
  store: PluginStore
  log: PluginLogger
  /**
   * 0.44: a folder for files the plugin can always recompute (rendered images, exports), per plugin and project:
   * `<data dir>/cache/plugins/<plugin>/<projectId>`. Not created until the plugin writes to it; not backed up.
   */
  cacheDir: string
  /** 0.44: the server's public address (`SEPARE_PUBLIC_URL` or the stored site address), without a trailing slash: absolute URLs of the plugin's routes. */
  readonly publicUrl: string
  /** Present when `dataset` is set. */
  content: PluginContentApi | null
  /** v2: the route index. Present when `dataset` is set. */
  routes: PluginRoutesApi | null
  /** v2: the media pipeline. Present when `dataset` is set. */
  assets: PluginAssetsApi | null
  /** v2: the core LLM provider. */
  llm: PluginLlmApi
  /**
   * v2: fetch() through the core outbound guard (private addresses refused unless SEPARE_ALLOW_PRIVATE_NETWORK), no
   * redirects, a time budget (default 30 s) and a size cap (default 5 MB). Only hosts in the manifest's
   * `network.hosts` (and URL options named in `network.optionHosts`) are allowed: 403 plugin_host_not_allowed otherwise.
   */
  fetch(url: string | URL, init?: { method?: string; headers?: Record<string, string> | Headers; body?: string | Uint8Array | ArrayBuffer | null; timeoutMs?: number; maxBytes?: number; allowedHosts?: string[] }): Promise<Response>
  /** v2: an audit log entry `plugin.<name>.<action>` for the acting principal (details are redacted like core entries). */
  audit(action: string, details?: Record<string, unknown>, target?: { type: string; id: string }): void
  /** v2: a cache per plugin and project. */
  cache: PluginCacheApi
  /**
   * Drop public answers of this project from its CDN by tag, e.g. `['seo', 'doc:hello']`, now and once more a moment
   * later. For a change that is no publish. False when the project has no purge target or the dataset is private.
   */
  purge(tags: string[]): boolean
  /** v2: merge into the plugin's project options (callers with admin), validated against the options schema. */
  configure(patch: { options: Record<string, unknown> }): { options: Record<string, unknown>; secrets: Record<string, { set: boolean }> }
  /**
   * v2: does the caller hold a permission (in this dataset)? `scope` asks about another dataset or one document type,
   * for callers limited to some datasets or types (0.55): `ctx.can('content:read', { dataset: 'staging', type: 'post' })`.
   * `id` asks whether the caller's limit on changes covers one document, or every document with `'*'`.
   */
  can(permission: Permission, scope?: { dataset?: string | null; type?: string | null; id?: string | null }): boolean
  /** v2: other plugins in this project. */
  plugins: {
    enabled(name: string): boolean
    list(): string[]
    /** 0.20: run an MCP tool of another plugin enabled here as the caller (its permission, limits and audit apply). */
    callTool<T = unknown>(tool: string, args?: Record<string, unknown>): Promise<T>
    /**
     * 0.30: run a route of another plugin enabled here, in-process and as the caller. Only plugins listed in the
     * definition's `calls` (or the manifest's) may be called; others throw 403 plugin_call_not_declared. `path` is
     * relative to the target's routes (`/${ctx.project.id}/robots`); this context's dataset is passed on. An error
     * answer throws with the target's status, code and hint.
     */
    call<T = unknown>(plugin: string, method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, opts?: { query?: Record<string, string | number | boolean | undefined | null>; body?: unknown }): Promise<{ status: number; headers: Record<string, string>; data: T }>
  }
  /** 0.20: the project schema (plugin types included); callers without content:read see no private types. */
  schema: PluginSchemaApi
  /**
   * TES-534: durable background jobs of this plugin in this project (docs/reference/plugin-api/context.md#background-jobs). Jobs
   * run the handlers in the definition's `jobs`, as the caller that scheduled them (re-checked on every run).
   */
  jobs: PluginJobsApi
}

export interface PluginJob {
  id: string
  plugin: string
  name: string
  key: string | null
  dataset: string | null
  status: 'pending' | 'done' | 'failed' | 'cancelled'
  running: boolean
  recurring: boolean
  intervalMs: number | null
  attempts: number
  maxAttempts: number
  runs: number
  nextRunAt: string | null
  lastRunAt: string | null
  lastError: { code: string; message: string } | null
  /** Who the job acts as, and the permissions it may use (never more than the context that scheduled it). */
  runAs: { kind: 'user' | 'token' | 'personal' | 'system' | 'intake'; id: string | null; perms: string[] }
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}

export interface PluginJobsApi {
  /** Run a declared job once, now or later; retried with its backoff. A `key` replaces an earlier job of that key. */
  schedule(name: string, payload?: unknown, opts?: { delayMs?: number; at?: string | Date; key?: string; dataset?: string | null }): PluginJob
  /** Run a declared job every `intervalMs` (at least 60 000) until cancelled; the key defaults to the name. */
  every(name: string, intervalMs: number, opts?: { key?: string; payload?: unknown; firstDelayMs?: number; firstRunAt?: string | Date; dataset?: string | null }): PluginJob
  /** Cancel a pending job by id or key; false when there is none. */
  cancel(idOrKey: string): boolean
  get(idOrKey: string): PluginJob | null
  list(opts?: { status?: PluginJob['status']; name?: string; limit?: number }): PluginJob[]
}

export interface PluginJobRunEvent<O = Record<string, unknown>> {
  /** The plugin context of the job's project (and dataset), acting as the principal that scheduled it. */
  ctx: PluginContext<O>
  /** Aborted when the run is over its timeoutMs: stop and return (the run then counts as timed out). */
  signal: AbortSignal
  payload: any
  /** 1 on the first try. */
  attempt: number
  job: { id: string; name: string; key: string | null; recurring: boolean; runs: number; createdAt: string }
}

export interface PluginJobDefinition<O = Record<string, unknown>> {
  run(event: PluginJobRunEvent<O>): unknown
  /** Checked when the job is scheduled and before every run (in the job's dataset). */
  permission?: Permission
  /** Tries after the first failed one (0 to 10, default 3). */
  retries?: number
  /** Delay before each retry in ms (the last one repeats; default 30 s, 5 min, 30 min). */
  backoffMs?: number[]
  /** One run's time budget (default 5 min, at most 15 min). */
  timeoutMs?: number
  description?: string
}

export interface BeforeWriteEvent<O = Record<string, unknown>> {
  ctx: PluginContext<O>
  id: string
  operation: 'create' | 'update' | 'delete'
  /** The document about to be written (already normalized). `null` for deletes. Mutate it or return a new one. */
  doc: Doc | null
  previous: Doc | null
  isDraft: boolean
  dryRun: boolean
  /** Abort the whole transaction with a 422 `plugin_rejected` error naming this plugin. */
  reject(message: string, details?: unknown): never
}

export interface PublishEvent<O = Record<string, unknown>> { ctx: PluginContext<O>; transactionId: string; documents: Doc[] }
/** TES-549: new files in the media library: the asset documents (separe.imageAsset, separe.fileAsset) a commit created. */
export interface AssetUploadEvent<O = Record<string, unknown>> { ctx: PluginContext<O>; transactionId: string; assets: Doc[] }

export interface PluginHooks<O = Record<string, unknown>> {
  /**
   * Synchronous: runs inside the write pipeline for every document a transaction creates, updates or deletes
   * (drafts too; assets excluded), before validation. Return a document to replace it, or mutate `doc` in place.
   * A thrown error rejects the write with a 500 `plugin_error` naming the plugin; use `reject()` for a clean 422.
   */
  beforeWrite?(event: BeforeWriteEvent<O>): Doc | void
  /** After documents are published (written under their published id), not in dry runs. Async allowed; failures are logged, never surfaced to the writer. */
  onPublish?(event: PublishEvent<O>): void | Promise<void>
  /**
   * TES-549: after files are added to the media library (uploads, URL imports, the new file of a replace), with the
   * uploader's context; not for the plugin's own uploads. Async allowed, detached like onPublish; private files
   * (form uploads) only with includePrivate. Schedule slow work with ctx.jobs.
   */
  onAssetUpload?(event: AssetUploadEvent<O>): void | Promise<void>
}

export interface ValidatorIssue { message: string; level?: Level; /** Relative path below the validated value, e.g. `title`. */ path?: string }
export type ValidatorResult = true | false | void | null | undefined | string | ValidatorIssue | ValidatorIssue[]

export interface ValidatorContext<O = Record<string, unknown>> {
  document: Doc
  /** Path of the value, e.g. `seo.title` (`''` for document-level rules). */
  path: string
  parent: unknown
  ruleOptions: Record<string, unknown>
  /** The field or array member being validated (`null` for document-level rules). */
  field: FieldDef | MemberDef | null
  options: O
  /** v2: `locales` and `defaultLocale` added. 0.54: `routedTypes`, the document types with a URL (a permalink pattern). */
  project: { id: string; locales: string[]; defaultLocale: string | null; routedTypes: string[] }
  /** 0.54: the document's type (expanded, a copy), or null; a validator can follow the type's own options. */
  type: TypeDef | null
  /** The field that names documents of this type (`ctx.schema.titleField`), or null. */
  titleField: string | null
  /** True while publishing (stricter checks are allowed). */
  forPublish: boolean
}

/** Synchronous. `true`/`undefined` = valid; `false` = invalid with the rule's message; a string or issues = invalid. */
export type PluginValidator<O = Record<string, unknown>> = (value: unknown, ctx: ValidatorContext<O>) => ValidatorResult

export interface PluginTool<O = Record<string, unknown>> {
  /** Must be unique across the server; prefix it with the plugin name (`reading_time_estimate`). */
  name: string
  /** Human-readable name shown by MCP clients (default: derived from `name`). */
  title?: string
  description: string
  inputSchema: Record<string, unknown>
  /**
   * MCP behaviour hints. Defaults: read-only (and idempotent) when `permission` is unset or `content:read`,
   * otherwise a non-destructive write; `openWorldHint: false`. Set `openWorldHint: true` for tools that call out.
   */
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }
  /** Permission needed to see and call the tool. */
  permission?: Permission
  /** v2: arguments kept out of the MCP audit log (prompts, keys); the log stores their length and a SHA-256 prefix. */
  sensitiveArgs?: string[]
  /**
   * 0.93: the tool returns text from outside the project's team (search queries, fetched pages, visitors' input). An
   * AI run that calls it is tainted: its calls that send data out or publish then wait for a person. Default: true for
   * egress and open-world tools; set `false` for one whose output is not from outside.
   */
  untrustedOutput?: boolean
  /**
   * 0.93: the tool sends data out of Separe (to an address a call can choose, or to people). In a tainted AI run it waits
   * for a person. Default: true for the tools of a plugin whose manifest declares `network.outbound`; set `false` for a
   * tool that never calls out.
   */
  egress?: boolean
  /**
   * 0.82: the call must pass `confirm: true` (or `dryRun: true`), like the core tools that replace or remove data.
   * `confirmFor(args)` decides per call (e.g. only when the call saves over an existing file).
   */
  confirm?: boolean
  confirmFor?(args: any): boolean
  /** The result, as JSON. `image: { mimeType: 'image/jpeg', base64 }` in it reaches the MCP client as a picture. */
  run(args: any, ctx: PluginContext<O>): unknown | Promise<unknown>
}

export interface PluginToolContext<O = Record<string, unknown>> {
  project: { id: string; name: string }
  options: O
  permissions: Permission[]
  /** Compact schema digest, handy for tool descriptions. */
  digest: string
  /** 0.20: whether the server has an LLM (ctx.llm), so a plugin can offer AI tools only when it does; 0.37: and this caller may use AI in the project. */
  llm?: { available: boolean; model: string | null }
}

export interface PluginRouteApi<O = Record<string, unknown>> {
  name: string
  /**
   * Resolve the project (`:pid` route param or `?project=`), check that the plugin is enabled there and that the
   * caller holds `permission` (default `content:read`; `'public'` = a website-facing route: open for a public
   * dataset, `content:read` for a private one (0.55); `null` = open route, authenticate callers yourself), and
   * build a context for `dataset` (`?dataset=` or the project default). Throws 401/403/404 as Separe errors.
   */
  context(c: Context, opts?: { project?: string; dataset?: string; permission?: Permission | 'public' | null }): PluginContext<O>
  /**
   * v2: HTTP caching for website-facing routes. For anonymous GETs on a public dataset it sets `Cache-Control` from the
   * project's cache settings, an `ETag` over the content version and the request, and `Cache-Tag` (`separe:<projectId>`,
   * the dataset tag, `separe:<projectId>:plugin:<name>` and each of `tags` as `separe:<projectId>:<tag>`, a leading
   * `separe:` dropped), and returns a 304 response when the ETag matches. Otherwise it
   * sets `Cache-Control: private, no-store` and returns null. Usage: `return api.cache(c, ctx) ?? c.json(body)`.
   */
  cache(c: Context, ctx: PluginContext<O>, opts?: { tags?: string[]; extra?: unknown; /** The route limits its own work (a queue), so it spends nothing of an anonymous caller's time. */ ownLimit?: boolean }): Response | null
  /**
   * 0.59: the caller's IP address as the core sees it: `X-Forwarded-For` only counts from `SEPARE_TRUSTED_PROXIES`, so a
   * client cannot pick its own address. For rate limits on open and website-facing routes.
   */
  clientIp(c: Context): string
  /** The JSON object of the request body. Anything else is `400 bad_request`; with `optional`, a request without a body is `{}`. */
  body(c: Context, opts?: { optional?: boolean }): Promise<Record<string, unknown>>
}

export interface PluginSetupApi {
  log: PluginLogger
  /** Instance-level options from the config entry (`{ use, options }`). */
  instanceOptions: Record<string, unknown>
}

// ------------------------------------------------------------------------------------------------ WS-L plugin field types

export interface FieldTypeIssue { code: string; level?: Level; message?: string; hint?: string; received?: unknown; at?: string; stop?: boolean }
/** A custom field type (docs/reference/plugin-api/options-and-hooks.md#field-types). Contexts are the server's (src/schema/fields/registry.ts). */
export interface FieldTypeDefinition {
  name: string
  title: string
  description: string
  category: 'basic' | 'choice' | 'content' | 'relational' | 'date' | 'location' | 'layout' | 'advanced'
  primitive?: 'string' | 'number' | 'boolean'
  noValue?: boolean
  expand?(field: FieldDef, ctx: unknown): FieldDef | FieldDef[]
  checkDef?(field: FieldDef, ctx: unknown): { path: string; message: string }[]
  isEmpty?(value: unknown): boolean
  validate?(value: unknown, field: FieldDef, ctx: any): FieldTypeIssue[] | void
  normalize?(value: unknown, field: FieldDef, ctx: unknown): unknown
  tsType(field: FieldDef, ctx: unknown): string
  agentHint(field: FieldDef): string
  describe?(field: FieldDef, ctx: unknown): string
  translatable?(field: FieldDef, ctx: unknown): boolean
  fromForm?(raw: string, field: FieldDef): unknown
  groq?: string
  optionsSchema?: Record<string, unknown>
  fieldKeys?: Record<string, Record<string, unknown>>
}
export function defineFieldType<const T extends FieldTypeDefinition>(def: T): T

// ------------------------------------------------------------------------------------------------ WS-K automation steps

/** What a plugin step's run() receives: ids, options, secrets, fetch, email and (0.20) the plugin context as the run-as credential. */
export interface AutomationStepContext<O = Record<string, unknown>> {
  /** The plugin's effective options in the run's project (plugin option secrets included). */
  readonly options: O
  /**
   * A project automation secret, by name or by the "[secret:NAME]" placeholder the input carries. Only secrets the
   * step's `with` references in fields its withSchema marks `"x-secret": true`; anything else throws `secret_not_allowed`.
   */
  secret(name: string): string
  /** fetch() through the outbound SSRF guard (no redirects, 30 s). In a dry run only GET and HEAD are sent. */
  fetch(url: string | URL, init?: RequestInit): Promise<Response>
  /** The plugin's logger; warnings and errors show in Settings › Modules & plugins (health). */
  readonly log: PluginLogger
  /**
   * WS-N (0.10): send an email through the project's email settings (sandbox, suppressions, the email log with source
   * "plugin"). Throws `dry_run_side_effect` in a dry run. Resolves with the log entry; a queued retry counts as accepted.
   */
  readonly email: { send(message: { to: string | string[]; subject: string; text: string; html?: string; replyTo?: string }): Promise<{ id: string; status: string; to: string[]; error?: string }> }
  /** Aborted when the step times out (timeoutSeconds) or the run is cancelled. */
  readonly signal: AbortSignal
  /** runId:stepId[@iteration]:attempt; the same when a crashed attempt resumes. Send it to APIs that deduplicate. */
  readonly idempotencyKey: string
  /**
   * 0.20: the plugin context (content, llm, store, audit, …) acting as the automation's run-as credential, so reads and
   * writes follow its permissions, validation and history like the built-in content.* steps.
   */
  context(): PluginContext<O>
  /** 0.20: a content transaction id derived from idempotencyKey: pass it to ctx.content.actions so a resumed attempt does not write twice. */
  readonly transactionId: string
  /** True in a dry run (unless the step is in `perform`): do not cause side effects. */
  readonly dryRun: boolean
  readonly attempt: number
  /** Run, automation, project, dataset and step ids. */
  readonly run: string
  readonly automation: string
  readonly project: string
  readonly dataset: string
  readonly step: string
}

/**
 * TES-857: form hints a field of a plugin step's withSchema may carry (docs/reference/plugin-api/routes-and-tools.md#forms-for-plugin-steps).
 * Fields without them get the best form their schema allows.
 */
export interface AutomationFieldHints {
  /** The label (default: the key in words, "webhookUrl" → "Webhook URL"). */
  title?: string
  /** Help under the field. */
  description?: string
  /**
   * The control: `text` (one line), `textarea` (long text), `switch`, `document` (a document id: the trigger's, the loop's
   * item, a picked one or a value), `type` / `types` (document types), `field` (a field of the type named by "x-type-from"),
   * `locale` / `locales`, `timezone`, `dataset`, `member` / `members` (user ids), `channel` (a notification channel id),
   * `datetime` (an ISO date and time), `duration` (an ISO 8601 duration), `keyValue` (name → value rows), `json`, `hidden`.
   */
  'x-ui'?: 'text' | 'textarea' | 'switch' | 'document' | 'type' | 'types' | 'field' | 'locale' | 'locales' | 'timezone' | 'dataset' | 'member' | 'members' | 'channel' | 'datetime' | 'duration' | 'keyValue' | 'json' | 'hidden'
  /** Under "More options" (an optional field most automations leave as it is). */
  'x-advanced'?: boolean
  /** Words for `enum` values: { "low": "Low priority" }. */
  'x-labels'?: Record<string, string>
  /** Long text: a text area that keeps line breaks. */
  'x-multiline'?: boolean
  /** The sibling field that names the document type (for `x-ui: "field"`). */
  'x-type-from'?: string
}

export interface AutomationStepDefinition<O = Record<string, unknown>, I = any, R = unknown> {
  /** `^[a-z][a-z0-9-]{0,47}$`; the step type is `plugin:<plugin>/<name>`. */
  name: string
  title: string
  /** One sentence for people, shown in the step palette and the step dialog (default: the description's first sentence). At most 200 characters. */
  summary?: string
  /** For agents: what it does, when to use it, what it returns. */
  description: string
  /** Palette group (default `plugin`). */
  group?: 'logic' | 'content' | 'ai' | 'people' | 'outbound' | 'plugin'
  /** `none` (pure), `content` or `external` (calls out; enabling may need approval). */
  sideEffect: 'none' | 'content' | 'external'
  /**
   * JSON Schema of `with` (type object). Mark fields that accept `{ "secret": "NAME" }` with `"x-secret": true`.
   * The Studio builds the step's form from it; each field may carry form hints (AutomationFieldHints): `title`,
   * `description`, `"x-ui"`, `"x-advanced"`, `"x-labels"`, `"x-multiline"`.
   */
  withSchema: Record<string, unknown>
  /** JSON Schema of the output ($steps.<id>). Field `title`s label the output on a run's page. */
  outputSchema: Record<string, unknown>
  /** Permissions the run-as credential needs (e.g. `["content:read"]`). */
  needs?: Permission[]
  /** Dry runs: `run` (no side effects; runs as usual), `simulate` (runs with ctx.dryRun true), `skip` (mockOutput). */
  dryRun: 'run' | 'simulate' | 'skip'
  /** Output of a skipped dry run: a JSON value or a function of the input. */
  mockOutput?: Record<string, unknown> | ((input: I) => unknown)
  /** The step. Its return value (JSON) is the output; a throw fails the step with `plugin_step_failed`. */
  run(ctx: AutomationStepContext<O>, input: I): R | Promise<R>
}
export function defineStep<O = Record<string, unknown>, I = any, R = unknown>(step: AutomationStepDefinition<O, I, R>): AutomationStepDefinition<O, I, R>

/** 0.18: one sitemap URL as plugins see it (`id`, `type` and `lang` are stripped before the response). */
export interface PluginSitemapEntry {
  url: string
  lastModified?: string
  changeFrequency?: string
  priority?: number
  alternates: { languages: Record<string, string> }
  /** Absolute image URLs (`<image:image>` in the XML). */
  images?: string[]
  /** The published document behind the URL (`null` for archive pages, language roots and app routes). */
  id: string | null
  type: string
  lang: string
  /** What the URL is: a document, an archive, a language root without a front page document, or an app route. A plugin's own entries may leave it out. */
  kind?: 'document' | 'archive' | 'root' | 'app'
}
export interface PluginSitemapEvent<O = Record<string, unknown>> { ctx: PluginContext<O>; site: string; entries: PluginSitemapEntry[] }
/**
 * `pageSize`: URLs per file of the sitemap index. `servedFrom` (0.98): where the site's sitemap is served, so the index
 * points at the right host: `website` (default: `<site URL>/sitemap.xml?page=n`) or `separe` (the CMS route, cross-submit).
 */
export type PluginSitemapResult = PluginSitemapEntry[] | { entries?: PluginSitemapEntry[]; pageSize?: number; servedFrom?: 'website' | 'separe' }

export interface PluginDefinition<O = Record<string, unknown>> {
  /** Contract version: 2, the only one (the default; leave it out). */
  apiVersion?: 2
  /** `^[a-z][a-z0-9-]{0,47}$`. Routes mount at `/plugins/<name>/`, Studio assets at `/admin/plugins/<name>/`. */
  name: string
  /** Semver. */
  version: string
  title?: string
  description?: string
  /**
   * 0.31: the plugin's icon in Server admin › Modules & plugins and Settings › Modules & plugins: a lucide icon name (`'Rocket'`), or a 24 × 24
   * stroke SVG in the plugin, `new URL('./icon.svg', import.meta.url)` (or `'./icon.svg'`, relative to the module).
   * Wins over the manifest's `icon` (docs/reference/plugin-catalog.md#icons).
   */
  icon?: string | URL
  /** Options schema (fields). Settings › Modules & plugins (Configure) renders it as a form; `options: { secret: true }` hides a value. */
  options?: FieldDef[]
  /** Types merged into every project where the plugin is enabled (read-only in the schema builder). */
  schemaTypes?: TypeDef[]
  hooks?: PluginHooks<O>
  /**
   * Hooks (beforeWrite, onPublish) also receive documents of private types and private assets (form
   * submissions, personal data). Default false: those documents are left out (since 0.5). The operator can override
   * this per plugin with `{ use, includePrivate }` in the server config.
   */
  includePrivate?: boolean
  routes?(router: Hono, api: PluginRouteApi<O>): void
  mcpTools?(tc: PluginToolContext<O>): PluginTool<O>[]
  validators?: Record<string, PluginValidator<O>>
  /** WS-L: custom field types, registered instance-wide (they cannot replace core types). */
  fieldTypes?: FieldTypeDefinition[]
  /**
   * WS-K (0.10): automation step types, registered as `plugin:<name>/<step>` and available in the projects where the
   * plugin is enabled (docs/reference/plugin-api/routes-and-tools.md#automation-steps).
   */
  automationSteps?: AutomationStepDefinition<O>[]
  /** TES-534: background job handlers, scheduled with ctx.jobs (docs/reference/plugin-api/context.md#background-jobs). */
  jobs?: Record<string, PluginJobDefinition<O> | PluginJobDefinition<O>['run']>
  /** TES-518: widgets for the instance, organization or project dashboards (docs/reference/plugin-api/context.md#dashboard-widgets). */
  dashboardWidgets?: PluginDashboardWidget<O>[]
  /** TES-587: file sources for Media › Attachments (docs/reference/plugin-api/routes-and-tools.md#file-sources). */
  fileSources?: PluginFileSource<O>[]
  /**
   * 0.18: adjust the project's sitemap (`GET /p/:pid/v1/routes/:dataset/sitemap(.xml)`). Receives the entries built from
   * the route index (with the document `id`, `type` and `lang` of each URL) and returns the entries to publish, and
   * optionally the page size of the sitemap index. Plugins run in load order; the built-in SEO plugin uses it.
   */
  sitemap?(event: PluginSitemapEvent<O>): PluginSitemapResult | void | Promise<PluginSitemapResult | void>
  /**
   * 0.44: checks of the plugin's own keys in a document type's `options` (e.g. `options.og`), run while the schema is
   * meta-validated. Return issues with paths relative to the key; any issue refuses the save (`422 invalid_schema`).
   */
  typeOptions?: Record<string, (value: unknown, info: { type: TypeDef; types: TypeDef[]; /** A GROQ-lite parse error, or null. */ checkExpression(expr: string): string | null }) => { path?: string; message: string }[]>
  /**
   * What each part of the manifest's `parts` adds. A part has its own switch (`<plugin>.<part>`) next to the plugin's;
   * while it is off, its routes answer 404 and its tools, types, validators and widgets are not there
   * (docs/reference/plugin-api/options-and-hooks.md#parts). Hooks, the sitemap and type options stay on the plugin.
   */
  parts?: Record<string, Pick<PluginDefinition<O>, 'routes' | 'mcpTools' | 'schemaTypes' | 'validators' | 'dashboardWidgets'>>
  /** Browser ES module for the Studio. `entry` is a file URL or absolute path; `assets` (default: its folder) is served. */
  studio?: { entry: string | URL; assets?: string | URL }
  /** Once at server start. May return a cleanup function (called on shutdown). */
  setup?(api: PluginSetupApi): void | (() => void) | Promise<void | (() => void)>
  /**
   * v2: the manifest (docs/reference/plugin-catalog.md): the object, or `new URL('./manifest.json', import.meta.url)`.
   * Without it the runtime reads package.json `separe.manifest` or `manifest.json` next to the module.
   */
  manifest?: PluginManifest | string | URL
  /** v2: a folder of agent skills (`<folder>/<skill>/SKILL.md`). Default: `skills/` next to the module. */
  skills?: string | URL
  /** 0.30: the plugins whose routes this plugin calls with `ctx.plugins.call` (a permission: other calls are refused). */
  calls?: string[]
  /**
   * 2026-11-17: the plugin's settings screens (wins over the manifest's `settings`). Project pages appear in each
   * project's Settings, instance pages (only `instanceOnlyOptions`: keys, providers) in Server admin › Plugin settings, while
   * the plugin is on (docs/reference/plugin-api/options-and-hooks.md#settings-screens).
   */
  settings?: PluginSettingsPage[]
  /** 2026-11-17: what the settings screens say first (wins over the manifest's `about`). */
  about?: PluginAbout
  /**
   * 2026-11-17: draw the live preview of a project settings page that declares `preview`, from the options in effect
   * with the form's unsaved values on top. `ctx` is the project's plugin context. Return a PNG, JPEG, WebP or GIF image
   * of at most 5 MB (docs/reference/plugin-api/options-and-hooks.md#settings-previews).
   */
  settingsPreview?(event: { scope: 'project'; page: string; options: O; ctx: PluginContext<O> }): PluginSettingsPreviewImage | Promise<PluginSettingsPreviewImage>
  /**
   * 0.121: the plugin's own rules for project options, run on every write (settings pages, the settings file, the
   * plugin's ctx.configure) after the options schema passed. `options` is what would be stored, `previous` what is
   * stored now, `types` the project's schema types, `settings` the project settings. Return the problems; any answers
   * `422 invalid_options` with them as `details` (docs/reference/plugin-api/options-and-hooks.md#option-rules).
   */
  checkOptions?(event: { options: O; previous: O; types: unknown[]; settings: Record<string, unknown> }): { path: string; message: string; hint?: string }[]
}

/** TES-518: who looks at a dashboard, for a widget's `visible`. */
export interface DashboardWidgetAccess {
  scope: 'instance' | 'organization' | 'project'
  /** The person (a user id), or null for a token that acts for nobody. */
  person: string | null
  superadmin: boolean
  /** Project: the project role; organization: administrator, developer or member. */
  role: string | null
  /** Project: a permission (`content:read`, `admin`, …). Organization: `admin`, `activity:read`, `content:read`. Instance: `admin`. */
  can(permission: string): boolean
  moduleOn(name: string): boolean
  pluginOn(name: string): boolean
}
/**
 * TES-587: a file source of a plugin: files the plugin keeps outside the media library, shown in Media › Attachments
 * next to comment attachments and form uploads (docs/reference/plugin-api/routes-and-tools.md#file-sources). Its id is
 * `<plugin>.<name>`. Every function runs with the caller's permissions (`ctx.can`) for one dataset; the server has
 * already checked `files:manage` there. Return only the files the caller may see.
 */
export interface PluginFileSource<O = Record<string, unknown>> {
  /** Lowercase letters, digits and dashes; unique in the plugin. */
  name: string
  /** The source badge: "Signed contracts". */
  label: string
  /** One sentence for agents and the source filter. */
  description?: string
  /** What deleting does (shown in the confirmation). Without `delete`, files cannot be deleted here. */
  deleteRule?: string
  /** The files of `ctx.dataset` the caller may manage. */
  list(ctx: PluginContext<O>): PluginFile[] | Promise<PluginFile[]>
  /** The bytes of one file (at most 50 MB), or null when it is gone. */
  read(ctx: PluginContext<O>, id: string): Uint8Array | ArrayBuffer | null | Promise<Uint8Array | ArrayBuffer | null>
  /** Delete files; return the ids it deleted. The server records the deletion in the activity log. */
  delete?(ctx: PluginContext<O>, ids: string[]): string[] | Promise<string[]>
}
/** TES-587: one file of a plugin file source. */
export interface PluginFile {
  /** Unique in the source and dataset (up to 200 characters, no control characters). */
  id: string
  name: string
  /** The file's type. Served with nosniff and a sandboxing CSP; only raster images and PDFs open inline. */
  mimeType: string
  size: number
  /** ISO time. */
  createdAt: string
  /** live (default), trashed, pending or unused. */
  state?: 'live' | 'trashed' | 'pending' | 'unused'
  /** A user id (usr_…) when a person uploaded it. */
  uploadedBy?: string | null
  /** Where it is used, with a label (no personal data the caller could not read there). */
  usedIn?: { label: string; documentId?: string; documentType?: string }[]
  /** Lowercase email addresses the file is about (the "files of this person" filter). */
  subjects?: string[]
}

/** TES-518: a dashboard widget. Its id is `<plugin>.<name>`; the Studio module draws it (`dashboardWidgets` of defineStudioPlugin). */
export interface PluginDashboardWidget<O = Record<string, unknown>> {
  /** `^[a-z][a-z0-9-]{0,47}$`, unique per scope. */
  name: string
  scope: 'instance' | 'organization' | 'project'
  /** Up to 60 characters. */
  title: string
  /** One sentence for people and agents (up to 300 characters). */
  description: string
  category: 'technical' | 'marketing' | 'editorial'
  /** TES-725: its width in grid columns, 3 to 12 (6 is half the row, 12 the whole row). Default 6. */
  width?: number
  /** Read as `width` 6 (`half`) or 12 (`full`). */
  size?: 'half' | 'full'
  /** JSON schema (type object) of the parameters `data` takes: the dashboard uses the `default` values, get_widget_data { settings } may read others. */
  settings?: Record<string, unknown>
  /** Shown only where the plugin is on and this returns true (default: always). */
  visible?(access: DashboardWidgetAccess, info: { scope: string; project: { id: string; name: string } | null; organization: { id: string; name: string } | null; options: O }): boolean
  /**
   * What the card shows, for the Studio and for agents (get_widget_data). Project scope: the plugin context, read-only;
   * elsewhere `{ plugin, options, log, organization }`. `ctx.dashboard` has the scope, the id, the person and `call`.
   */
  data?(ctx: PluginContext<O> & { dashboard: { scope: string; id: string | null; person: string | null; call<T = unknown>(req: { method: 'GET'; path: string; query?: Record<string, unknown> }): Promise<T> } }, settings: Record<string, unknown>): unknown
}

/** What `settingsPreview` returns. */
export interface PluginSettingsPreviewImage { contentType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; body: Uint8Array | ArrayBuffer }

/** What a plugin's settings screens say first (docs/reference/plugin-api/options-and-hooks.md#orientation). */
export interface PluginAbout {
  /** One or two plain sentences: what the plugin does. */
  summary?: string
  /** Where its results show up, e.g. ["The SEO tab in the editor", "sitemap.xml"] (up to 8). */
  results?: string[]
  /** What instance admins set on the server-wide pages (Server admin › Plugin settings): keys, providers, server limits. */
  instance?: string
  /** What people usually set in each project (Settings › Plugin settings). */
  project?: string
  /** The plugin's page in Separe's Help, e.g. "guides/seo". Plugins with their own docs set the manifest's `docs` URL. */
  guide?: string
}

/** One settings screen of a plugin. Give exactly one of `fields`, `sections` or `component`. */
export interface PluginSettingsPage {
  /** `^[a-z][a-z0-9-]{0,47}$`, unique per scope; part of the URL. */
  id: string
  /** The page's name in the tabs (up to 60 characters). */
  title: string
  /** One or two sentences under the title. */
  description?: string
  /**
   * `project`: set by each project's admins (the server's separe.config entry gives the defaults). `instance`: only the
   * `instanceOnlyOptions` (keys, providers, server limits), set by instance admins in Server admin › Plugin settings.
   */
  scope: 'instance' | 'project'
  /** A lucide icon name for the tab. */
  icon?: string
  /** Option names, in order: the Studio renders the form from the options schema. */
  fields?: string[]
  /** Or groups of options, each a card with a title and a description. */
  sections?: { title?: string; description?: string; fields: string[] }[]
  /** Or a settings component of the Studio module: `defineStudioPlugin({ settings: { '<name>': Component } })` (project pages). */
  component?: string
  /** Sort key within the scope (default: the order they are declared). */
  order?: number
  /** A live preview next to the form, drawn by the plugin's `settingsPreview` (project fields and sections pages). */
  preview?: true | { title?: string; description?: string; /** "<width>/<height>", e.g. "1200/630" (default 16/9). */ aspect?: string }
  /**
   * A Studio tool of the plugin that edits these options, "<tool>" or "<tool>#<tab>" (project pages): the settings
   * screen links there instead of showing a second form. The settings API still reads and writes the page.
   */
  tool?: string
  /** The part of the plugin the page belongs to: the page is there while that part is on. */
  part?: string
}

/** v2: a plugin manifest, `manifestVersion` 1 (docs/reference/plugin-catalog.md). */
export interface PluginManifest {
  manifestVersion: 1
  name: string
  version: string
  title: string
  description: string
  author?: string | { name: string; url?: string; email?: string }
  license?: string
  keywords?: string[]
  /** A Studio (lucide) icon name, e.g. "Search", or a relative path to an SVG icon in the plugin, e.g. "./icon.svg". */
  icon?: string
  category?: 'ai' | 'seo' | 'content' | 'media' | 'editing' | 'integrations' | 'automation' | 'analytics' | 'commerce' | 'developer' | 'localization' | 'security' | 'widgets' | 'other'
  homepage?: string
  repository?: string
  docs?: string
  builtin?: boolean
  /** The project default when the config entry does not set `enabled`. */
  defaultEnabled?: boolean
  /** Parts with their own switch; `guide` is the part's page in Separe's Help (default: `about.guide`). */
  parts?: { name: string; title: string; description?: string; /** Default: true. */ defaultEnabled?: boolean; guide?: string }[]
  compatibility: { separe: string; pluginApi: 2 | 2[]; node?: string }
  extensionPoints?: string[]
  provides?: Record<string, unknown>
  network?: { outbound?: boolean; hosts?: string[]; optionHosts?: string[]; note?: string }
  permissions?: Permission[] | Record<string, Permission>
  options?: FieldDef[]
  /** 0.30: the plugins whose routes this plugin calls with `ctx.plugins.call`. */
  calls?: string[]
  /**
   * Options only an instance admin sets (API keys, providers, server limits); projects cannot set them. Every other
   * option is set per project, with the server's separe.config entry as its default.
   */
  instanceOnlyOptions?: string[]
  /** 2026-11-17: the plugin's settings screens. */
  settings?: PluginSettingsPage[]
  /** 2026-11-17: what the settings screens say first. */
  about?: PluginAbout
  [key: `x-${string}`]: unknown
}

export type SeparePlugin<O = Record<string, unknown>> = Readonly<PluginDefinition<O> & { apiVersion: 2 }>

export function definePlugin<O = Record<string, unknown>>(plugin: PluginDefinition<O>): SeparePlugin<O>

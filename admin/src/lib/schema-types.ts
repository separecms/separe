// The schema as the Studio reads it. The definition format is the public one of sdk/schema.d.ts (what a project writes
// in its schema files); this file only adds what the server puts on the resolved schema and what the Studio reads
// loosely (`options`). Never restate a key here that sdk/schema.d.ts has.
// Relative imports only: the pure models that `node --test` loads (screens/schema/model.ts, fields/properties/model.ts)
// take their types from here, and the server's typecheck reads them without the Studio's aliases.
import type {
  ConditionalFlag, CustomRule, EditorOption as SdkEditorOption, FieldDef as SdkFieldDef, FieldWidth, Fieldset, MemberDef as SdkMemberDef,
  Rule as SdkRule, TypeDef as SdkTypeDef,
} from '../../../sdk/schema.d.ts'
import type { FormOptions } from './form-types.ts'

export type { ConditionalFlag, Fieldset }

/** A validation rule, read without telling the three kinds apart (a GROQ-lite rule has `expr`). */
export interface Rule extends SdkRule, Partial<Pick<CustomRule, 'expr'>> {}

/** What the resolved schema adds to a field, and the type options the Studio also reads at the top level (`opt()` in lib/fieldtypes). */
interface ResolvedField {
  options?: Record<string, any>
  validation?: Rule | Rule[]
  fields?: FieldDef[]
  of?: MemberDef[]
  width?: FieldWidth
  /** TES-482: a field of type `inverse`: the reference field it is the other side of, and its GROQ. */
  from?: { type: string; path: string; multiple?: boolean; /** TES-569: a byline: the reference sits in each item's `person` */ via?: string }
  /** Also of rollups and formulas (TES-482, N2): the compiled expression. */
  groq?: string
  returns?: 'string' | 'number' | 'boolean' | 'date' | 'list'
  /** TES-482 (N3), the `mention` member of a block: people can be mentioned too ({ _type: "mention", user }). */
  people?: boolean
  /** WS-H: `terms` fields as stored, and the reference fields they resolve to. */
  taxonomy?: string
  allowCreate?: boolean
  leafOnly?: boolean
  /** WS-I: allow a strong reference from a public type to a private one */
  allowPrivateRef?: boolean
  layout?: string
  kinds?: string[]
  roles?: string[]
  step?: number
  tone?: 'info' | 'warning' | 'success'
}
export interface FieldDef extends Omit<SdkFieldDef, keyof ResolvedField>, ResolvedField {}

// WS-G page builder: presentation metadata on array members (see components/pagebuilder).
export interface MemberPreview { image?: string; description?: string; category?: string }
/** 0.17: a page-builder variant is an item of the `options.list` of a member's string field (usually `variant`). */
export interface MemberVariant { value: string; title?: string; image?: string; description?: string }
export type MemberPreset = Omit<NonNullable<SdkMemberDef['presets']>[number], 'value'> & { value: Record<string, any> }
export type MemberDef = Omit<FieldDef, 'name'> & { name?: string; preview?: MemberPreview; presets?: MemberPreset[] }

/** The resolved schema carries every key with its default resolved. */
export interface EditorOption extends SdkEditorOption {
  /** The built-in note type only: the note's own properties (the field `extraProperties`). */
  noteProperties?: boolean
}

export interface TypeDef extends Omit<SdkTypeDef, 'fields' | 'editor' | 'form' | 'presets' | 'options'> {
  fields: FieldDef[]
  editor?: EditorOption
  /** WS-I: public form intake (see lib/forms.ts) */
  form?: FormOptions
  presets?: MemberPreset[]
  options?: SdkTypeDef['options'] & { [key: string]: unknown }
  /** Set on types contributed by a plugin (read-only). */
  plugin?: string
}
/** `preview.select` of a type, or nothing when it has none. */
export type PreviewSelect = Partial<NonNullable<NonNullable<TypeDef['preview']>['select']>>
export interface SchemaDef { types: TypeDef[] }

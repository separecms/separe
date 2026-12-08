// WS-C (0.12): forms defined by the website's fields. A FormFieldSpec is what a website form says about one input
// (type, required, min/max, pattern, choices, consent); this module turns it into a schema field whose validation
// mirrors the frontend's rules, and back (so the Studio and agents can edit a form as a field list).
// 0.15 (WS-G): the implementation lives in the zero-dependency SDK (sdk/forms.js), so `defineForm()` in a frontend's
// schema, `validateForm()` in the browser and the server share one mapping and one set of rules.
import type { FieldDef } from '../schema/types.ts'
import type { FormFieldSpec } from './create.ts'
import * as sdk from '../../sdk/forms.js'

export const SPEC_TYPES = sdk.SPEC_TYPES as readonly FormFieldSpec['type'][]
export const PHONE_REGEX: string = sdk.PHONE_REGEX
export const HONEYPOTS: string[] = sdk.HONEYPOTS

interface SpecIssue { path: string; message: string }

/** Problems of a field list, with paths like `fields[2].pattern`. Empty when the list is usable. */
export const checkFieldSpecs = (fields: unknown, path = 'fields'): SpecIssue[] => sdk.checkFieldSpecs(fields, path)
/** An HTML-style pattern matches the whole value. */
export const anchored = (p: string): string => sdk.anchored(p)
/** The schema field for one website field. Validation mirrors the spec; messages name the field for readable errors. */
export const fieldFromSpec = (s: FormFieldSpec): FieldDef => sdk.fieldFromSpec(s as never) as unknown as FieldDef
/** The website field of a schema field (inverse of fieldFromSpec; best effort for hand-written types). */
export const specFromField = (f: FieldDef): FormFieldSpec | null => sdk.specFromField(f as never) as FormFieldSpec | null
/** A preview that shows who sent it: name-ish title, email-ish subtitle. */
export const formPreview = (fields: FieldDef[]) => sdk.formPreview(fields as never)

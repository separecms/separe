// 0.54 (TES-443, TES-449): properties of Notion-style pages, shared by the page editor (screens/editor/DocumentPage.tsx)
// and the database views (screens/pages, workstream P).
//
//  - PropertyValue: a schema property's value, read-only (table cells, board cards). Needs only the project context.
//  - PropertyInput: the compact editor of one schema property. Inside a document editor it uses the form context;
//    outside one (an inline-edited cell) it builds a minimal one from the project, given the row's `doc`.
//  - ExtraValue / ExtraInput: the same for a note's own property (`extraProperties[]`).
//  - model: which fields are the title, body and properties of a document-mode type, the compact kind of a field, and
//    the per-document property helpers (kinds, names, retyping, order).
export { PropertyValue, ExtraValue, OptionPill, Chip, RefChip, formatDate } from './PropertyValue'
export { PropertyInput, StandaloneForm, type PropertyInputProps } from './PropertyInput'
export { ExtraInput, ExtraProperties } from './ExtraProperties'
export { PropertyRow } from './PropertyRow'
export { ComputedValue, computedExplanation, ROLLUP_CALCS, FORMULA_RETURNS } from './computed' // TES-482 (N2)
export { Picker, usePhone } from './Picker'
export { EmojiPicker } from './EmojiPicker'
export { propertyIcon, EXTRA_ICON } from './icons'
export * from './model'

# Validation and descriptions

Validation keeps the website from breaking; descriptions tell editors and agents what a field is for. Both are part of the model, and agents read both: the MCP schema digest and `llms.txt` include type and field descriptions, rules and conditions.

Guides: [Content modeling: validation](../../../docs/guides/content-modeling/fields.md#validation), [Writing for agents](../../../docs/guides/content-modeling.md#writing-for-agents). Keys: [Schema reference: validation rules](../../../docs/reference/schema/fields.md#validation-rules). Codes: [Validation codes](../../../docs/reference/validation-codes.md).

## Rule objects, not rule builders

The schema is JSON on the server, so Sanity's rule builder does not exist. `defineField` throws when `validation` is a function, and the server answers a rule that is not an object with `invalid_rule` and the object to write instead.

```ts
// Incorrect (Sanity): throws in defineField
defineField({ name: 'title', type: 'string', validation: (rule) => rule.required().max(120) })

// Correct: one rule object
defineField({ name: 'title', type: 'string', validation: { required: true, max: 120 } })

// Correct: several rules, each with its own level and message
defineField({ name: 'title', type: 'string', validation: [
  { required: true, max: 120 },
  { max: 70, level: 'warning', message: 'Titles over 70 characters get truncated in search results' },
] })
```

| Need | Rule |
|---|---|
| Must be filled | `{ required: true }` |
| Length, item count, number range, date bounds | `{ min, max }` |
| Exact length | `{ length: 5 }` |
| Format | `{ regex: '^[A-Z]{2}\\d{4}$', regexName: 'product code' }` |
| Must not match | `{ regex: 'lorem ipsum', invert: true, message: 'Replace placeholder text' }` |
| Whole numbers | `{ integer: true }` |
| Unique across the type (or no duplicates in an array) | `{ unique: true }` (slugs are unique by default) |
| Advice, never blocking | `level: 'warning'` |
| A closed set of values | `options.list` on the field (unknown values fail with `not_in_list`) |

### Custom rules

Cross-field checks are GROQ-lite expressions that must be `true`. `@` is the value being validated, `^` its parent:

```ts
defineType({ name: 'event', type: 'document',
  validation: [{ expr: '!defined(@.endsAt) || @.endsAt > @.startsAt', message: 'The event must end after it starts' }],
  fields: [/* … */] })

defineArrayMember({ type: 'object', name: 'navItem', fields: [/* page, externalUrl */],
  validation: [{ expr: 'defined(@.page) != defined(@.externalUrl)', message: 'Set either page or externalUrl' }] })
```

Logic that GROQ-lite cannot express goes into a plugin validator (`{ plugin: '<plugin>.<validator>' }`, see the client skill `separe-best-practices`, its `plugins` reference).

## What validation does

- Every write validates and stores the result. **Drafts are saved even when invalid**, so editors and agents can work step by step.
- **Publishing needs zero errors.** Warnings never block.
- Strict writes (MCP tools by default, `strict` on the HTTP API) reject invalid drafts too and return exact `keyedPath`s.
- A strict write by an agent also refuses a field the schema does not have (`field_not_in_schema`, with the nearest name in `didYouMean`); other writes keep the value with an `unknown_field` warning, so removing a field from the schema keeps its data.

So: make `required` what the website cannot render without (a title, a slug, an image's alt where the image carries meaning). Make editorial advice (ideal lengths, recommended fields) a warning.

## Conditional fields

As in Sanity, `hidden` and `readOnly` take `true` or a condition, and so does `required` in `validation`. Each applies while its condition holds. A field hidden by its condition is skipped by validation, so a required hidden field never blocks publishing:

```ts
defineField({ name: 'hasCta', type: 'boolean' }),
defineField({ name: 'ctaLabel', type: 'string', hidden: { field: 'hasCta', op: '!=', value: true }, validation: { required: true } }),
defineField({ name: 'ctaLink', type: 'link', validation: { required: { field: 'ctaLabel', op: 'notEmpty' } } }),
defineField({ name: 'notes', type: 'text', readOnly: { field: 'locked', op: '==', value: true } }),
```

- A condition is `{ field, op, value? }`, `{ all: [...] }`, `{ any: [...] }` or `{ not: ... }`.
- `hidden` says when to hide, not when to show: flip a "show when" rule (`==` to `!=`, or wrap it in `{ not: ... }`).
- `hidden: true` only hides the field in the Studio; the value is still validated and agents can still write it.
- There are no `conditions`, `requiredIf` or `readOnlyIf` keys; the schema check refuses them and names the replacement.

Details: [Schema reference: conditional fields](../../../docs/reference/schema/fields.md#conditional-fields). Use conditions sparingly: a type with many of them is often two types.

## Descriptions written for people and agents

| Where | Write | Example |
|---|---|---|
| Type `description` | What one document is, tone, length, audience | "A news or blog article. Friendly, concise tone; 400-1200 words." |
| Field `description` | Intent, format, size, where it appears | "Shown on social cards; 1200×630." / "One sentence, no trailing period." |
| `options.list` items | `{ value, title }`, plus `description` for variants | `{ value: 'split', title: 'Split', description: 'Text left, image right.' }` |
| `message` field type | A note for editors that stores nothing | "Search engines show about **60 characters** of the title." |
| Project instructions | House rules for every type and AI surface (an admin sets them in the Studio, **Settings › AI**, or as `ai.instructions` in settings as code) | "British spelling. Always write alt text." |

- Write descriptions as instructions, not as labels ("Shown on cards in the blog list", not "Card text").
- Put hard requirements in validation, not only in descriptions: agents receive validation errors with paths and fix them.
- `initialValue` is a plain value (`false`, `'centered'`), never a function.
- `deprecated: { reason }` on a field warns writers (`deprecated_field`) while you move content away from it ([evolving-the-model](evolving-the-model.md)).

## Editor layout never changes data

`groups` (tabs), `fieldsets`, `width` and `placeholder` only arrange the form; rearrange freely. Use groups when a type has more than about ten fields (Content, SEO, Settings).

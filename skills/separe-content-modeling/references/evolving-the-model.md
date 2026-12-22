# Evolving the model

Schemas change while content exists. Separe classifies every change, reports its impact on real documents and refuses changes that would break published content unless forced. Plan model changes so content never ends up orphaned or invalid.

Guides: [Content modeling: evolving a schema](../../../docs/guides/content-modeling/deploying.md#evolving-a-schema), [Schema changes and impact](../../../docs/reference/schema/checks-and-changes.md#schema-changes-and-impact).

## Always look first

```bash
npx separe schema diff              # changes (+ added, ~ changed, BREAKING) and the impact table; nothing is saved
npx separe schema diff --exit-code  # exit 1 when there are changes (CI)
npx separe schema deploy            # applies; exit 2 when documents would fail validation
```

Show the user the diff and the impact table before any deploy that is not purely additive.

## Change classes

| Change | Class | What to do |
|---|---|---|
| New type, new optional field, new list value, new reference target, new description or title, relaxed rule, toggling `localized` | safe | deploy |
| Removed field | not breaking, but warned: `fields_removed_with_data` when documents still hold values (kept as `unknown_field`) | move the values first, or keep the field; clean up what is left afterwards (below) |
| New required field, tighter rule, removed list value (`list_options_removed`), removed reference target | breaking when documents would fail (`schema_breaking_change`, exit `2`) | fix content first, or deploy with `--force` after the user agreed and fix it afterwards |
| Breaking change no document fails (new required field on an empty type) | deploys with a `breaking_change_saved` warning | nothing |
| Layout only (`groups`, `fieldsets`, `width`, previews, presets) | safe | deploy |
| Making a field, tab or fieldset private or public (`field_made_private`, `field_made_public`) | not breaking; the website stops (or starts) getting the values at once | check the website does not need a field you make private |

## Safe sequences

### Add a required field to a type with content

1. Add it optional, with a `description`, and deploy.
2. Fill it (editors, or a migration: client skill `separe-migration`).
3. Add `required: true`; `schema diff` now shows zero failing documents; deploy.

### Rename a field

Never add a new field and delete the old one: the old values stay behind as `unknown_field`.

1. Rename it in code.
2. Move the values (a field inside a group or a list takes a path in `--from`: `seo.metaTitle`, `"steps[].heading"`; a field of a reusable group takes `--type <the object type>` and moves in every type that uses it). That is a server command, run where `@separecms/server` is installed, with an admin token: `npx separe-server migration rename-field --type post --from summary --to excerpt --no-schema --dry-run`, then without `--dry-run` ([Renaming a field](../../../docs/self-hosting/backups-and-migration.md#10-renaming-a-field)). It takes a snapshot and moves drafts too.
3. `npx separe schema deploy`.

A rename never merges two fields: when the new name is already a field, or documents hold a different value under both names, it stops with `409 conflict` and writes nothing. Merging two fields is a migration (below), then the old field is removed.

### Change a field's shape (string to reference, text to Portable Text, flat to localized)

1. Add the new field next to the old one; mark the old one `deprecated: { reason: 'Use author (a reference) instead' }`.
2. Convert with a migration (`defineMigration` from `separe/migrate`, run with `npx separe-server migration run`).
3. Switch the frontend to the new field, then remove the old one (the deploy warns until no values are left).

Toggling `localized` alone needs no migration: values are read leniently and normalized on the next write.

### Split or merge types

Create the new types, migrate documents with `create` and `delete` mutations in one migration (references must be rewritten in the same run), then remove the old type.

### Remove a list value or a reference target

Find the documents first: `npx separe documents query '*[_type == "event" && kind == "meetup"]{_id}' --perspective raw`. Change each one (`npx separe documents patch <id> --set kind=talk --dry-run`, then without `--dry-run`), then deploy.

### Clean up after a change

A deploy never removes content. Values of removed fields, values of an old type and list items of removed types stay in the documents, and `schema diff` warns with the count per kind. The Studio lists them in **Schema › the type › Data check** ([Data integrity](../../../docs/guides/data-integrity.md)).

List them, then clean up what the user no longer needs, with the data integrity routes:

```bash
npx separe api GET '/p/{project}/v1/data/integrity/production' --query type=post
npx separe api POST '/p/{project}/v1/data/integrity/production/clean' --data '{"type": "post", "kinds": ["unknown_field"], "dryRun": true}'
npx separe api POST '/p/{project}/v1/data/integrity/production/clean' --data '{"type": "post", "kinds": ["unknown_field"]}'
```

Show the dry run first. A clean-up changes published versions at once (`"versions": "drafts"` leaves them alone), and every change is a history entry.

## Changing the localization model of a type

Switching `i18n` between `field` and `document` is a content migration: field-level values `{ en, de }` must become one document per language with `_lang` and `_translationOf`, or the reverse. Plan it with a migration and a snapshot; never flip the option on a type with content and hope.

## Rules

- `--force` and `--takeover` only with the user's explicit agreement, never in CI.
- After every deploy the server re-validates documents in the background; the Studio dashboard and `GET /p/<project>/v1/data/issues/<dataset>` list what now fails.
- Regenerate types after each change: `npx separe typegen`.
- People in the Studio can ask the AI assistant for a change instead. It makes types, taxonomies with their first terms and fields in one change, and answers with a card: the diff, the documents it affects, the server's check, and **Apply** or, for a schema in code, the `defineType` code and `npx separe schema deploy` to copy ([Schema changes](../../../docs/guides/ai-assistant.md#schema-changes)). When the user pastes such code, replace the whole type in `separe.config.ts` with it and run `schema diff` before the deploy, as for any change.

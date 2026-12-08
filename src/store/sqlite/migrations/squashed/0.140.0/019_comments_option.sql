-- TES-623 (0.101): the editor's side panel is the only place of comments. `options.comments` of a document type is true
-- or false now: the Discussion tab and the Comments section below the content are gone, and with them the object form
-- { discussion?, tab? } (src/schema/dates.ts). Every object form meant "comments on", so it becomes true. Schemas are
-- stored as compact JSON (JSON.stringify), every version of them, so the text replacement finds each written form.
-- Twin: src/store/postgres/migrations/019_comments_option.sql.
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{}', '"comments":true') WHERE definition LIKE '%"comments":{}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"discussion":true}', '"comments":true') WHERE definition LIKE '%"comments":{"discussion":true}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"discussion":false}', '"comments":true') WHERE definition LIKE '%"comments":{"discussion":false}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"tab":true}', '"comments":true') WHERE definition LIKE '%"comments":{"tab":true}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"tab":false}', '"comments":true') WHERE definition LIKE '%"comments":{"tab":false}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"discussion":true,"tab":true}', '"comments":true') WHERE definition LIKE '%"comments":{"discussion":true,"tab":true}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"tab":true,"discussion":true}', '"comments":true') WHERE definition LIKE '%"comments":{"tab":true,"discussion":true}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"discussion":true,"tab":false}', '"comments":true') WHERE definition LIKE '%"comments":{"discussion":true,"tab":false}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"tab":false,"discussion":true}', '"comments":true') WHERE definition LIKE '%"comments":{"tab":false,"discussion":true}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"discussion":false,"tab":true}', '"comments":true') WHERE definition LIKE '%"comments":{"discussion":false,"tab":true}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"tab":true,"discussion":false}', '"comments":true') WHERE definition LIKE '%"comments":{"tab":true,"discussion":false}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"discussion":false,"tab":false}', '"comments":true') WHERE definition LIKE '%"comments":{"discussion":false,"tab":false}%';
UPDATE schema_versions SET definition = REPLACE(definition, '"comments":{"tab":false,"discussion":false}', '"comments":true') WHERE definition LIKE '%"comments":{"tab":false,"discussion":false}%';

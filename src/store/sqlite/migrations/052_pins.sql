-- Pins of the calm Studio (TES-779): a person's pinned documents, views, Structure places and tools, kind `pin` of
-- saved_views (src/views/pins.ts). One row per person, project and target: `name` holds the target key
-- (doc:<type>/<id>, view:<type>/<view id>, place:<structure path> or tool:<tool id>), so pinning it again finds the row.
-- Twin: src/store/postgres/migrations/052_pins.sql.
CREATE UNIQUE INDEX saved_views_pin ON saved_views (owner, scope, name) WHERE kind = 'pin';

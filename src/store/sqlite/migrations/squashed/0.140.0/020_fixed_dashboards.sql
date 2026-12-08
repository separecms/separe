-- Fixed dashboards (TES-640, 2026-11-27): dashboards are fixed, role-aware sets of widgets, so the layouts people
-- arranged and the defaults admins set are gone with their table. The project's Quick links are project settings
-- (settings.dashboard.quickLinks, src/dashboards/settings.ts).
-- Twin: src/store/postgres/migrations/020_fixed_dashboards.sql.
DROP TABLE dashboard_layouts;

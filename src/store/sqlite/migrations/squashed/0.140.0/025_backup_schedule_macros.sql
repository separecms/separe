-- One cron parser (TES-678, 2026-11-30): @daily, @weekly and @monthly mean standard cron everywhere (00:00 UTC), where
-- project backup schedules read them as 03:00 UTC. Stored schedules that use them are written out as the 03:00
-- expressions they meant, so they keep their time. @hourly and @every mean what they did. Server backups store a
-- frequency and a time (the instance setting 'instance.backups'), never a macro; automations keep the standard meaning.
-- Twin: src/store/postgres/migrations/025_backup_schedule_macros.sql.
UPDATE backup_schedules SET cron = '0 3 * * *' WHERE lower(trim(cron)) = '@daily';
UPDATE backup_schedules SET cron = '0 3 * * 0' WHERE lower(trim(cron)) = '@weekly';
UPDATE backup_schedules SET cron = '0 3 1 * *' WHERE lower(trim(cron)) = '@monthly';

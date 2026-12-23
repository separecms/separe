-- Planned publishing waits for a person when whoever planned it may no longer publish it.
-- planner: who is responsible for the plan ({ id, automation?, starter? }); null on rows planned before this column
--          (the release's scheduled_by or created_by, the schedule's created_by stand for it).
-- waiting: why it was held back at its time ({ since, code }); null when it is not waiting. The state stays 'scheduled'.
ALTER TABLE releases ADD COLUMN planner TEXT;
ALTER TABLE releases ADD COLUMN waiting TEXT;
ALTER TABLE document_schedules ADD COLUMN planner TEXT;
ALTER TABLE document_schedules ADD COLUMN waiting TEXT;

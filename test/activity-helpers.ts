// Activity log reads for tests: the newest events of a project (or of the whole instance), optionally of one action
// (`document.published`, or a prefix `document.*`).
import type { App } from '../src/server/context.ts'
import type { ActivityEvent } from '../src/activity/types.ts'
import { parseActivityDims } from '../src/activity/filters.ts'

export function activityEvents(app: App, f: { projectId?: string; action?: string; limit?: number } = {}): ActivityEvent[] {
  const dims = parseActivityDims(f.action ? { action: f.action } : {}, { level: f.projectId ? 'project' : 'instance' })
  return app.activity.store.page(f.projectId ? { projectId: f.projectId } : {}, dims, { from: null, to: null }, { offset: 0, pageSize: f.limit ?? 50, sort: 'time', order: 'desc' }).events
}

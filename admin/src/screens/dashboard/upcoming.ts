// What the "upcoming" widget's data provider answers: the dashboard's Coming up and the one beside Content's recent edits.
export interface UpcomingData { entries: { id: string; kind: string; status: string; at: string; date: string; allDay: boolean; title: string; type: string | null; typeTitle: string | null; documentId: string | null }[]; total: number }
export const UPCOMING_KIND: Record<string, string> = { publish: 'Publishes', unpublish: 'Unpublishes', release: 'Release', planned: 'Planned' }

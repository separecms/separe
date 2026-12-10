// 2026-12-10: the health report of the server (GET /v1/instance/doctor; the shape is src/setup/doctor-checks.ts) and how
// the Studio shows a check's status and area. Server admin › Health and the Server health widget read it.
import { Bot, CircleArrowUp, CircleCheck, CircleMinus, CircleX, Database, DatabaseBackup, Globe, HardDrive, Mail, Settings2, ShieldCheck, TriangleAlert, type LucideIcon } from 'lucide-react'
import type { Tone } from './tone'

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'skip'
export interface StudioLink { label: string; path: string; note?: string }
export interface HealthCheck {
  id: string; title: string; area?: string; status: CheckStatus; message: string; hint?: string; why?: string; docs?: string
  screen?: StudioLink; links?: StudioLink[]; call?: { label: string; method: 'POST'; path: string }; commands?: string[]
  details?: Record<string, unknown>; ms?: number
}
export interface HealthReport { ok: boolean; version: string; where: string; generatedAt: string; summary: Record<CheckStatus, number>; areas?: { id: string; title: string }[]; checks: HealthCheck[] }
/** The answer of a check's `call`. */
export interface HealthCallResult { message?: string; status?: 'ok' | 'warn' | 'fail' }

/** A status is an icon and a word, never a colour alone; `text` colours the icon. */
export const CHECK_STATUS: Record<CheckStatus, { label: string; plural: string; icon: LucideIcon; tone: Tone; text: string }> = {
  fail: { label: 'Failed', plural: 'Failed', icon: CircleX, tone: 'bad', text: 'text-destructive' },
  warn: { label: 'Warning', plural: 'Warnings', icon: TriangleAlert, tone: 'warn', text: 'text-amber-600 dark:text-amber-400' },
  ok: { label: 'Passed', plural: 'Passed', icon: CircleCheck, tone: 'ok', text: 'text-emerald-600 dark:text-emerald-400' },
  skip: { label: 'Skipped', plural: 'Skipped', icon: CircleMinus, tone: 'plain', text: 'text-muted-foreground' },
}

/** Icons of the areas the server names (report.areas); an area without one gets a generic icon. */
const AREA_ICONS: Record<string, LucideIcon> = {
  configuration: Settings2, security: ShieldCheck, database: Database, storage: HardDrive, email: Mail, ai: Bot, network: Globe, backups: DatabaseBackup, version: CircleArrowUp,
}
export const areaIcon = (id: string): LucideIcon => AREA_ICONS[id] ?? Settings2

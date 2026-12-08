// TES-281: what the builder's views share: the working definition and its edits, step and trigger metadata, validation
// issues, the selection, the last test run and permissions. The canvas, steps view, side panel and JSON tab read it here.
import { createContext, useContext } from 'react'
import type { AutomationExtras, Run, SecretInfo, StepStatus, StepTypeMeta, TriggerTypeMeta, ValidationIssue } from '@/lib/automations'
import type { Def, Where } from './graph'

export interface Selection { node: string | null; field?: string; nonce?: number }
export interface BuilderCtxValue {
  pid: string
  def: Def
  /** Applies an edit to the working definition (unsaved until "Save draft"). */
  edit: (fn: (d: Def) => Def) => void
  stepTypes: StepTypeMeta[]
  triggerTypes: TriggerTypeMeta[]
  metas: Map<string, StepTypeMeta>
  issues: ValidationIssue[]
  /** Issues per node id ("$trigger" for the trigger, "*" for the automation as a whole). */
  byNode: Map<string, ValidationIssue[]>
  validating: boolean
  selection: Selection
  select: (node: string | null, field?: string) => void
  /** Opens the step palette; the picked type is inserted at `where`. */
  addStep: (where?: Where) => void
  /** Removes a step, asking first when it has branch contents. */
  removeStep: (id: string) => void
  testRun: Run | null
  /** Last status of each step in the test run. */
  testStatus: Map<string, StepStatus>
  secrets: SecretInfo[]
  newSecret: () => void
  canWrite: boolean
  /** The saved automation's engine fields (incoming hook URL, next schedule fire, run-as credential). */
  extras: AutomationExtras
}
export const BuilderCtx = createContext<BuilderCtxValue | null>(null)
export function useBuilder(): BuilderCtxValue {
  const v = useContext(BuilderCtx)
  if (!v) throw new Error('useBuilder outside the automation builder')
  return v
}

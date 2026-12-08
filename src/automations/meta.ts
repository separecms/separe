// TES-281: the engine's single import point for step/trigger metadata and static validation (WS-M's registry).
export { STEP_TYPE_LIST as stepTypes, TRIGGER_TYPE_LIST as triggerTypes } from './definition/registry.ts'
export { validateDefinition } from './definition/validate.ts'

// Condition evaluation: the pure module shared with the server (src/schema/fields/shared/conditions.ts, L1), so the
// editor hides exactly the fields the validator skips.
export { CONDITION_OPS, evaluateCondition, conditionFields, isCondition, isEmptyValue, resolveConditionPath } from '@separecms/fields'
export type { Condition, ConditionRule, ConditionScope, ConditionOp } from '@separecms/fields'

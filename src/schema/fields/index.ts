// Field type registry entry point (WS-L): importing this module registers the core types.
import './types/index.ts'
export * from './registry.ts'
export { expandSchema } from './expand.ts'
export { CORE_FIELD_TYPES } from './types/index.ts'

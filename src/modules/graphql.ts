import { registerGraphql } from '../server/routes/graphql.ts'
import { defineModule } from './define.ts'

export const graphql = defineModule({ name: 'graphql', routes: [registerGraphql] })

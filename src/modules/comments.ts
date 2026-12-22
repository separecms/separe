import { COMMENT_WIDGETS } from '../dashboards/widgets/comments.ts'
import { defineModule } from './define.ts'

export const comments = defineModule({
  name: 'comments',
  widgets: COMMENT_WIDGETS,
})

// TES-833: chat channels for agents (the chat module). Two tools add what call_api cannot: upsert_chat_connection keeps
// the service account key out of the call logs (sensitiveArgs) and checks with a dry run; test_chat_connection reaches
// outside Separe (egress). The rest are routes agents reach with call_api: GET and DELETE
// /v1/projects/<pid>/chat-connections[/<id>], and a person's own POST /v1/auth/chat-link-codes and /v1/auth/chat-links.
// Both run in-process as the caller, so the routes' checks decide (project admins).
import { ANN, registerToolProvider, type Tool, type ToolContext } from '../registry.ts'
import { apiTool, enc, str, bool } from './_api.ts'
import { CHAT_PLATFORMS } from '../../chat/types.ts'

registerToolProvider((tc: ToolContext): Tool[] => {
  const base = `/v1/projects/${enc(tc.project.id)}/chat-connections`
  return [
    apiTool(tc, {
      name: 'upsert_chat_connection', toolset: 'ai', title: 'Create or change a chat connection', group: 'admin.integrations', module: 'chat', perm: 'admin', ann: 'update',
      sensitiveArgs: ['serviceAccountKey'],
      description: 'Create (no id) or change (id; absent fields kept) a Google Chat app connection: projectNumber (the Cloud project number) and serviceAccountKey (the JSON key; stored encrypted, never returned) can come later, the answer\'s eventsUrl first (state setup). ' +
        'sharedSpaces: also answer in spaces (default: direct messages only). dryRun checks only. List and delete: call_api GET/DELETE /v1/projects/<pid>/chat-connections. Guide: guides/chat-channels.',
      props: {
        id: str('Connection to change'), platform: str('Platform', { enum: [...CHAT_PLATFORMS] }), name: str('Name'), dataset: { type: ['string', 'null'], description: 'Dataset (null: default)' },
        projectNumber: { type: ['string', 'null'], description: 'Cloud project number' }, serviceAccountKey: { type: ['string', 'null'], description: 'JSON key (secret); null removes it' },
        enabled: bool('Off with false'), sharedSpaces: bool('Answer in spaces too'), dryRun: bool('Check only'),
      },
      call: (a) => {
        const { id, ...body } = a
        return id ? { method: 'PATCH', path: `${base}/${enc(id)}`, body } : { method: 'POST', path: base, body }
      },
    }),
    apiTool(tc, {
      name: 'test_chat_connection', toolset: 'ai', title: 'Test a chat connection', group: 'admin.integrations', module: 'chat', perm: 'admin', ann: { ...ANN.write, openWorldHint: true }, egress: true,
      description: 'Check a connection\'s credentials now (a token from Google); space (spaces/<id>, the app a member) also posts a test message. Answers ok, checked, error.',
      props: { id: str('Connection id'), space: str('Space for a test message') }, required: ['id'],
      call: (a) => ({ method: 'POST', path: `${base}/${enc(a.id)}/test`, body: a.space ? { space: a.space } : {} }),
    }),
  ]
})

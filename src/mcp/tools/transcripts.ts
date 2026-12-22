// TES-457: transcribe_asset, speech to text for audio and uploaded video (src/media/transcribe.ts). Listed while the
// caller may use AI in the project, like run_agent_action; the call itself says why it cannot transcribe (a provider
// without /audio/transcriptions, a private dataset, the budget).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { aiStatus } from '../../ai/access.ts'
import { TRANSCRIBE_MAX_BYTES, TRANSCRIBE_PART_BYTES, transcribeAsset, transcribeIntoDocument } from '../../media/transcribe.ts'
import type { Obj } from '../../lib/json.ts'
import { SepareError } from '../../lib/errors.ts'

const { obj, dataset, dryRun } = toolHelpers
const MB = 1024 * 1024

registerToolProvider(({ app, access }) => {
  const list: Tool[] = []
  const ai = aiStatus(app, access, 'transcribe')
  if (!ai.available || !(ai.canUse || ai.reason === 'ai_budget_exceeded')) return list
  list.push({
    name: 'transcribe_asset', toolset: 'media', title: 'Transcribe audio or video', perm: 'content:write', module: 'ai', group: 'content.write',
    covers: ['POST /p/:pid/:ver/assets/:dataset/:assetId/transcribe'],
    policyFor: (a: Obj) => ({ group: 'content.write', readOnly: a.dryRun === true }),
    annotations: { title: 'Transcribe audio or video', ...ANN.write, openWorldHint: true },
    description: 'Turn the speech of an audio or uploaded video file into a transcript { text, lang, segments: [{ start, end, text }] } (seconds) through the project\'s AI provider. '
      + (ai.canTranscribe ? `The project transcribes with ${ai.provider} (Server admin › AI › Use for › Transcription). ` : 'The project\'s models cannot transcribe now (Anthropic and OpenRouter cannot; an OpenAI or OpenAI-compatible connection with /audio/transcriptions can): the call answers transcription_unavailable with a hint. ')
      + 'Pass documentId and path (an audio or video field, e.g. "episode") to write the transcript into that field of the document\'s draft (its <path>.transcript, editable afterwards like any field); pass only assetId to get the transcript back without writing. '
      + `Files over ${TRANSCRIBE_PART_BYTES / MB} MB are split into parts (MP3 and WAV only), up to ${TRANSCRIBE_MAX_BYTES / MB} MB. Media of a private dataset is sent only when the project allows it (settings.ai.privateMedia); private files never. `
      + 'Costs AI budget per minute of audio: run with dryRun first to see the requests and the estimated cost. Websites read the transcript as text, or as WebVTT at /p/<project>/v1/transcripts/<dataset>/<document id>.vtt?field=<path>.',
    inputSchema: obj({
      assetId: { type: 'string', description: 'The audio or video file asset (file-…); leave out with documentId and path' },
      documentId: { type: 'string', description: 'Write the transcript into this document\'s draft (with path)' },
      path: { type: 'string', description: 'The audio or video field of documentId, e.g. "episode" or "media.audio" (no array items)' },
      lang: { type: 'string', description: 'Language of the speech, e.g. "en" (default: detected)' },
      prompt: { type: 'string', maxLength: 800, description: 'Names and terms to spell right, e.g. "Separe, GROQ, Mira Novak"' },
      dryRun, dataset,
    }),
    sensitiveArgs: ['prompt'],
    run: async (a: Obj, ctx) => {
      const input = { assetId: typeof a.assetId === 'string' ? a.assetId : '', lang: a.lang as string | undefined, prompt: a.prompt as string | undefined, dryRun: a.dryRun === true }
      if (typeof a.documentId === 'string' && a.documentId) {
        if (typeof a.path !== 'string' || !a.path) throw new SepareError(400, 'bad_request', 'path is required with documentId', { hint: 'Name the audio or video field, e.g. "episode"' })
        return transcribeIntoDocument(app, ctx, { ...input, documentId: a.documentId, path: a.path })
      }
      return transcribeAsset(app, ctx, input)
    },
  })
  return list
})

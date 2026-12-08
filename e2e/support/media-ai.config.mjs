// TES-457, TES-549: the instance config of media-ai.spec.ts's own server: AI Assets loaded and on for the instance
// (the spec enables it in its project with the mock image provider, SEPARE_AI_ASSETS_MOCK=1).
import aiAssets from '../../plugins/ai-assets/index.js'

export default { plugins: [{ use: aiAssets, enabled: true }] }

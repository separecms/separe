// The e2e instance config: the demo plugins (plugins/separe.config.mjs), the three example plugins of
// examples/plugins/ (plugin-settings.spec and plugins.spec use their settings screens), and
// 0.28 the Portable Text blocks example (YouTube block with a Studio preview), which pt-blocks.spec enables per project.
// 0.30: the Studio points example, which plugin-studio-points.spec enables per project. AI Assets stays out of this
// config (plugins-admin.spec installs it from Server admin and runs its Studio test with the mock provider,
// SEPARE_AI_ASSETS_MOCK=1).
// 2026-11-22: the blocks kit example (examples/plugins/blocks-kit), which plugin-blocks.spec enables per project. TES-555:
// it comes with the demo config now (off in new projects, on in the Demo site), so it is not listed again here.
import demo from '../../plugins/separe.config.mjs'
import readingTime from '../../examples/plugins/reading-time/index.js'
import colorPalette from '../../examples/plugins/color-palette/index.js'
import automationSteps from '../../examples/plugins/automation-step-example/index.js'
import ptBlocks from './plugins/pt-blocks-example/index.js'
import studioPoints from './plugins/studio-points-example/index.js'

export default { ...demo, plugins: [...demo.plugins, { use: readingTime, enabled: false }, colorPalette, automationSteps, { use: ptBlocks, enabled: false }, { use: studioPoints, enabled: false }] }

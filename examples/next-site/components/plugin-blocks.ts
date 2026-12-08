// Blocks and sections from plugins, by `_type`: the components a plugin's website module ships. Here the Blocks kit
// example (examples/plugins/blocks-kit/next.js, MIT): its call to action in rich text (components/Body.tsx) and its
// pricing table in the page builder (components/Sections.tsx). Published, the module is the package
// separe-plugin-blocks-kit; in this repository tsconfig.json maps the name onto the plugin's folder.
import { blockComponents } from 'separe/react'
import { components as blocksKit } from 'separe-plugin-blocks-kit/next'

/** One map for <Sections> and for @portabletext/react's `types`. A map of your own after the kit replaces its components. */
export const PLUGIN_BLOCKS = blockComponents(blocksKit)

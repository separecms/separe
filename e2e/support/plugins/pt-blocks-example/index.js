// e2e fixture (0.28, e2e/tests/pt-blocks.spec.ts) and a complete small example of custom Portable Text blocks:
// the server part contributes the block TYPES (schemaTypes), the Studio part (studio/index.js) their previews and
// insert-menu entries (portableTextBlocks). A project lists the types in a rich-text field's `of`:
//   { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'youtube' }] }
// `brokenPreview` has a Studio preview that always throws, to show the fallback to the built-in preview.
// A plain object (e2e/ has its own package.json, so `separe/schema` and its definePlugin do not resolve from here).

export default {
  name: 'pt-blocks-example',
  version: '1.0.0',
  title: 'Video blocks (example)',
  description: 'A YouTube block for rich text, with its own preview in the editor.',
  icon: new URL('./icon.svg', import.meta.url), // the plugin's own icon (docs/reference/plugin-catalog.md#icons)
  schemaTypes: [
    {
      name: 'youtube', type: 'object', title: 'YouTube video', description: 'An embedded YouTube video',
      fields: [
        { name: 'url', type: 'url', title: 'Video URL', validation: { required: true } },
        { name: 'title', type: 'string', title: 'Title' },
      ],
      preview: { select: { title: 'title', subtitle: 'url' } },
    },
    { name: 'brokenPreview', type: 'object', title: 'Broken preview', fields: [{ name: 'label', type: 'string' }] },
  ],
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
}

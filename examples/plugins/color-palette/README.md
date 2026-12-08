# Color palette

Color palette gives colour fields a set of brand swatches. Editors click a swatch named "Brand blue" instead of typing `#2b3fd8`, so every page stays on brand. When a colour is not in the palette, the field and the validation say so.

You define the palette once, in the settings, with names people recognise. The server has a default palette, and each project can have its own. A single field can still bring its own swatches in the schema, for example a field for chart colours.

- **Editors** pick from swatches in colour fields, with the keyboard or the mouse.
- **Brand owners and project admins** keep the palette in Settings › Modules & plugins, and check the contrast of text on each swatch.
- **Developers** switch a colour field to the palette in the schema, and add the check that keeps values in it.

It is an example plugin (MIT): a field input, a validator and a settings page drawn by the plugin. Copy it to start your own ([Plugins](../../../docs/extending/plugins/write-a-plugin.md#example-plugins)).

## Contents

- [Turn it on](#turn-it-on)
- [Use the palette in a colour field](#use-the-palette-in-a-colour-field)
- [Settings](#settings)
- [Recipes](#recipes)
- [For agents](#for-agents)
- [FAQ](#faq)

## Turn it on

Color palette is in the repository under `examples/plugins/color-palette/`. It does not ship with the server. A server loads it from its config file.

1. Copy the folder next to your `separe.config.*` and add it:

   ```js
   plugins: ['./plugins/color-palette/index.js']
   ```

2. Check that it is on for the server in **Server admin › Modules & plugins**, and in the project in **Settings › Modules & plugins**. It is on in every project by default.
3. Switch a colour field to the palette in the schema (next section). The plugin does not change fields on its own.

## Use the palette in a colour field

Give the field the `color-palette` input, and the `color-palette.inPalette` check:

```js
defineField({
  name: 'accent', type: 'color', title: 'Accent colour',
  options: { component: 'color-palette' },
  validation: [{ plugin: 'color-palette.inPalette' }],
})
```

- **The input** shows the swatches of the project's palette. Arrow keys move between them, and a click on the chosen swatch clears it.
- **The check** fails when the value is not a swatch. Add `level: 'warning'` to warn without blocking publishing.
- **Empty values** pass. Use `required` to make a colour mandatory.

A field can bring its own swatches. They replace the project's palette for that field only:

```js
defineField({
  name: 'chartColor', type: 'color',
  options: { component: 'color-palette', palette: [{ title: 'Positive', value: '#16a34a' }, { title: 'Negative', value: '#dc2626' }] },
  validation: [{ plugin: 'color-palette.inPalette' }],
})
```

## Settings

The settings live in two places:

- **Server admin › Modules & plugins › Color palette › Configure › Default palette**: the swatches every project starts with. Instance admins set them.
- **Settings › Modules & plugins › Color palette › Configure** in a project: this project's own palette, and a preview. Project admins set them. **Reset** goes back to the server's palette.

### Palette

**Where:** Settings › Modules & plugins › Color palette › Configure › Palette (in Server admin: Default palette).

**Swatches.** The colours editors can pick, each with a name.

- Open a swatch to change its **Name** and **Colour**. Use names editors recognise, such as "Ink" or "Brand blue", not "Color 1".
- **Add Swatch** adds one at the end. Drag the handle to change the order: fields show the swatches in this order.
- **Paste** adds swatches you copied before, for example from another project's palette.
- The default palette has nine swatches: Ink, Slate, Paper, Blue, Teal, Green, Amber, Red and Violet.

**Allow other colours.** Off by default.

- **Off:** editors pick from the swatches only. A colour outside the palette, for example from an import, shows "not in the palette" and fails the check.
- **On:** editors can also type any hex colour next to the swatches, and the check accepts it. Use this when the palette is a suggestion, not a rule.

### Preview

**Where:** Settings › Modules & plugins › Color palette › Configure › Preview. Only in a project.

The palette as editors see it in this project. Each swatch shows "Aa" in white or black text, whichever reads better, and the contrast ratio.

- A ratio of **4.5:1** or more is fine for body text.
- A lower ratio has a warning sign. Do not put body text on that colour. Use it for large headings, borders or backgrounds without text.

## Recipes

### Set your brand palette for one website

1. Open Settings › Modules & plugins › Color palette › Configure › Palette.
2. Remove the swatches you do not use with the **⋯** menu.
3. Add your brand colours with **Add Swatch**. Give each a name.
4. Choose **Save**, then open **Preview** to check the contrast.

### Give every new project the same palette

1. Open Server admin › Modules & plugins › Color palette › Configure › Default palette.
2. Set the swatches and choose **Save**.

Projects that never changed their palette follow it at once. Projects with their own palette keep it until someone chooses **Reset**.

### Set the palette from the command line

```bash
curl -X PUT "$SEPARE/v1/projects/$PROJECT/plugins/color-palette/settings/palette" -H "authorization: Bearer $ADMIN_TOKEN" \
  -H 'content-type: application/json' \
  -d '{ "values": { "palette": [{ "title": "Brand blue", "value": "#2b3fd8" }, { "title": "Ink", "value": "#111827" }], "allowCustom": false } }'
```

Send `null` for a value to go back to the server's value. Add `"dryRun": true` to check without saving.

### Allow any colour in one project only

1. Open Settings › Modules & plugins › Color palette › Configure › Palette in that project.
2. Turn on **Allow other colours** and choose **Save**.

## For agents

The plugin has no MCP tools of its own. Agents work with it like this:

- **Read and change the palette** with `get_plugin_settings` and `update_plugin_settings`, `plugin: "color-palette"`, `page: "palette"`.
- **Write colours** as hex strings, such as `"#2b3fd8"`. A value outside the palette fails validation with a message that lists the swatch names, unless **Allow other colours** is on.

## FAQ

### Why do my colour fields still show the normal colour picker?

The field does not use the palette yet. Add `options: { component: 'color-palette' }` to the field in the schema and deploy it.

### Which palette does a field use?

The first one that has swatches: the field's own `options.palette`, then the project's palette, then the server's default palette.

### Can editors use a colour that is not in the palette?

Only when **Allow other colours** is on. Otherwise the field shows "not in the palette", and the check fails or warns, depending on its `level`.

### What happens to existing values when I remove a swatch?

They stay as they are. The field shows them with "not in the palette", and the check flags them at the next save. Pick a new swatch to fix them.

### Which colour formats are allowed?

Hex colours with 3, 6 or 8 digits, such as `#fff`, `#2563eb` or `#2563eb80`. Other formats fail the check with "Use a hex colour like #2563eb".

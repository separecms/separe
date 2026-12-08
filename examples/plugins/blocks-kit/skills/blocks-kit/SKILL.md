---
name: blocks-kit
description: Add a call to action to rich text or a pricing table to a page with the Blocks kit plugin (types kitCallToAction and kitPricingTable). Use when a person asks for a call-to-action box, a "book a demo" panel, pricing plans or a pricing section on a page.
metadata:
  plugin: blocks-kit
  audience: server
---

# Blocks kit

> **Audience:** server skill of a plugin, for an agent connected to a Separe server over MCP where the plugin is on. The guide for people: [Custom blocks and sections](../../../../../docs/extending/custom-blocks-and-sections.md).

The plugin adds two object types:

- `kitCallToAction`: `heading`* (≤80), `text`, `buttonLabel`* (≤32), `link`* (a URL or a site path such as `/contact`), `tone` (`brand` | `subtle` | `dark`, default `brand`). A block in rich text, or a section.
- `kitPricingTable`: `variant` (`cards` | `compact`), `heading`, `intro`, `currency` (three capital letters, default `EUR`), `plans`* (1 to 4 items `{ "_type": "kitPlan", name*, price?, period: month|year|once, description?, features: [string], featured?, buttonLabel?, link? }`). A section.

## 1. Find out where they can go

Call `get_schema`. The two types show `[plugin blocks-kit; in page.sections]` when a field lists them, or `[plugin blocks-kit; in no field yet: add_field_member]`.

## 2. Add a type to a field (only when the person asks)

The schema is the project's decision. Ask before changing it.

1. Call `add_field_member` with `{ "type": "page", "field": "sections", "member": "kitPricingTable", "dryRun": true }`.
2. Show the person the change.
3. Call it again without `dryRun`.

If the answer has `owner: "code"`, the schema lives in the site's repository. Give the person the `code` line instead of writing.

## 3. Write the content

Use the core document tools with a dry run first. A section is an item of the page-builder array, and the server adds `_key`:

```json
{ "_type": "kitPricingTable", "variant": "cards", "heading": "Pricing", "currency": "EUR",
  "plans": [{ "_type": "kitPlan", "name": "Team", "price": 49, "period": "month", "features": ["5 sites"], "featured": true, "buttonLabel": "Try Team", "link": "/signup" }] }
```

A call to action in rich text is a block between paragraphs: `{ "_type": "kitCallToAction", "heading": "See it in action", "buttonLabel": "Book a demo", "link": "/contact" }`.

Validation names the exact path of a problem, for example `sections[_key=="a1"].plans` (required, 1 to 4) or `…currency` (`regex`). Fix the value and write again.

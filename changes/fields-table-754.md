## Field list of the type builder and the Add document type wizard

Summary:
- Fixed: the field list of the type builder and of **Add document type** shows every title and API name whole: the title on the first line, the name under it, the kind as an icon and a short word.

### Fixed

- Type builder and the wizard's Fields step (TES-754): a field's title and API name are no longer cut off. The title is on the first line and the name, in mono, under it; long ones wrap.
- The kind is compact: its icon and a short word ("Byline" for "Byline: several people with roles", the whole title on hover). What a group or a list holds ("2 fields", "3 kinds of item") sits under the kind instead of after a dot.
- The flags (**Required**, **Per language**, **Hidden**, **Read-only**, **Conditional**, **Proposed**, **New**, problems) wrap in their own column instead of squeezing the title.
- On a wide list the kind and the flags are columns; on a narrow one (a phone, or the builder with the field panel open) they move under the name. The kinds of item of a list, the fields a reusable group brings in and the dragged field show their title and name the same way.

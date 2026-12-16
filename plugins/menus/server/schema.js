// The plugin's types, merged into the schema of every project where the plugin is on: the `menu` document and its
// nested `menuItem`. A menu is site scoped (`_sites`), so a multisite project gives each website its own menus.
// Items link with the core `link` field, weak: a page in a menu can still be unpublished or deleted, and the menu
// then reports the item (validation warning, the tree editor, the website helper's `issues`).

const LINK_KINDS = ['internal', 'external', 'email', 'phone', 'anchor', 'file']

export const menuItem = {
  name: 'menuItem',
  type: 'object',
  title: 'Menu item',
  description: 'One entry of a menu: a label, a link and the items below it.',
  icon: 'link',
  preview: { select: { title: 'label', subtitle: 'link.href' } },
  validation: [{ plugin: 'menus.item' }],
  fields: [
    {
      name: 'label', type: 'string', title: 'Label', localized: true,
      description: 'The text of the item. Leave it empty to use the title of the linked page.',
      validation: { max: 80 },
    },
    {
      name: 'link', type: 'link', title: 'Link', weak: true,
      description: 'A page of this site, a URL, an email address, a phone number, an anchor or a file. Leave it empty for a heading that only opens its sub-items.',
      options: { kinds: LINK_KINDS, text: 'none' },
    },
    {
      name: 'children', type: 'array', title: 'Sub-items', of: [{ type: 'menuItem' }],
      description: 'Items shown below this one, such as a dropdown.',
      validation: [{ plugin: 'menus.depth' }],
    },
  ],
}

export const menu = {
  name: 'menu',
  type: 'document',
  title: 'Menu',
  icon: 'menu',
  description: 'A navigation menu of the website. The website shows it where its locations say (the header, the footer).',
  siteScoped: true,
  options: { schedule: false },
  preview: { select: { title: 'title' } },
  fields: [
    { name: 'title', type: 'string', title: 'Title', description: 'For editors, such as Main menu or Footer links.', validation: { required: true, max: 80 } },
    {
      name: 'locations', type: 'array', title: 'Locations', of: [{ type: 'string' }],
      description: 'Where the website shows this menu. A menu for fewer sites wins over one for every site.',
      options: { component: 'menuLocations', layout: 'tags' },
      validation: [{ plugin: 'menus.locations' }],
    },
    {
      name: 'items', type: 'array', title: 'Items', of: [{ type: 'menuItem' }],
      description: 'Drag an item to the right to put it below the one above it.',
      options: { component: 'menuTree' },
    },
  ],
}

export const schemaTypes = [menu, menuItem]

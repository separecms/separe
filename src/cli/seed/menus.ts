// TES-727: the demo's navigation menus (the built-in Menus plugin, on for the Demo site). The main site's header menu
// nests (About › Team, Careers; Services › Book a consultation, Metrology), its footer menu mixes pages and an external
// link that opens in a new tab, and the journal has a footer menu of its own. examples/next-site renders the header
// and footer from them with separe/next/menus; the blog, topics, guide, contact and search links are the app's routes.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'

type Label = { en: string; de?: string }
type Item = { key: string; label?: Label; page?: string; href?: string; newTab?: boolean; children?: Item[] }

const link = (i: Item) => (i.page
  ? { _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: i.page } }
  : i.href ? { _type: 'link', kind: 'external', href: i.href, ...(i.newTab ? { newTab: true } : {}) } : undefined)
const items = (list: Item[]): Record<string, unknown>[] => list.map((i) => ({
  _key: i.key, _type: 'menuItem', ...(i.label ? { label: i.label } : {}), ...(link(i) ? { link: link(i) } : {}), ...(i.children ? { children: items(i.children) } : {}),
}))

/** The demo's menus: id, title, sites, locations and items. */
export const DEMO_MENUS: { id: string; title: string; sites: string[]; locations: string[]; items: Item[] }[] = [
  { id: 'menu-main-header', title: 'Main menu', sites: ['main'], locations: ['header'], items: [
    { key: 'about', label: { en: 'About', de: 'Über uns' }, page: 'about', children: [
      { key: 'team', label: { en: 'Team', de: 'Team' }, page: 'team' },
      { key: 'careers', label: { en: 'Careers', de: 'Karriere' }, page: 'careers' },
    ] },
    { key: 'services', label: { en: 'Services', de: 'Leistungen' }, page: 'services', children: [
      { key: 'consultation', label: { en: 'Book a consultation', de: 'Beratung buchen' }, page: 'consultation' },
      { key: 'metrology', label: { en: 'Metrology', de: 'Messtechnik' }, page: 'metrology' },
    ] },
  ] },
  { id: 'menu-main-footer', title: 'Footer links', sites: ['main'], locations: ['footer'], items: [
    { key: 'home', label: { en: 'Home', de: 'Startseite' }, page: 'home' },
    { key: 'about', label: { en: 'About', de: 'Über uns' }, page: 'about' },
    { key: 'services', label: { en: 'Services', de: 'Leistungen' }, page: 'services' },
    { key: 'notebook', page: 'field-notebook' }, // no label: the page's title
    { key: 'docs', label: { en: 'Separe docs', de: 'Separe-Dokumentation' }, href: 'https://separe.dev/docs', newTab: true },
  ] },
  { id: 'menu-blog-footer', title: 'Journal footer', sites: ['blog'], locations: ['footer'], items: [
    { key: 'home', label: { en: 'Journal', de: 'Journal' }, page: 'home-blog' },
  ] },
]

/** Creates and publishes the menus, after the pages they link to. Nothing where the Menus plugin is off. */
export function seedMenus(app: App, ctx: Ctx, on: boolean) {
  if (!on) return
  app.content.actions(ctx, DEMO_MENUS.flatMap((m) => [
    { actionType: 'create' as const, type: 'menu', id: m.id, attributes: { title: m.title, _sites: m.sites, locations: m.locations, items: items(m.items) } },
    { actionType: 'publish' as const, id: m.id },
  ]))
}

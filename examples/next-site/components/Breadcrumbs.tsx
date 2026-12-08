import Link from 'next/link'

/** Breadcrumbs from separe::ancestors() (a page tree or a taxonomy): every ancestor links, the current page does not. */
export function Breadcrumbs({ items, current, label }: { items: { _id: string; title: string | null; href: string | null }[]; current: string; label: string }) {
  if (!items.length) return null
  return (
    <nav aria-label={label} className="crumbs">
      <ol>
        {items.map((b) => <li key={b._id}>{b.href ? <Link href={b.href}>{b.title}</Link> : b.title}</li>)}
        <li aria-current="page">{current}</li>
      </ol>
    </nav>
  )
}

import Link from 'next/link'

export type TopicPill = { _id: string; title: string | null; href: string | null; color: string | null }

/** Topic links; `href` comes from separe::url (null when the topic has no URL in this language). */
export function TopicPills({ topics }: { topics?: (TopicPill | null)[] | null }) {
  const list = (topics ?? []).filter((t): t is TopicPill & { href: string } => !!t?.href)
  if (!list.length) return null
  return (
    <ul className="pills">
      {list.map((t) => (
        // The topic's colour (or its top-level topic's) as a short bar; a topic without one gets a plain pill.
        <li key={t._id}><Link href={t.href} className={t.color ? 'pill pill--color' : 'pill'} style={t.color ? { '--pill': t.color } as React.CSSProperties : undefined}>{t.title}</Link></li>
      ))}
    </ul>
  )
}

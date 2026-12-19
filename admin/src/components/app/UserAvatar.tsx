// A person's avatar: their picture, else their initials (lib/format.ts) on the muted circle of shadcn's Avatar.
// Collaboration screens (comments, presence, mentions, the user field) tint the circle by person: fields/UserInput's Avatar.
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import type React from 'react'
import { initials } from '@/lib/format'

export function UserAvatar({ name, email, src, className, fallbackClassName, ...rest }: {
  name?: string | null; email?: string | null; src?: string | null; className?: string; fallbackClassName?: string; 'data-testid'?: string
}) {
  return (
    <Avatar className={className} {...rest}>
      {src && <AvatarImage src={src} alt="" />}
      <AvatarFallback className={fallbackClassName}>{initials(name, email)}</AvatarFallback>
    </Avatar>
  )
}

/** TES-824: the one "you" marker next to a person's name in lists, menus and headers. */
export function YouMarker({ className }: { className?: string }) {
  return <span className={'shrink-0 text-xs font-normal text-muted-foreground' + (className ? ` ${className}` : '')}>(you)</span>
}

/**
 * TES-824: a person in a list: the avatar, the name (the email when there is none) with the "you" marker and any
 * `badges`, and the email under it. Members, organization members and server users use it.
 */
export function PersonCell({ name, email, src, you, badges, nameTestId, below }: {
  name?: string | null; email?: string | null; src?: string | null; you?: boolean; badges?: React.ReactNode; nameTestId?: string; below?: React.ReactNode
}) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <UserAvatar name={name} email={email} src={src} className="size-8 shrink-0" fallbackClassName="text-xs" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5 font-medium" data-testid={nameTestId}><span className="truncate">{name || email}</span>{you && <YouMarker />}{badges}</div>
        {name && email && <div className="truncate text-xs text-muted-foreground">{email}</div>}
        {below}
      </div>
    </div>
  )
}

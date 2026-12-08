// A person's avatar: their picture, else their initials (lib/format.ts) on the muted circle of shadcn's Avatar.
// Collaboration screens (comments, presence, mentions, the user field) tint the circle by person: fields/UserInput's Avatar.
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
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

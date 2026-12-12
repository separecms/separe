// TES-805: a password field with a show-password button inside it (sign-in, reset password, accept invite, the setup
// wizard). The button is a toggle (aria-pressed) named by its own hidden text, "Show password" or "Hide password", not by
// aria-label: the field keeps its accessible name, and a label lookup such as getByLabel('Password') still finds the field
// alone. TES-810: it is out of the Tab order (tabIndex -1), so Tab goes from the password to the next control; a click,
// a tap or a screen reader still presses it.
import { useState, type ComponentProps } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export function PasswordInput({ className, disabled, ...props }: Omit<ComponentProps<typeof Input>, 'type'>) {
  const [shown, setShown] = useState(false)
  return (
    <div className="relative">
      <Input type={shown ? 'text' : 'password'} className={cn('pr-10', className)} disabled={disabled} {...props} />
      <Button type="button" variant="ghost" size="icon-sm" className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        aria-pressed={shown} aria-controls={props.id} tabIndex={-1} disabled={disabled} onClick={() => setShown((v) => !v)} data-testid="password-toggle">
        {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
        <span className="sr-only">{shown ? 'Hide password' : 'Show password'}</span>
      </Button>
    </div>
  )
}

// TES-804: one frame for the sign-in family of screens: sign-in (with two-factor and the sign-in link page), forgot
// and reset password, accept invite, confirm email, the confirmation link page (screens/identity/StepUpLinkPage.tsx),
// the setup wizard (screens/setup/SetupWizard.tsx) and the OAuth consent screen (screens/oauth/Consent.tsx).
//   - AuthFrame: the page. The lockup and the theme menu in a quiet top bar, the content centred in the space below it
//     (it scrolls as a page when it is taller), and an optional line under the card (Back to sign in).
//   - AuthCard: the card (its own surface in Classic and Calm, html[data-calm] [data-auth-card] in index.css).
//   - AuthLayout: a card with an optional state icon, the title, a subtitle and the form: what most of these pages are.
//   - LinkInvalid (TES-824): the one page of a link that does not work (sign-in, reset, invitation, email and step-up
//     links): the same title and sentence as the server's preview link page (src/preview-links/page.ts), then the next step.
// The server's own pages (OAuth errors, the CLI's sign-in answer: sdk/cli/brand-page.ts) draw the same frame in HTML.
import type { ComponentProps, ReactNode } from 'react'
import { Link2Off } from 'lucide-react'
import { BrandMark } from '@/components/app/Brand'
import { ThemeToggle } from '@/components/app/theme'
import { cn } from '@/lib/utils'

/** sm: one short form; md: the setup wizard; lg: the consent screen's two columns. */
const WIDTH = { sm: 'max-w-[26rem]', md: 'max-w-2xl', lg: 'max-w-[60rem]' } as const
export type AuthWidth = keyof typeof WIDTH

export function AuthFrame({ width = 'sm', below, children }: { width?: AuthWidth; below?: ReactNode; children: ReactNode }) {
  return (
    <div data-auth-frame className="flex min-h-svh flex-col bg-muted/50 dark:bg-background">
      <header className="flex h-14 shrink-0 items-center justify-between px-4 sm:px-6">
        <BrandMark />
        <ThemeToggle />
      </header>
      <main className="flex flex-1 flex-col px-4 pb-8 sm:px-6 sm:pb-14">
        <div className={cn('mx-auto my-auto w-full', WIDTH[width])}>
          {children}
          {below && <div className="mt-5 text-center text-sm text-muted-foreground" data-testid="auth-below">{below}</div>}
        </div>
      </main>
    </div>
  )
}

export function AuthCard({ className, ...props }: ComponentProps<'section'>) {
  return <section data-auth-card data-calm-keep className={cn('rounded-xl border bg-card text-card-foreground shadow-xs', className)} {...props} />
}

const TONES = {
  default: 'bg-muted text-muted-foreground',
  success: 'bg-success/10 text-success',
  warning: 'bg-warning/10 text-warning',
  danger: 'bg-destructive/10 text-destructive',
} as const
export type AuthTone = keyof typeof TONES

/** The state of a page in one icon above its title (email sent, done, a link that does not work). */
export function AuthIcon({ tone = 'default', children }: { tone?: AuthTone; children: ReactNode }) {
  return <div className={cn('mb-5 flex size-10 items-center justify-center rounded-lg [&_svg]:size-5', TONES[tone])} aria-hidden data-testid="auth-icon">{children}</div>
}

export function AuthLayout({ title, subtitle, icon, tone, width, footer, logo, children }: {
  title: string; subtitle?: ReactNode; icon?: ReactNode; tone?: AuthTone; width?: AuthWidth; footer?: ReactNode
  /** TES-830: the inviting project's or organization's logo above the title (the frame keeps the server's brand). */ logo?: ReactNode
  children?: ReactNode
}) {
  return (
    <AuthFrame width={width} below={footer}>
      <AuthCard className="p-6 sm:p-8">
        {logo && <div className="mb-5" data-testid="auth-logo">{logo}</div>}
        {icon && <AuthIcon tone={tone}>{icon}</AuthIcon>}
        <h1 className="text-xl leading-snug font-semibold tracking-tight text-balance [overflow-wrap:anywhere]">{title}</h1>
        {subtitle && <p className="mt-1.5 text-sm text-pretty text-muted-foreground">{subtitle}</p>}
        {children && <div className="mt-6">{children}</div>}
      </AuthCard>
    </AuthFrame>
  )
}

/**
 * TES-824: a link that does not work. `what` names the link ("sign-in link"); `reason` replaces the usual sentence when
 * the server says more (a revoked invitation); `lifetime` adds how long such a link works; `children` is the next step.
 */
export function LinkInvalid({ what, reason, lifetime, footer, children, testId }: {
  what: string; reason?: ReactNode; lifetime?: string; footer?: ReactNode; children?: ReactNode; testId?: string
}) {
  const subtitle = reason ?? <>The {what} is invalid, has expired or was used already.{lifetime ? ` A link works once, for ${lifetime}.` : ''}</>
  return (
    <AuthLayout title="This link does not work" icon={<Link2Off />} tone="warning" subtitle={subtitle} footer={footer}>
      {children && <div className="space-y-4 text-sm" data-testid={testId}>{children}</div>}
    </AuthLayout>
  )
}

// The Studio's error toast: an API error (or any thrown value) as a title with its details and hint (describeError).
import { toast } from 'sonner'
import { describeError } from './api'
import { withCode } from '@/components/app/code-text' // TES-686: hints name commands and keys in backticks

/**
 * Show an error as a toast. One parameter on purpose: screens pass it straight to a mutation (`onError: toastError`),
 * which calls it with the variables and the context after the error.
 */
export const toastError = (e: unknown): void => { const d = describeError(e); toast.error(d.title, { description: d.description ? withCode(d.description) : undefined }) }

/** TES-787: an error's message and hint as one toast description, under a title that says what failed. */
export const errorReason = (e: unknown) => { const d = describeError(e); const s = [d.title, d.description].filter(Boolean).join(' — '); return s ? withCode(s) : undefined }

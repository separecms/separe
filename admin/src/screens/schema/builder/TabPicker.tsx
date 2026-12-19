// TES-859: the tabs a field (or an included group's fields) shows on, as in Sanity: none (All fields only), one, or
// several. One value wherever it shows. A checkbox per tab, in the type's order; private tabs carry the privacy mark.
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { PrivateIcon } from '@/components/app/Private'

export interface TabOption { name: string; title: string; visibility?: 'public' | 'private' }

export function TabPicker({ tabs, value, onChange, label, disabled, hint }: { tabs: TabOption[]; value: string[]; onChange: (names: string[]) => void; label: string; disabled?: boolean; /** The line under the boxes (default: what it means for a field). */ hint?: string }) {
  const toggle = (name: string, on: boolean) => onChange(tabs.map((t) => t.name).filter((n) => (n === name ? on : value.includes(n))))
  return (
    <fieldset className="space-y-1.5" data-testid="tab-picker" aria-label={label} disabled={disabled}>
      <legend className="sr-only">{label}</legend>
      {tabs.map((t) => {
        const id = `tab-pick-${label.replace(/\W+/g, '-')}-${t.name}`
        return (
          <div key={t.name} className="flex items-center gap-2">
            <Checkbox id={id} checked={value.includes(t.name)} onCheckedChange={(v) => toggle(t.name, v === true)} data-tab={t.name} />
            <Label htmlFor={id} className="flex items-center gap-1.5 text-sm font-normal">{t.title}{t.visibility === 'private' && <PrivateIcon kind="field" inline />}</Label>
          </div>
        )
      })}
      <p className="text-xs text-muted-foreground">{hint ?? (value.length ? (value.length > 1 ? 'Shown on each of these tabs, with one value.' : 'Shown on this tab and on All fields.') : 'No tab: shown on All fields only.')}</p>
    </fieldset>
  )
}

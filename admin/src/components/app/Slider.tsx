// Lightweight accessible range input styled to match shadcn.
export function Slider({ value, onChange, min = 0, max = 1, step = 0.01, label }: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; label: string }) {
  return <input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))}
    className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-muted accent-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" />
}

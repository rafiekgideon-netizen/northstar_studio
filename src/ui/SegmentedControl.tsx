import { Check } from 'lucide-react'

export type SegmentedChoice<T extends string> = {
  value: T
  label: string
  disabled?: boolean
}

export type SegmentedControlProps<T extends string> = {
  label: string
  value: T
  options: readonly SegmentedChoice<T>[]
  onChange: (value: T) => void
  className?: string
  showCheck?: boolean
}

/**
 * Accessible pressed-button segmented selector (uses role="group" + aria-pressed,
 * not ARIA tablist semantics, matching NORTHSTAR's existing mode selectors).
 */
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  className = '',
  showCheck = true,
}: SegmentedControlProps<T>) {
  const classes = className ? `ns-segments ${className}` : 'ns-segments'
  return (
    <div role="group" aria-label={label} className={classes}>
      {options.map((opt) => {
        const selected = value === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={selected}
            disabled={opt.disabled}
            onClick={() => onChange(opt.value)}
          >
            {showCheck && selected && <Check size={16} aria-hidden="true" />}
            <span>{opt.label}</span>
          </button>
        )
      })}
    </div>
  )
}

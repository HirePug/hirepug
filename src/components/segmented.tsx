/** Buttons in a light blue tray where the chosen one is white, as in the
 * redesign's Board / Table and Required / Optional / Off switches. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  size = 'default',
  disabled,
  className = '',
}: {
  label: string
  options: readonly { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
  /** `sm` is the squarer kind used inside form rows. */
  size?: 'default' | 'sm'
  disabled?: boolean
  className?: string
}) {
  const sm = size === 'sm'
  return (
    <div
      role="group"
      aria-label={label}
      className={`flex gap-0.5 p-1 ${sm ? 'rounded-[14px] bg-idle' : 'rounded-[26px] bg-tint'} ${className}`}
    >
      {options.map((option) => {
        const on = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            disabled={disabled}
            aria-pressed={on}
            onClick={() => onChange(option.value)}
            className={`flex-1 font-semibold whitespace-nowrap ${
              sm
                ? 'min-h-10 min-w-[88px] rounded-[10px] px-3 text-[15px]'
                : 'min-h-11 rounded-full px-[18px]'
            } ${on ? 'bg-background text-foreground' : 'text-muted-foreground enabled:hover:text-foreground'}`}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

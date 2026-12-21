import type { ButtonHTMLAttributes } from 'react'

export type ButtonVariant = 'filled' | 'tonal' | 'outlined' | 'text' | 'danger' | 'icon'

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant
}

const variantClasses: Record<ButtonVariant, string> = {
  filled: 'ns-button',
  tonal: 'ns-button ns-tonal',
  outlined: 'ns-button ns-outlined',
  text: 'ns-button ns-text',
  danger: 'ns-button ns-danger',
  icon: 'ns-button ns-icon',
}

export function Button({
  type = 'button',
  variant = 'filled',
  className = '',
  ...props
}: ButtonProps) {
  const classes = className ? `${variantClasses[variant]} ${className}` : variantClasses[variant]
  return <button {...props} type={type} className={classes} />
}

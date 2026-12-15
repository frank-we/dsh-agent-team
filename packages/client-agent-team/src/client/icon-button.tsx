import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

export const IconButton = forwardRef<HTMLButtonElement, {
  readonly label: string
  readonly icon: ReactNode
  readonly className?: string
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label' | 'className' | 'style'>>(function IconButton({ label, icon, className, ...rest }, ref) {
  return <Button ref={ref} variant="toolbar" size="sm" className={className} aria-label={label} icon={icon} {...rest} />
})

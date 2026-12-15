import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'

export function IconButton({ label, icon, className, ...rest }: {
  readonly label: string
  readonly icon: ReactNode
  readonly className?: string
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label' | 'className' | 'style'>) {
  return <Button variant="toolbar" size="sm" className={className} aria-label={label} icon={icon} {...rest} />
}

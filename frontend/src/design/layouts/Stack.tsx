import type { ComponentPropsWithoutRef } from 'react'

const gaps = { xs: 1, sm: 2, md: 3, lg: 4, xl: 6 }

export function Stack({ gap = 'md', style, ...props }: ComponentPropsWithoutRef<'div'> & { gap?: keyof typeof gaps }) {
  return <div style={{ display: 'flex', flexDirection: 'column', gap: `var(--space-${gaps[gap]})`, ...style }} {...props} />
}

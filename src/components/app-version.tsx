import type { ReactNode } from 'react'

/** The release this build was made from, or `dev` for a build made outside the publish workflow. */
export function AppVersion({ className = '' }: { className?: string }): ReactNode {
  return (
    <span className={`font-mono text-[9px] leading-none text-muted-foreground ${className}`}>
      {process.env.NEXT_PUBLIC_APP_VERSION || 'dev'}
    </span>
  )
}

import type { ReactNode } from 'react'

import { AppVersion } from '@/components/app-version'
import { BrandEmblem } from '@/components/brand-emblem'
import { BrandLogo } from '@/components/brand-logo'
import { GitHubCorner } from '@/components/github-corner'
import { MobileMenu } from '@/components/mobile-menu'
import { SettingsPopover } from '@/components/settings-popover'
import { TotalBalance } from '@/components/total-balance'
import { VaultSecretPopover } from '@/components/vault-secret-popover'
import { WalletPopover } from '@/components/wallet-popover'

export function AppBar(): ReactNode {
  return (
    <header className="relative flex h-19.5 items-stretch border-b bg-background md:h-35">
      <GitHubCorner />
      <div className="relative flex w-13 items-center justify-center border-r md:w-81">
        <BrandEmblem className="h-9.5 w-auto md:hidden" />
        <div className="hidden md:block">
          <BrandLogo />
        </div>
        <AppVersion className="absolute bottom-1.5 left-1 z-10 whitespace-nowrap bg-background pr-0.5 md:bottom-3 md:left-1/2 md:-translate-x-1/2" />
      </div>
      <div className="flex flex-1 items-center px-5 md:px-10">
        <TotalBalance />
      </div>
      <div className="hidden w-38.75 items-center justify-center border-r md:flex">
        <SettingsPopover />
      </div>
      <div className="hidden items-center gap-3.75 px-3.75 md:flex">
        <VaultSecretPopover />
        <WalletPopover />
      </div>
      <div className="flex items-center px-5 md:hidden">
        <MobileMenu />
      </div>
    </header>
  )
}

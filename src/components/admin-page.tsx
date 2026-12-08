'use client'

import type { ReactNode } from 'react'

import { ActivitySection } from '@/components/activity-section'
import { AllowedTokens } from '@/components/allowed-tokens'
import { ApprovalTargets } from '@/components/approval-targets'
import { useCaller } from '@/components/contexts/CallerContext'
import { LocalEthereumFaucetPanel } from '@/components/local-ethereum-faucet-panel'
import { loginBlockerOf } from '@/lib/caller/wallet-login-query'

/**
 * The vault's administration: its allowed tokens and the deployer's approvals of its spenders.
 * Everything waits behind a connected wallet and the vault secret, and the contract itself
 * refuses any secret but the deployer's, so the page needs no gate of its own.
 */
export function AdminPage(): ReactNode {
  const { login, loginStatus, loginError, vaultSecret } = useCaller()
  if (login === null || vaultSecret === null) {
    const blocker =
      loginBlockerOf(
        loginStatus,
        loginError,
        vaultSecret === null
          ? 'and set the vault secret to access admin functionality'
          : 'to access admin functionality',
      ) ?? 'Set the vault secret to access admin functionality.'
    return (
      <main className="flex flex-1 flex-col items-center justify-center gap-2 px-5 py-20 text-center">
        <h1 className="text-xl font-semibold">Admin</h1>
        <p role="status" className="text-muted-foreground">
          {blocker}
        </p>
      </main>
    )
  }
  return (
    <main className="flex flex-1 flex-col gap-10 px-5 py-10 md:px-[calc(100vw*60/1440)] md:py-19.75">
      <div className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold">Admin</h1>
        <p className="text-muted-foreground">
          The vault's approvals run under its deployer's vault secret only: any other secret is
          refused when the call is built.
        </p>
      </div>
      <AllowedTokens />
      <ApprovalTargets />
      <LocalEthereumFaucetPanel />
      <ActivitySection types={['Approval']} title="Approvals" />
    </main>
  )
}

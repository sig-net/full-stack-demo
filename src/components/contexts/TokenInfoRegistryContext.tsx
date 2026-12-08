'use client'

import { createContext, useContext, type ReactNode } from 'react'

import { useConfig } from '@/components/contexts/ConfigContext'
import { useSupportedTokens } from '@/components/use-supported-tokens'
import { vaultTokenInfos } from '@/lib/midnight/ethereum-erc20-vault/vault-token-infos'
import { TokenInfoRegistry } from '@/lib/tokens/token-info-registry'

const TokenInfoRegistryContext = createContext<TokenInfoRegistry | null>(null)

/** Until the allowlist answers, the registry holds the bundled tokens with none marked supported. */
export function TokenInfoRegistryProvider({ children }: { children: ReactNode }): ReactNode {
  const { ethereum, midnightEthereumErc20Vault } = useConfig()
  const supported = useSupportedTokens()
  const registry = new TokenInfoRegistry(
    vaultTokenInfos(
      midnightEthereumErc20Vault.contractAddress,
      ethereum.chainId,
      supported.data ?? [],
    ),
  )
  return <TokenInfoRegistryContext value={registry}>{children}</TokenInfoRegistryContext>
}

export function useTokenInfoRegistry(): TokenInfoRegistry {
  const registry = useContext(TokenInfoRegistryContext)
  if (registry === null) {
    throw new Error('useTokenInfoRegistry must be used inside TokenInfoRegistryProvider')
  }
  return registry
}

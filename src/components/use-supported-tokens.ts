'use client'

import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import { useConfig } from '@/components/contexts/ConfigContext'
import type { SupportedToken } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token'
import { listSupportedTokens } from '@/server/actions/supported-token-actions'

/**
 * The ERC20s the vault's allowlist admits, with their metadata and fees, read once per page load
 * because the allowlist only grows and a reload rereads it.
 */
export function useSupportedTokens(): UseQueryResult<SupportedToken[]> {
  const { midnightEthereumErc20Vault, midnightNetwork } = useConfig()
  return useQuery({
    queryKey: [
      'supported-tokens',
      midnightNetwork.networkId,
      midnightEthereumErc20Vault.contractAddress,
    ],
    queryFn: async () => {
      const result = await listSupportedTokens({})
      if (!result.ok) throw new Error(result.error)
      return result.tokens
    },
    staleTime: Infinity,
  })
}

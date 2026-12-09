'use client'

import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import { useConfig } from '@/components/contexts/ConfigContext'
import type { SupportedToken } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token'
import { listSupportedTokens } from '@/server/actions/supported-token-actions'

/**
 * The ERC20s the vault's allowlist admits, with their metadata and fees, read once per page load
 * and again whenever the page allows a token.
 */
export function useSupportedTokens(): UseQueryResult<SupportedToken[]> {
  const { midnightEthereumErc20Vault, midnightNetwork } = useConfig()
  return useQuery({
    queryKey: [
      SUPPORTED_TOKENS_QUERY_KEY,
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

export const SUPPORTED_TOKENS_QUERY_KEY = 'supported-tokens'

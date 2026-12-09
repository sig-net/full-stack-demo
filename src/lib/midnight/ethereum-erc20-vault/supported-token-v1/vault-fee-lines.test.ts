import { describe, expect, test } from 'vitest'

import { vaultFeeLines } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/vault-fee-lines'

describe('vaultFeeLines', () => {
  test('writes each action fee in whole tokens with the symbol, and a zero fee as None', () => {
    const lines = vaultFeeLines({
      symbol: 'USDC',
      decimals: 6,
      fees: { withdraw: 1_500_000n, swap: 250_000n, supply: 0n, redeem: 1n },
    })

    expect(lines).toEqual([
      { action: 'Withdraw', fee: '1.5 USDC' },
      { action: 'Swap', fee: '0.25 USDC' },
      { action: 'Supply', fee: 'None' },
      { action: 'Redeem', fee: '0.000001 USDC' },
    ])
  })
})

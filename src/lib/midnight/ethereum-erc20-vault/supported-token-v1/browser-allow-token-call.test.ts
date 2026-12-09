import { describe, expect, test } from 'vitest'

import { CALLER_CREDENTIAL, CALLER_LOGIN } from '@/lib/caller/caller-fixtures'
import type { AllowTokenCallBuilder } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/allow-token-call-builder'
import {
  type AllowTokenActions,
  allowTokenInBrowser,
} from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/browser-allow-token-call'
import type { SupportedToken } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token'
import type { AddAllowedTokenCircuitArgs } from '@/lib/midnight/ethereum-erc20-vault/vault-call'
import type { Wallet } from '@/lib/midnight/wallet/wallet'
import { mock } from '@/lib/testing/mock'

const VAULT_SECRET = 'ab'.repeat(32)
const PUBLIC_KEYS = {
  coinPublicKey: 'aa'.repeat(32),
  encryptionPublicKey: 'bb'.repeat(32),
}
const ERC20_ADDRESS = `0x${'cd'.repeat(20)}`
const FEES = { withdraw: 1n, swap: 2n, supply: 3n, redeem: 4n }
const TOKEN: SupportedToken = {
  erc20Address: ERC20_ADDRESS,
  symbol: 'LINK',
  name: 'Chainlink',
  decimals: 18,
  fees: FEES,
}

function collaborators(buildFailure?: Error) {
  const events: string[] = []
  const built: AddAllowedTokenCircuitArgs[] = []
  const actions = mock<AllowTokenActions>('AllowTokenActions', {
    prepareAllowToken: async (credential, args) => {
      expect(credential).toBe(CALLER_CREDENTIAL)
      events.push(`prepareAllowToken(${args.erc20Address})`)
      return {
        ok: true,
        inputs: { symbol: 'LINK', name: 'Chainlink', decimals: 18 },
      }
    },
    allowToken: async (credential, args) => {
      expect(credential).toBe(CALLER_CREDENTIAL)
      events.push(`allowToken(${args.erc20Address}, ${args.finalizedTx})`)
      return { ok: true, token: TOKEN }
    },
  })
  const builder = mock<AllowTokenCallBuilder>('AllowTokenCallBuilder', {
    build: async (args: AddAllowedTokenCircuitArgs) => {
      events.push('build')
      built.push(args)
      if (buildFailure !== undefined) throw buildFailure
      return 'unbound'
    },
  })
  const wallet = mock<Wallet>('Wallet', {
    publicKeys: PUBLIC_KEYS,
    balanceUnsealedTransaction: async (unboundTx) => ({
      tx: `finalized(${unboundTx})`,
    }),
  })
  const args = {
    actions,
    builder,
    wallet,
    login: CALLER_LOGIN,
    vaultSecret: VAULT_SECRET,
    erc20Address: ERC20_ADDRESS,
    fees: FEES,
  }
  return { events, built, args }
}

describe('allowTokenInBrowser', () => {
  test('builds the call with the address and fees, and submits the finalised bytes', async () => {
    const { events, built, args } = collaborators()
    await expect(allowTokenInBrowser(args)).resolves.toEqual(TOKEN)
    expect(events).toEqual([
      `prepareAllowToken(${ERC20_ADDRESS})`,
      'build',
      `allowToken(${ERC20_ADDRESS}, finalized(unbound))`,
    ])
    expect(built).toEqual([
      {
        secretKey: new Uint8Array(32).fill(0xab),
        wallet: PUBLIC_KEYS,
        erc20Address: ERC20_ADDRESS,
        fees: FEES,
      },
    ])
  })

  test('the deployer gate firing while building is the vault refusing the token allowance', async () => {
    const { events, args } = collaborators(new Error('failed assert: Not the deployer'))
    await expect(allowTokenInBrowser(args)).rejects.toThrow(
      'the vault refused the token allowance: Not the deployer',
    )
    expect(events).toEqual([`prepareAllowToken(${ERC20_ADDRESS})`, 'build'])
  })
})

import { hexToBytes } from '@sig-net/midnight'
import type { TokenFees } from '@sig-net/midnight-examples-erc20-vault-contract'
import { SigningKey } from 'ethers'
import { describe, expect, test } from 'vitest'

import type { Caller } from '@/lib/caller/caller'
import { CALLER } from '@/lib/caller/caller-fixtures'
import type { MidnightEthereumErc20VaultConfig } from '@/lib/config/midnight-ethereum-erc20-vault-config'
import type { MidnightSignetConfig } from '@/lib/config/midnight-signet-config'
import { depositAccountOf } from '@/lib/midnight/ethereum-erc20-vault/deposit-account'
import type { Erc20Reader } from '@/lib/midnight/ethereum-erc20-vault/erc20-reader'
import { AllowTokenRefusal } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token-service'
import { SupportedTokenServiceImpl } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token-service-impl'
import type { AllowedTokenLedger } from '@/lib/midnight/ethereum-erc20-vault/vault-ledger'
import { allowedTokenMap, NO_FEES } from '@/lib/midnight/ethereum-erc20-vault/vault-ledger-fixtures'
import type {
  MidnightLedgerTransactionStatus,
  MidnightTransactionLedger,
} from '@/lib/midnight/transaction-v1/transaction-ledger'
import { mock } from '@/lib/testing/mock'

/** A throwaway MPC root key: the derivation needs a point on the curve, not the stack's key. */
const SIGNET: MidnightSignetConfig = {
  signerContractAddress: '11'.repeat(32),
  responderContractAddress: '55'.repeat(32),
  mpcRootPublicKey: SigningKey.computePublicKey(`0x${'22'.repeat(32)}`, false),
}
const VAULT: MidnightEthereumErc20VaultConfig = { contractAddress: '33'.repeat(32) }
const caller: Caller = CALLER
const USER_COMMITMENT = 'ab'.repeat(32)
const ACCOUNT = depositAccountOf(USER_COMMITMENT, SIGNET, VAULT)

const USDC = `0x${'aa'.repeat(20)}`
const EURC = `0x${'bb'.repeat(20)}`
const METADATA = {
  [USDC]: { symbol: 'USDC', name: 'USD Coin', decimals: 6 },
  [EURC]: { symbol: 'EURC', name: 'Euro Coin', decimals: 6 },
}

const UNKNOWN = `0x${'cc'.repeat(20)}`
const FINALIZED_TX = 'fe'.repeat(8)
const TX_ID = 'tx-1'
const SUCCEEDED: MidnightLedgerTransactionStatus = {
  outcome: 'succeeded',
  blockHeight: 7,
}

const FEES: TokenFees = { withdraw: 1_000n, swap: 2_000n, supply: 3_000n, redeem: 4_000n }

function serviceOver(
  allowed: string[],
  balances: Record<string, bigint>,
  reads: string[] = [],
  fees: TokenFees = NO_FEES,
  transactionLedger: MidnightTransactionLedger = mock('MidnightTransactionLedger'),
): SupportedTokenServiceImpl {
  const ledger = mock<AllowedTokenLedger>('AllowedTokenLedger', {
    state: () =>
      Promise.resolve({
        allowedTokens: allowedTokenMap(
          allowed.map((address) => hexToBytes(address.slice(2))),
          fees,
        ),
      }),
  })
  const reader = mock<Erc20Reader>('Erc20Reader', {
    metadata: (erc20Address) => {
      const metadata = METADATA[erc20Address]
      if (metadata === undefined) throw new Error(`no metadata for ${erc20Address}`)
      return Promise.resolve(metadata)
    },
    balanceOf: (erc20Address, holder) => {
      reads.push(`${erc20Address}@${holder}`)
      return Promise.resolve(balances[erc20Address] ?? 0n)
    },
  })
  return new SupportedTokenServiceImpl(ledger, transactionLedger, reader, SIGNET, VAULT, {
    intervalMs: 0,
    timeoutMs: 50,
  })
}

describe('SupportedTokenServiceImpl', () => {
  test.each([
    { name: 'an empty allowlist lists nothing', allowed: [], fees: NO_FEES, expected: [] },
    {
      name: 'each allowed token carries the metadata its contract reports, in allowlist order',
      allowed: [EURC, USDC],
      fees: NO_FEES,
      expected: [
        { erc20Address: EURC, ...METADATA[EURC], fees: NO_FEES },
        { erc20Address: USDC, ...METADATA[USDC], fees: NO_FEES },
      ],
    },
    {
      name: 'each allowed token carries the fees the ledger holds for it',
      allowed: [USDC],
      fees: FEES,
      expected: [{ erc20Address: USDC, ...METADATA[USDC], fees: FEES }],
    },
  ])('listSupportedTokens: $name', async ({ allowed, fees, expected }) => {
    await expect(serviceOver(allowed, {}, [], fees).listSupportedTokens({})).resolves.toEqual(
      expected,
    )
  })

  test.each([
    { name: 'nothing held lists no funds', allowed: [USDC, EURC], balances: {}, expected: [] },
    {
      name: 'only balances above zero are funds',
      allowed: [USDC, EURC],
      balances: { [USDC]: 122_000_000n, [EURC]: 0n },
      expected: [{ erc20Address: USDC, amount: 122_000_000n }],
    },
  ])('listDepositAccountFunds: $name', async ({ allowed, balances, expected }) => {
    const reads: string[] = []
    const funds = await serviceOver(allowed, balances, reads).listDepositAccountFunds(caller, {
      userCommitment: USER_COMMITMENT,
    })
    expect(funds).toEqual(expected)
    expect(reads).toEqual(allowed.map((address) => `${address}@${ACCOUNT}`))
  })

  test('prepareAllowToken answers the metadata of a token the vault does not allow', async () => {
    await expect(
      serviceOver([EURC], {}).prepareAllowToken(caller, { erc20Address: USDC }),
    ).resolves.toEqual(METADATA[USDC])
  })

  test.each([
    {
      name: 'a token the vault already allows',
      erc20Address: USDC,
      error: 'already allows',
    },
    {
      name: 'a contract with no metadata',
      erc20Address: UNKNOWN,
      error: 'no ERC20 metadata',
    },
  ])('prepareAllowToken refuses $name', async ({ erc20Address, error }) => {
    const preparing = serviceOver([USDC], {}).prepareAllowToken(caller, {
      erc20Address,
    })
    await expect(preparing).rejects.toThrow(AllowTokenRefusal)
    await expect(preparing).rejects.toThrow(error)
  })

  test('allowToken submits the bytes, waits out pending reads and answers the token the ledger now allows', async () => {
    const allowed = [EURC]
    const submitted: string[] = []
    const statuses: MidnightLedgerTransactionStatus[] = [
      { outcome: 'pending' },
      { outcome: 'pending' },
      SUCCEEDED,
    ]
    const transactionLedger = mock<MidnightTransactionLedger>('MidnightTransactionLedger', {
      submit: (finalizedTx) => {
        submitted.push(finalizedTx)
        allowed.push(USDC)
        return Promise.resolve(TX_ID)
      },
      status: () => Promise.resolve(statuses.shift() ?? SUCCEEDED),
    })
    await expect(
      serviceOver(allowed, {}, [], FEES, transactionLedger).allowToken(caller, {
        erc20Address: USDC,
        finalizedTx: FINALIZED_TX,
      }),
    ).resolves.toEqual({ erc20Address: USDC, ...METADATA[USDC], fees: FEES })
    expect(submitted).toEqual([FINALIZED_TX])
    expect(statuses).toEqual([])
  })

  test.each([
    {
      name: 'bytes the node refuses',
      submit: () => Promise.reject(new Error('invalid transaction')),
      status: () => Promise.resolve(SUCCEEDED),
      error: 'the node refused the call: invalid transaction',
    },
    {
      name: 'a call the ledger fails',
      submit: () => Promise.resolve(TX_ID),
      status: (): Promise<MidnightLedgerTransactionStatus> =>
        Promise.resolve({
          outcome: 'failed',
          failure: 'FailEntirely',
          error: 'not deployer',
          blockHeight: 7,
        }),
      error: `the ledger failed ${TX_ID}: not deployer`,
    },
    {
      name: 'a call with no verdict in time',
      submit: () => Promise.resolve(TX_ID),
      status: (): Promise<MidnightLedgerTransactionStatus> =>
        Promise.resolve({ outcome: 'pending' }),
      error: `${TX_ID} has no verdict`,
    },
    {
      name: 'a success that leaves the token off the allowlist',
      submit: () => Promise.resolve(TX_ID),
      status: () => Promise.resolve(SUCCEEDED),
      error: `${TX_ID} succeeded without allowing ${USDC}`,
    },
  ])('allowToken refuses $name', async ({ submit, status, error }) => {
    const transactionLedger = mock<MidnightTransactionLedger>('MidnightTransactionLedger', {
      submit,
      status,
    })
    const allowing = serviceOver([EURC], {}, [], NO_FEES, transactionLedger).allowToken(caller, {
      erc20Address: USDC,
      finalizedTx: FINALIZED_TX,
    })
    await expect(allowing).rejects.toThrow(AllowTokenRefusal)
    await expect(allowing).rejects.toThrow(error)
  })
})

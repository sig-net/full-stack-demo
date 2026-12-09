import { describe, expect, test } from 'vitest'

import { CALLER_CREDENTIAL, FIXTURE_NETWORK_ID } from '@/lib/caller/caller-fixtures'
import type { SupportedToken } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token'
import {
  AllowTokenRefusal,
  type SupportedTokenService,
} from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token-service'
import { SupportedTokenServiceAdaptor } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token-service-adaptor'
import { mock } from '@/lib/testing/mock'
import { RecordingLogger } from '@/lib/testing/recording-logger'

const USER_COMMITMENT = 'ab'.repeat(32)
const TOKEN: SupportedToken = {
  erc20Address: `0x${'aa'.repeat(20)}`,
  symbol: 'USDC',
  name: 'USD Coin',
  decimals: 6,
  fees: { withdraw: 1_000n, swap: 1_000n, supply: 1_000n, redeem: 1_000n },
}
const FUND = { erc20Address: TOKEN.erc20Address, amount: 5n }
const METADATA = {
  symbol: TOKEN.symbol,
  name: TOKEN.name,
  decimals: TOKEN.decimals,
}
const FINALIZED_TX = 'fe'.repeat(8)
const REFUSAL = 'the vault already allows it'

function adaptorOver(callers: string[] = []): SupportedTokenServiceAdaptor {
  return new SupportedTokenServiceAdaptor(
    mock<SupportedTokenService>('SupportedTokenService', {
      listSupportedTokens: () => Promise.resolve([TOKEN]),
      listDepositAccountFunds: (caller) => {
        callers.push(caller.name)
        return Promise.resolve([FUND])
      },
      prepareAllowToken: (caller) => {
        callers.push(caller.name)
        return Promise.resolve(METADATA)
      },
      allowToken: (caller) => {
        callers.push(caller.name)
        return Promise.resolve(TOKEN)
      },
    }),
    FIXTURE_NETWORK_ID,
    new RecordingLogger(),
  )
}

describe('SupportedTokenServiceAdaptor', () => {
  test('listSupportedTokens answers the tokens', async () => {
    await expect(adaptorOver().listSupportedTokens({})).resolves.toEqual({
      ok: true,
      tokens: [TOKEN],
    })
  })

  test('listDepositAccountFunds resolves the caller from the credential and answers the funds', async () => {
    const callers: string[] = []
    await expect(
      adaptorOver(callers).listDepositAccountFunds(CALLER_CREDENTIAL, {
        userCommitment: USER_COMMITMENT,
      }),
    ).resolves.toEqual({
      ok: true,
      funds: [FUND],
    })
    expect(callers).toEqual([expect.stringMatching(/^callers\/[0-9a-f]{64}$/)])
  })

  test('prepareAllowToken resolves the caller and answers the metadata as inputs', async () => {
    const callers: string[] = []
    await expect(
      adaptorOver(callers).prepareAllowToken(CALLER_CREDENTIAL, {
        erc20Address: TOKEN.erc20Address,
      }),
    ).resolves.toEqual({ ok: true, inputs: METADATA })
    expect(callers).toEqual([expect.stringMatching(/^callers\/[0-9a-f]{64}$/)])
  })

  test('allowToken resolves the caller and answers the allowed token', async () => {
    const callers: string[] = []
    await expect(
      adaptorOver(callers).allowToken(CALLER_CREDENTIAL, {
        erc20Address: TOKEN.erc20Address,
        finalizedTx: FINALIZED_TX,
      }),
    ).resolves.toEqual({ ok: true, token: TOKEN })
    expect(callers).toEqual([expect.stringMatching(/^callers\/[0-9a-f]{64}$/)])
  })

  test.each([
    {
      name: 'prepareAllowToken',
      call: (a: SupportedTokenServiceAdaptor) =>
        a.prepareAllowToken(CALLER_CREDENTIAL, {
          erc20Address: TOKEN.erc20Address,
        }),
    },
    {
      name: 'allowToken',
      call: (a: SupportedTokenServiceAdaptor) =>
        a.allowToken(CALLER_CREDENTIAL, {
          erc20Address: TOKEN.erc20Address,
          finalizedTx: FINALIZED_TX,
        }),
    },
  ])('$name answers an allow-token refusal as a result', async ({ call }) => {
    const refusing = new SupportedTokenServiceAdaptor(
      mock<SupportedTokenService>('SupportedTokenService', {
        prepareAllowToken: () => Promise.reject(new AllowTokenRefusal(REFUSAL)),
        allowToken: () => Promise.reject(new AllowTokenRefusal(REFUSAL)),
      }),
      FIXTURE_NETWORK_ID,
      new RecordingLogger(),
    )
    await expect(call(refusing)).resolves.toEqual({
      ok: false,
      error: REFUSAL,
    })
  })

  test('allowToken lets an error that is not a refusal through', async () => {
    const failing = new SupportedTokenServiceAdaptor(
      mock<SupportedTokenService>('SupportedTokenService', {
        allowToken: () => Promise.reject(new Error('database down')),
      }),
      FIXTURE_NETWORK_ID,
      new RecordingLogger(),
    )
    await expect(
      failing.allowToken(CALLER_CREDENTIAL, {
        erc20Address: TOKEN.erc20Address,
        finalizedTx: FINALIZED_TX,
      }),
    ).rejects.toThrow('database down')
  })

  test.each([
    {
      name: 'prepareAllowToken',
      call: (a: SupportedTokenServiceAdaptor) =>
        a.prepareAllowToken(CALLER_CREDENTIAL, { erc20Address: '0x12' }),
    },
    {
      name: 'allowToken',
      call: (a: SupportedTokenServiceAdaptor) =>
        a.allowToken(CALLER_CREDENTIAL, {
          erc20Address: TOKEN.erc20Address,
          finalizedTx: 'xyz',
        }),
    },
  ])('$name refuses malformed arguments', async ({ call }) => {
    await expect(call(adaptorOver())).resolves.toMatchObject({ ok: false })
  })

  test.each([
    {
      name: 'listSupportedTokens',
      call: (a: SupportedTokenServiceAdaptor) => a.listSupportedTokens('no'),
    },
    {
      name: 'listDepositAccountFunds',
      call: (a: SupportedTokenServiceAdaptor) => a.listDepositAccountFunds(CALLER_CREDENTIAL, 'no'),
    },
  ])('$name refuses arguments that are not an object', async ({ call }) => {
    await expect(call(adaptorOver())).resolves.toMatchObject({ ok: false })
  })

  test('listDepositAccountFunds refuses a malformed credential', async () => {
    await expect(adaptorOver().listDepositAccountFunds('nope', {})).rejects.toThrow(
      'wallet login signature',
    )
  })
})

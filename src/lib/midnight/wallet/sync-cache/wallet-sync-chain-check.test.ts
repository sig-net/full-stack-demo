import { MidnightNetwork } from '@sig-net/midnight'
import { beforeAll, describe, expect, test } from 'vitest'

import type { WalletSyncChain } from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain'
import { checkWalletSyncChain } from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain-check'
import { sealWalletSyncEnvelope } from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import {
  buildWalletSyncFixture,
  WALLET_SYNC_FIXTURE_CHAIN,
  type WalletSyncFixture,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-fixtures'

let fixture: WalletSyncFixture

beforeAll(async () => {
  fixture = await buildWalletSyncFixture()
})

describe('checkWalletSyncChain', () => {
  /** One chain the fixture's state is checked against, and whether it is refused. */
  interface ChainCase {
    readonly name: string
    readonly genesis: string
    readonly block100: string | undefined
    readonly tipHeight: number
    readonly lastTransactionId: bigint | undefined
    readonly lastLedgerEventId: bigint | undefined
    readonly refused: boolean
  }

  // The fixture's cursors: shielded 1861238, DUST 1861885, unshielded 736462.
  const ON_CHAIN = {
    genesis: 'aa',
    block100: 'bb',
    tipHeight: 150,
    lastTransactionId: 800000n,
    lastLedgerEventId: 1900000n,
  }

  const CASES: readonly ChainCase[] = [
    { name: 'accepts a state anchored on this chain', ...ON_CHAIN, refused: false },
    { name: 'refuses another genesis', ...ON_CHAIN, genesis: 'a0', refused: true },
    {
      name: 'refuses a seen block the chain does not hold',
      ...ON_CHAIN,
      block100: 'b0',
      refused: true,
    },
    {
      name: 'refuses a chain short of the seen height',
      ...ON_CHAIN,
      block100: undefined,
      refused: true,
    },
    {
      name: 'refuses both ledger cursors past the newest event',
      ...ON_CHAIN,
      lastLedgerEventId: 1000n,
      refused: true,
    },
    {
      name: 'refuses a DUST cursor past the newest ledger event',
      ...ON_CHAIN,
      lastLedgerEventId: 1861500n,
      refused: true,
    },
    {
      name: 'accepts a ledger cursor one past the newest event',
      ...ON_CHAIN,
      lastLedgerEventId: 1861884n,
      refused: false,
    },
    {
      name: 'refuses an unshielded cursor past the newest transaction',
      ...ON_CHAIN,
      lastTransactionId: 700000n,
      refused: true,
    },
    {
      name: 'accepts a tip with no transaction near it',
      ...ON_CHAIN,
      lastTransactionId: undefined,
      lastLedgerEventId: undefined,
      refused: false,
    },
  ]

  test.each(CASES)('$name', async (row) => {
    const chain: WalletSyncChain = {
      readBlock: (height) => {
        const hash = height === 0 ? row.genesis : height === 100 ? row.block100 : undefined
        return Promise.resolve(hash === undefined ? undefined : { height: height ?? 0, hash })
      },
      readTip: () =>
        Promise.resolve({
          block: { height: row.tipHeight, hash: 'tip' },
          lastTransactionId: row.lastTransactionId,
          lastLedgerEventId: row.lastLedgerEventId,
        }),
    }
    const refusal = await checkWalletSyncChain(fixture.envelope, chain)
    expect(refusal?.rejection).toBe(row.refused ? 'chain-mismatch' : undefined)
  })

  const TIP_BELOW_SEEN_BLOCK: WalletSyncChain = {
    readBlock: (height) => Promise.resolve(height === 0 ? { height: 0, hash: 'aa' } : undefined),
    readTip: () =>
      Promise.resolve({
        block: { height: 90, hash: 'tip' },
        lastTransactionId: 800000n,
        lastLedgerEventId: 1900000n,
      }),
  }

  test('throws for a seen block past the tip on a deployed network', async () => {
    await expect(checkWalletSyncChain(fixture.envelope, TIP_BELOW_SEEN_BLOCK)).rejects.toThrow(
      'seen block 100 is past the tip at 90 on preview: the indexer is still catching up',
    )
  })

  test('refuses a seen block past the tip on the local chain', async () => {
    const local = await sealWalletSyncEnvelope({
      ...fixture.envelope,
      networkId: MidnightNetwork.Undeployed,
    })
    await expect(checkWalletSyncChain(local, TIP_BELOW_SEEN_BLOCK)).resolves.toEqual({
      rejection: 'chain-mismatch',
      detail: 'seen block 100 is past the tip at 90',
    })
  })

  test('refuses a state whose seen block is genesis', async () => {
    const atGenesis = await sealWalletSyncEnvelope({
      ...fixture.envelope,
      chainAnchor: { genesisHash: 'aa', seenBlock: { height: 0, hash: 'aa' } },
    })
    await expect(checkWalletSyncChain(atGenesis, WALLET_SYNC_FIXTURE_CHAIN)).resolves.toEqual({
      rejection: 'chain-mismatch',
      detail: 'the seen block is the genesis block, which a restarted chain repeats',
    })
  })

  test('refuses a shielded cursor past the newest ledger event', async () => {
    const shielded: unknown = JSON.parse(fixture.envelope.snapshots.shielded)
    if (typeof shielded !== 'object' || shielded === null) throw new Error('not an object')
    const doctored = await sealWalletSyncEnvelope({
      ...fixture.envelope,
      snapshots: {
        ...fixture.envelope.snapshots,
        shielded: JSON.stringify({ ...shielded, offset: '1900002' }),
      },
    })
    await expect(checkWalletSyncChain(doctored, WALLET_SYNC_FIXTURE_CHAIN)).resolves.toEqual({
      rejection: 'chain-mismatch',
      detail:
        "shielded cursor 1900002 past the chain's newest ledger event 1900000 or transaction 800000",
    })
  })
})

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

/** 5,000 characters in which no run of 5 repeats. */
const LONG_VALUE = Array.from(
  { length: 1000 },
  (_, index) => `${String(index).padStart(4, '0')}-`,
).join('')

/** Whether `text` holds any run of more than 64 characters of `value`. */
function quotesMoreThan64(text: string, value: string): boolean {
  return Array.from({ length: value.length - 64 }, (_, start) =>
    value.slice(start, start + 65),
  ).some((run) => text.includes(run))
}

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

  // The fixture's cursors: shielded event 1861238, DUST block 120, unshielded transaction 736462.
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
      name: 'refuses a shielded cursor past the newest ledger event',
      ...ON_CHAIN,
      lastLedgerEventId: 1000n,
      refused: true,
    },
    {
      name: 'accepts a ledger cursor one past the newest event',
      ...ON_CHAIN,
      lastLedgerEventId: 1861237n,
      refused: false,
    },
    {
      name: 'refuses a DUST block past the tip',
      ...ON_CHAIN,
      tipHeight: 110,
      refused: true,
    },
    {
      name: 'accepts a DUST block at the tip',
      ...ON_CHAIN,
      tipHeight: 120,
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
        "shielded cursor 1900002 past the chain's tip at 150, newest ledger event 1900000 or transaction 800000",
    })
  })

  test('refuses a DUST event cursor past the newest ledger event', async () => {
    const dust: unknown = JSON.parse(fixture.envelope.snapshots.dust)
    if (typeof dust !== 'object' || dust === null) throw new Error('not an object')
    const doctored = await sealWalletSyncEnvelope({
      ...fixture.envelope,
      snapshots: {
        ...fixture.envelope.snapshots,
        dust: JSON.stringify({ ...dust, syncKind: 'events', offset: '1900002' }),
      },
    })
    await expect(checkWalletSyncChain(doctored, WALLET_SYNC_FIXTURE_CHAIN)).resolves.toEqual({
      rejection: 'chain-mismatch',
      detail:
        "dust cursor 1900002 past the chain's tip at 150, newest ledger event 1900000 or transaction 800000",
    })
  })

  test.each<{
    name: string
    chainAnchor: WalletSyncFixture['envelope']['chainAnchor']
    chainGenesis: string
  }>([
    {
      name: 'a genesis hash of 5,000 characters',
      chainAnchor: { genesisHash: LONG_VALUE, seenBlock: { height: 100, hash: 'bb' } },
      chainGenesis: 'aa',
    },
    {
      name: 'a seen block hash of 5,000 characters',
      chainAnchor: { genesisHash: 'aa', seenBlock: { height: 100, hash: LONG_VALUE } },
      chainGenesis: 'aa',
    },
    {
      name: 'a genesis hash of 5,000 characters the chain holds, under a seen block it does not',
      chainAnchor: { genesisHash: LONG_VALUE, seenBlock: { height: 100, hash: 'b0' } },
      chainGenesis: LONG_VALUE,
    },
  ])('a chain refusal quotes at most 64 characters of a saved value: $name', async (row) => {
    const resealed = await sealWalletSyncEnvelope({
      ...fixture.envelope,
      chainAnchor: row.chainAnchor,
    })
    const chain: WalletSyncChain = {
      ...WALLET_SYNC_FIXTURE_CHAIN,
      readBlock: (height) =>
        height === 0
          ? Promise.resolve({ height: 0, hash: row.chainGenesis })
          : WALLET_SYNC_FIXTURE_CHAIN.readBlock(height),
    }
    const refusal = await checkWalletSyncChain(resealed, chain)
    expect(refusal?.rejection).toBe('chain-mismatch')
    expect(quotesMoreThan64(refusal?.detail ?? '', LONG_VALUE)).toBe(false)
  })

  test("a lagging indexer's error quotes at most 64 characters of the network", async () => {
    const resealed = await sealWalletSyncEnvelope({ ...fixture.envelope, networkId: LONG_VALUE })
    const thrown = await checkWalletSyncChain(resealed, TIP_BELOW_SEEN_BLOCK).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(thrown).toBeInstanceOf(Error)
    expect(quotesMoreThan64(thrown instanceof Error ? thrown.message : '', LONG_VALUE)).toBe(false)
  })
})

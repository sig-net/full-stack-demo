import { beforeAll, describe, expect, test } from 'vitest'

import type {
  WalletSyncRefusal,
  WalletSyncSnapshots,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import {
  buildWalletSyncFixture,
  type WalletSyncFixture,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-fixtures'
import {
  type SnapshotFacts,
  snapshotFacts,
  unshieldedInconsistencies,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-snapshot-facts'

let fixture: WalletSyncFixture

beforeAll(async () => {
  fixture = await buildWalletSyncFixture()
})

function factsOf(snapshots: WalletSyncSnapshots): SnapshotFacts {
  const facts = snapshotFacts(snapshots)
  if ('rejection' in facts) throw new Error(`refused: ${facts.detail}`)
  return facts
}

/** The snapshots with one part's JSON changed in place. */
function damaged(
  snapshots: WalletSyncSnapshots,
  part: keyof WalletSyncSnapshots,
  damage: (snapshot: Record<string, unknown>) => void,
): WalletSyncSnapshots {
  const snapshot: unknown = JSON.parse(snapshots[part])
  if (typeof snapshot !== 'object' || snapshot === null) throw new Error(`${part} is not an object`)
  // A JSON object parsed from text has only string keys.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  damage(snapshot as Record<string, unknown>)
  return { ...snapshots, [part]: JSON.stringify(snapshot) }
}

describe('snapshotFacts', () => {
  test("reads the keys, networks and cursors of a wallet's snapshots", () => {
    const { identity } = fixture
    const facts = factsOf(fixture.envelope.snapshots)
    expect(facts.coinPublicKey).toBe(identity.coinPublicKey)
    expect(facts.encryptionPublicKey).toBe(identity.encryptionPublicKey)
    expect(facts.unshieldedAddress).toBe(identity.addresses.unshielded)
    expect(facts.dustPublicKey).toBe(identity.dustPublicKey.toString())
    expect(facts.networkIds).toEqual({
      shielded: 'preview',
      unshielded: 'preview',
      dust: 'preview',
    })
    expect(facts.shieldedEventCursor).toBe(1861238n)
    expect(facts.dustEventCursor).toBe(1861885n)
    expect(facts.unshieldedTransactionCursor).toBe(736462n)
    expect(facts.utxos).toEqual([
      { owner: identity.addresses.unshielded, key: `${'5b'.repeat(32)}#0` },
    ])
    expect(facts.finalizedUnshielded).toEqual([
      {
        succeeded: true,
        failed: false,
        id: 735229,
        created: [{ owner: identity.addresses.unshielded, key: `${'5b'.repeat(32)}#0` }],
        spent: [],
      },
    ])
  })

  test('reads the other seed’s keys from its own snapshots', () => {
    const facts = factsOf(fixture.other.snapshots)
    expect(facts.coinPublicKey).toBe(fixture.other.identity.coinPublicKey)
    expect(facts.unshieldedAddress).toBe(fixture.other.identity.addresses.unshielded)
    expect(facts.coinPublicKey).not.toBe(fixture.identity.coinPublicKey)
  })

  test('reads a pending UTXO in the shape the SDK writes', () => {
    const facts = factsOf(fixture.inFlight.snapshots)
    expect(facts.utxos).toEqual([
      { owner: fixture.identity.addresses.unshielded, key: `${'5b'.repeat(32)}#0` },
    ])
    expect(unshieldedInconsistencies(facts, fixture.identity.addresses.unshielded)).toEqual([])
  })

  test.each<{
    name: string
    snapshots: () => WalletSyncSnapshots
    detail: string
  }>([
    {
      name: 'a snapshot that is not JSON is refused as unparseable',
      snapshots: () => ({ ...fixture.envelope.snapshots, dust: '{' }),
      detail: 'the dust snapshot does not record its own identity, network and cursor: ',
    },
    {
      name: 'a shielded snapshot without its cursor is refused as unparseable',
      snapshots: () =>
        damaged(fixture.envelope.snapshots, 'shielded', (snapshot) => {
          delete snapshot.offset
        }),
      detail: 'the shielded snapshot does not record its own identity, network and cursor: ',
    },
    {
      name: 'a history whose entries are not a list is refused as unparseable',
      snapshots: () =>
        damaged(fixture.envelope.snapshots, 'transactionHistory', (snapshot) => {
          snapshot.entries = 'none'
        }),
      detail:
        'the transaction history snapshot does not record its own identity, network and cursor: ',
    },
  ])('$name', ({ snapshots, detail }) => {
    const refusal = snapshotFacts(snapshots())
    expect(refusal).toMatchObject<Partial<WalletSyncRefusal>>({ rejection: 'unparseable' })
    expect('detail' in refusal && refusal.detail.startsWith(detail)).toBe(true)
    expect('detail' in refusal && refusal.detail.length).toBeGreaterThan(detail.length)
  })
})

describe('unshieldedInconsistencies', () => {
  test.each<{
    name: string
    snapshots: () => WalletSyncSnapshots
    inconsistencies: string[]
  }>([
    {
      name: 'consistent snapshots have no inconsistency',
      snapshots: () => fixture.envelope.snapshots,
      inconsistencies: [],
    },
    {
      name: 'an unshielded UTXO the history does not know is an inconsistency',
      snapshots: () =>
        damaged(fixture.envelope.snapshots, 'transactionHistory', (snapshot) => {
          snapshot.entries = []
        }),
      inconsistencies: ['1 UTXO(s) no finalized transaction created'],
    },
    {
      name: 'a UTXO the history shows unspent, missing from the snapshot',
      snapshots: () =>
        damaged(fixture.envelope.snapshots, 'unshielded', (snapshot) => {
          const state = snapshot.state
          if (typeof state === 'object' && state !== null) {
            Object.assign(state, { availableUtxos: [] })
          }
        }),
      inconsistencies: ['1 unspent UTXO(s) of the history missing'],
    },
    {
      name: 'an unshielded cursor behind a finalized transaction',
      snapshots: () =>
        damaged(fixture.envelope.snapshots, 'unshielded', (snapshot) => {
          snapshot.appliedId = '100'
        }),
      inconsistencies: ['cursor 100 behind finalized transaction 735229'],
    },
  ])('$name', ({ snapshots, inconsistencies }) => {
    expect(
      unshieldedInconsistencies(factsOf(snapshots()), fixture.identity.addresses.unshielded),
    ).toEqual(inconsistencies)
  })
})

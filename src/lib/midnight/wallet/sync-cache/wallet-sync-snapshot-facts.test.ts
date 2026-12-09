import { beforeAll, describe, expect, test } from 'vitest'

import type { WalletSyncSnapshots } from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import {
  buildWalletSyncFixture,
  type WalletSyncFixture,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-fixtures'
import {
  type SnapshotFacts,
  snapshotFacts,
  unshieldedInconsistencies,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-snapshot-facts'

/** 400 characters in which no run of 4 repeats. */
const LONG_VALUE = Array.from(
  { length: 100 },
  (_, index) => `s${String(index).padStart(2, '0')}-`,
).join('')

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

/** A UTXO as a test case names it. */
interface CaseUtxo {
  readonly owner: string
  readonly intentHash: string
  readonly output: number
}

/** A history entry added after the fixture's one entry, which created its UTXO {@link funded}. */
interface CaseEntry {
  readonly status?: 'SUCCESS' | 'FAILURE' | 'PARTIAL_SUCCESS'
  readonly lifecycle: 'pending' | 'finalized'
  readonly id: number
  readonly spent: readonly CaseUtxo[]
  readonly created: readonly CaseUtxo[]
}

/** The UTXO the fixture's wallet holds and its one history entry created. */
function funded(): CaseUtxo {
  return { owner: ours(), intentHash: '5b'.repeat(32), output: 0 }
}

function ours(): string {
  return fixture.identity.addresses.unshielded
}

function theirs(): string {
  return fixture.other.identity.addresses.unshielded
}

/**
 * The fixture's snapshots with `entries` added to its history and its unshielded snapshot holding
 * exactly `held`, each built from the fixture's own entry and UTXO.
 */
function walletWith(held: readonly CaseUtxo[], entries: readonly CaseEntry[]): WalletSyncSnapshots {
  const withHistory = damaged(fixture.envelope.snapshots, 'transactionHistory', (history) => {
    const [first] = jsonArray(history.entries)
    const base = jsonObject(first)
    history.entries = [
      base,
      ...entries.map((entry) => ({
        ...base,
        hash: entry.id.toString(16).padStart(64, '0'),
        status: entry.status,
        lifecycle:
          entry.lifecycle === 'finalized'
            ? base.lifecycle
            : { status: 'pending', submittedAt: '2026-11-11T12:00:00.000Z' },
        unshielded: {
          id: entry.id,
          createdUtxos: entry.created.map((utxo) => ({
            value: '1000000',
            owner: utxo.owner,
            tokenType: '00'.repeat(32),
            intentHash: utxo.intentHash,
            outputIndex: utxo.output,
          })),
          spentUtxos: entry.spent.map((utxo) => ({
            value: '1000000',
            owner: utxo.owner,
            tokenType: '00'.repeat(32),
            intentHash: utxo.intentHash,
            outputIndex: utxo.output,
          })),
        },
      })),
    ]
  })
  return damaged(withHistory, 'unshielded', (unshielded) => {
    const state = jsonObject(unshielded.state)
    const [first] = jsonArray(state.availableUtxos)
    const base = jsonObject(first)
    state.availableUtxos = held.map((utxo) => ({
      ...base,
      utxo: {
        ...jsonObject(base.utxo),
        owner: utxo.owner,
        intentHash: utxo.intentHash,
        outputNo: utxo.output,
      },
    }))
  })
}

function jsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('not a JSON object')
  }
  // A JSON object parsed from text has only string keys.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return value as Record<string, unknown>
}

function jsonArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('not a JSON array')
  return value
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
    expect(facts.dustCursor).toEqual({ syncKind: 'projections', blockHeight: 120n })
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
      detail:
        'the dust snapshot does not record its own identity, network and cursor: the text is not JSON',
    },
    {
      name: 'a shielded snapshot without its cursor is refused as unparseable',
      snapshots: () =>
        damaged(fixture.envelope.snapshots, 'shielded', (snapshot) => {
          delete snapshot.offset
        }),
      detail:
        'the shielded snapshot does not record its own identity, network and cursor: offset: invalid_type',
    },
    {
      name: 'a history whose entries are not a list is refused as unparseable',
      snapshots: () =>
        damaged(fixture.envelope.snapshots, 'transactionHistory', (snapshot) => {
          snapshot.entries = 'none'
        }),
      detail:
        'the transaction history snapshot does not record its own identity, network and cursor: entries: invalid_type',
    },
  ])('$name', ({ snapshots, detail }) => {
    expect(snapshotFacts(snapshots())).toEqual({ rejection: 'unparseable', detail })
  })

  test('a snapshot that is not JSON is refused with a fixed cause', () => {
    const detail = refusalDetail({ ...fixture.envelope.snapshots, shielded: LONG_VALUE })
    expect(detail).toBe(
      'the shielded snapshot does not record its own identity, network and cursor: the text is not JSON',
    )
  })

  describe('a refused snapshot quotes nothing it holds', () => {
    test.each<{
      name: string
      part: keyof WalletSyncSnapshots
      damage: (snapshot: Record<string, unknown>) => void
    }>([
      {
        name: 'the shielded snapshot',
        part: 'shielded',
        damage: (snapshot) => {
          snapshot.offset = LONG_VALUE
        },
      },
      {
        name: 'the unshielded snapshot',
        part: 'unshielded',
        damage: (snapshot) => {
          snapshot.appliedId = LONG_VALUE
        },
      },
      {
        name: 'the dust snapshot',
        part: 'dust',
        damage: (snapshot) => {
          snapshot.offset = LONG_VALUE
        },
      },
      {
        name: 'the transaction history snapshot',
        part: 'transactionHistory',
        damage: (snapshot) => {
          snapshot.entries = LONG_VALUE
        },
      },
    ])('$name', ({ part, damage }) => {
      const detail = refusalDetail(damaged(fixture.envelope.snapshots, part, damage))
      expect(sharesRun(detail, LONG_VALUE, 65)).toBe(false)
    })
  })
})

/** The detail of the refusal `snapshotFacts` returns for `snapshots`. */
function refusalDetail(snapshots: WalletSyncSnapshots): string {
  const refusal = snapshotFacts(snapshots)
  if (!('rejection' in refusal)) throw new Error('the snapshots were read')
  expect(refusal.rejection).toBe('unparseable')
  return refusal.detail
}

/** Whether `text` holds a run of `length` characters that `source` holds too. */
function sharesRun(text: string, source: string, length: number): boolean {
  for (let start = 0; start + length <= text.length; start += 1) {
    if (source.includes(text.slice(start, start + length))) return true
  }
  return false
}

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
    {
      name: 'ignores the UTXOs of a failed transaction',
      snapshots: () =>
        walletWith(
          [funded()],
          [
            {
              status: 'FAILURE',
              lifecycle: 'finalized',
              id: 736500,
              spent: [funded()],
              created: [{ owner: ours(), intentHash: '6c'.repeat(32), output: 0 }],
            },
          ],
        ),
      inconsistencies: [],
    },
    {
      name: 'counts a spend only when its transaction succeeded',
      snapshots: () =>
        walletWith(
          [],
          [
            {
              status: 'PARTIAL_SUCCESS',
              lifecycle: 'finalized',
              id: 736000,
              spent: [funded()],
              created: [{ owner: ours(), intentHash: '6c'.repeat(32), output: 0 }],
            },
          ],
        ),
      inconsistencies: [],
    },
    {
      name: 'ignores a UTXO created for another address',
      snapshots: () =>
        walletWith(
          [{ owner: ours(), intentHash: '6c'.repeat(32), output: 1 }],
          [
            {
              status: 'SUCCESS',
              lifecycle: 'finalized',
              id: 736000,
              spent: [funded()],
              created: [
                { owner: theirs(), intentHash: '6c'.repeat(32), output: 0 },
                { owner: ours(), intentHash: '6c'.repeat(32), output: 1 },
              ],
            },
          ],
        ),
      inconsistencies: [],
    },
    {
      name: 'ignores an entry that is not finalized',
      snapshots: () =>
        walletWith(
          [funded()],
          [
            {
              lifecycle: 'pending',
              id: 736500,
              spent: [funded()],
              created: [{ owner: ours(), intentHash: '6c'.repeat(32), output: 0 }],
            },
          ],
        ),
      inconsistencies: [],
    },
    {
      name: 'excuses a UTXO a later entry spent',
      snapshots: () =>
        walletWith(
          [{ owner: ours(), intentHash: '6c'.repeat(32), output: 0 }],
          [
            {
              status: 'SUCCESS',
              lifecycle: 'finalized',
              id: 736000,
              spent: [funded()],
              created: [{ owner: ours(), intentHash: '6c'.repeat(32), output: 0 }],
            },
          ],
        ),
      inconsistencies: [],
    },
    {
      name: "ignores a spend of another address's UTXO",
      snapshots: () =>
        walletWith(
          [funded(), { owner: ours(), intentHash: '7d'.repeat(32), output: 0 }],
          [
            {
              status: 'SUCCESS',
              lifecycle: 'finalized',
              id: 736000,
              spent: [{ owner: theirs(), intentHash: '4e'.repeat(32), output: 0 }],
              created: [
                { owner: ours(), intentHash: '7d'.repeat(32), output: 0 },
                { owner: theirs(), intentHash: '7d'.repeat(32), output: 1 },
              ],
            },
          ],
        ),
      inconsistencies: [],
    },
  ])('$name', ({ snapshots, inconsistencies }) => {
    expect(
      unshieldedInconsistencies(factsOf(snapshots()), fixture.identity.addresses.unshielded),
    ).toEqual(inconsistencies)
  })
})

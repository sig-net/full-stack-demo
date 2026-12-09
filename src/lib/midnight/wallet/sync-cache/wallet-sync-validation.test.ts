// Every damage a stored sync state can take, measured against the full validation: as written (so
// the checksum mismatches) and with the checksum recomputed to match (only the semantic checks and
// the SDK's restore stand).
import { MidnightNetwork } from '@sig-net/midnight'
import { beforeAll, describe, expect, test } from 'vitest'

import { SYNC_BATCH_SIZES } from '@/lib/midnight/wallet/seed-wallet-facade'
import type { WalletSyncChain } from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain'
import {
  WALLET_SYNC_FORMAT_VERSION,
  walletSyncChecksum,
  type WalletSyncSnapshots,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import {
  buildWalletSyncFixture,
  WALLET_SYNC_FIXTURE_CHAIN,
  WALLET_SYNC_FIXTURE_CONFIG,
  type WalletSyncFixture,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-fixtures'
import { validateWalletSyncState } from '@/lib/midnight/wallet/sync-cache/wallet-sync-validation'

/** A JSON value as a stored state holds it. */
type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

/** A JSON object of a stored state. */
type JsonObject = Record<string, Json>

/** The envelope's snapshot fields, each a JSON document of its own. */
type SnapshotPart = keyof WalletSyncSnapshots

const ENVELOPE_FIELDS = [
  'formatVersion',
  'networkId',
  'addresses',
  'chainAnchor',
  'skipLedgerV8DustHistory',
  'savedAt',
  'snapshots',
  'checksum',
] as const

const SNAPSHOT_FIELDS: Readonly<Record<SnapshotPart, readonly string[]>> = {
  shielded: [
    'version',
    'writtenBy',
    'publicKeys',
    'state',
    'protocolVersion',
    'offset',
    'networkId',
    'coinHashes',
  ],
  unshielded: [
    'version',
    'writtenBy',
    'publicKey',
    'state',
    'protocolVersion',
    'appliedId',
    'networkId',
  ],
  dust: [
    'version',
    'writtenBy',
    'publicKey',
    'state',
    'protocolVersion',
    'networkId',
    'offset',
    'syncKind',
    'pendingDust',
  ],
  transactionHistory: ['version', 'entries'],
  transactionLifecycle: ['version', 'records'],
}

/**
 * The damage rows the semantic checks and the SDK's restore do not catch once the checksum is
 * recomputed to match: the residual exposure the checksum alone covers.
 */
const CHECKSUM_ONLY: ReadonlySet<string> = new Set([
  "shielded swapped for an earlier save's",
  "dust swapped for an earlier save's",
])

/** Rows that change nothing in this fixture, whose lists are already empty. */
const NOT_APPLICABLE: ReadonlySet<string> = new Set([
  'shielded.coinHashes emptied',
  'dust.pendingDust emptied',
  'transactionLifecycle.records emptied',
  "transactionLifecycle swapped for an earlier save's",
])

/** Rows that damage the checksum itself, which recomputing the checksum repairs. */
const CHECKSUM_ROWS: ReadonlySet<string> = new Set([
  'envelope checksum deleted',
  'envelope checksum emptied',
])

/** One way to damage a stored state. */
interface DamageRow {
  readonly name: string
  /** Damages a deep copy of the valid envelope in place. */
  readonly damage: (envelope: JsonObject, fixture: WalletSyncFixture) => void
}

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Object.keys of a Record over SnapshotPart lists exactly its parts.
const SNAPSHOT_PARTS = Object.keys(SNAPSHOT_FIELDS) as SnapshotPart[]

const ALL_ROWS: readonly DamageRow[] = [
  ...ENVELOPE_FIELDS.flatMap((field): DamageRow[] => [
    {
      name: `envelope ${field} deleted`,
      damage: (envelope) => {
        Reflect.deleteProperty(envelope, field)
      },
    },
    {
      name: `envelope ${field} emptied`,
      damage: (envelope) => {
        envelope[field] = emptyOf(envelope[field] ?? null)
      },
    },
  ]),
  ...SNAPSHOT_PARTS.flatMap((part): DamageRow[] => [
    {
      name: `snapshots.${part} deleted`,
      damage: (envelope) => {
        Reflect.deleteProperty(objectAt(envelope, 'snapshots'), part)
      },
    },
    {
      name: `snapshots.${part} emptied`,
      damage: (envelope) => {
        objectAt(envelope, 'snapshots')[part] = ''
      },
    },
    ...SNAPSHOT_FIELDS[part].flatMap((field): DamageRow[] => [
      {
        name: `${part}.${field} deleted`,
        damage: (envelope) => {
          damageSnapshot(envelope, part, (snapshot) => {
            Reflect.deleteProperty(snapshot, field)
          })
        },
      },
      {
        name: `${part}.${field} emptied`,
        damage: (envelope) => {
          damageSnapshot(envelope, part, (snapshot) => {
            snapshot[field] = emptyOf(snapshot[field] ?? null)
          })
        },
      },
    ]),
    {
      name: `${part} swapped for an earlier save's`,
      damage: (envelope, fixture) => {
        objectAt(envelope, 'snapshots')[part] = fixture.earlier[part]
      },
    },
  ]),
  {
    name: 'unshielded.state.availableUtxos lost its one UTXO',
    damage: (envelope) => {
      damageSnapshot(envelope, 'unshielded', (snapshot) => {
        objectAt(snapshot, 'state').availableUtxos = []
      })
    },
  },
  {
    name: 'transactionHistory.entries lost its one entry',
    damage: (envelope) => {
      damageSnapshot(envelope, 'transactionHistory', (snapshot) => {
        snapshot.entries = []
      })
    },
  },
]

const ROWS = ALL_ROWS.filter((row) => !NOT_APPLICABLE.has(row.name))

const RESEALED_ROWS = ROWS.filter((row) => !CHECKSUM_ROWS.has(row.name))

let fixture: WalletSyncFixture

beforeAll(async () => {
  fixture = await buildWalletSyncFixture()
})

test('the fixture validates', async () => {
  const result = await validateWalletSyncState(
    JSON.stringify(fixture.envelope),
    fixture.keys,
    WALLET_SYNC_FIXTURE_CONFIG,
    SYNC_BATCH_SIZES.server,
    WALLET_SYNC_FIXTURE_CHAIN,
  )
  expect(result).toHaveProperty('snapshots')
})

test('every applicable damage changes the state, and no other does', () => {
  const unchanged = ALL_ROWS.filter(
    (row) => JSON.stringify(damaged(row)) === JSON.stringify(fixture.envelope),
  ).map((row) => row.name)
  expect(ALL_ROWS).toHaveLength(89)
  expect(new Set(unchanged)).toEqual(NOT_APPLICABLE)
})

describe('a damaged state as written is refused', () => {
  test.each(ROWS)('$name', async (row) => {
    const result = await validateWalletSyncState(
      JSON.stringify(damaged(row)),
      fixture.keys,
      WALLET_SYNC_FIXTURE_CONFIG,
      SYNC_BATCH_SIZES.server,
      WALLET_SYNC_FIXTURE_CHAIN,
    )
    expect(result).toHaveProperty('rejection')
  })
})

describe('a truncated state is refused as unparseable', () => {
  test.each<{ name: string; cut: (length: number) => number }>([
    { name: 'cut after 1 character', cut: () => 1 },
    { name: 'cut after 100 characters', cut: () => 100 },
    { name: 'cut at half its length', cut: (length) => Math.floor(length * 0.5) },
    { name: 'cut before its last character', cut: (length) => length - 1 },
  ])('$name', async ({ cut }) => {
    const text = JSON.stringify(fixture.envelope)
    const result = await validateWalletSyncState(
      text.slice(0, cut(text.length)),
      fixture.keys,
      WALLET_SYNC_FIXTURE_CONFIG,
      SYNC_BATCH_SIZES.server,
      WALLET_SYNC_FIXTURE_CHAIN,
    )
    expect(result).toMatchObject({ rejection: 'unparseable' })
  })
})

describe('a damaged state with its checksum recomputed', () => {
  test.each(RESEALED_ROWS)('$name', async (row) => {
    const envelope = damaged(row)
    envelope.checksum = await recomputedChecksum(envelope)
    const result = await validateWalletSyncState(
      JSON.stringify(envelope),
      fixture.keys,
      WALLET_SYNC_FIXTURE_CONFIG,
      SYNC_BATCH_SIZES.server,
      WALLET_SYNC_FIXTURE_CHAIN,
    )
    expect('rejection' in result).toBe(!CHECKSUM_ONLY.has(row.name))
  })
})

const UNREADABLE_CHAIN_ERROR = new Error('the indexer cannot be reached')

describe('the chain check is part of the validation', () => {
  test.each<{
    name: string
    chain: WalletSyncChain
    expectation: (validation: Promise<unknown>) => Promise<unknown>
  }>([
    {
      name: 'a state anchored on another chain is refused as chain-mismatch',
      chain: {
        ...WALLET_SYNC_FIXTURE_CHAIN,
        readBlock: (height) =>
          height === 100
            ? Promise.resolve({ height, hash: 'cc' })
            : WALLET_SYNC_FIXTURE_CHAIN.readBlock(height),
      },
      expectation: (validation) =>
        expect(validation).resolves.toMatchObject({ rejection: 'chain-mismatch' }),
    },
    {
      name: 'a deployed indexer behind the seen block fails the validation',
      chain: {
        ...WALLET_SYNC_FIXTURE_CHAIN,
        readTip: () =>
          Promise.resolve({
            block: { height: 90, hash: 'behind' },
            lastTransactionId: 800000n,
            lastLedgerEventId: 1900000n,
          }),
      },
      expectation: (validation) =>
        expect(validation).rejects.toThrow('the indexer is still catching up'),
    },
    {
      name: 'a chain that cannot be read fails the validation',
      chain: {
        ...WALLET_SYNC_FIXTURE_CHAIN,
        readTip: () => Promise.reject(UNREADABLE_CHAIN_ERROR),
      },
      expectation: (validation) => expect(validation).rejects.toBe(UNREADABLE_CHAIN_ERROR),
    },
  ])('$name', async ({ chain, expectation }) => {
    expect(WALLET_SYNC_FIXTURE_CONFIG.networkId).toBe(MidnightNetwork.Preview)
    await expectation(
      validateWalletSyncState(
        JSON.stringify(fixture.envelope),
        fixture.keys,
        WALLET_SYNC_FIXTURE_CONFIG,
        SYNC_BATCH_SIZES.server,
        chain,
      ),
    )
  })
})

/** The value that empties `value` in its own kind: null for a boolean or null. */
function emptyOf(value: Json): Json {
  if (typeof value === 'string') return ''
  if (typeof value === 'number') return 0
  if (Array.isArray(value)) return []
  if (value !== null && typeof value === 'object') return {}
  return null
}

function damageSnapshot(
  envelope: JsonObject,
  part: SnapshotPart,
  damage: (snapshot: JsonObject) => void,
): void {
  const snapshots = objectAt(envelope, 'snapshots')
  const text = snapshots[part]
  if (typeof text !== 'string') throw new Error(`snapshot ${part} is not a string`)
  const snapshot = jsonObject(text)
  damage(snapshot)
  snapshots[part] = JSON.stringify(snapshot)
}

/** Applies a damage row to a deep copy of the fixture's envelope. */
function damaged(row: DamageRow): JsonObject {
  const envelope = jsonObject(JSON.stringify(fixture.envelope))
  row.damage(envelope, fixture)
  return envelope
}

/**
 * The checksum a damaged envelope would carry had its writer sealed it, with any field the damage
 * removed or retyped read as empty: the schema refuses such a state whatever its checksum.
 */
async function recomputedChecksum(envelope: JsonObject): Promise<string> {
  const object = (value: Json | undefined): JsonObject => (isObject(value) ? value : {})
  const text = (value: Json | undefined): string => (typeof value === 'string' ? value : '')
  const addresses = object(envelope.addresses)
  const anchor = object(envelope.chainAnchor)
  const seen = object(anchor.seenBlock)
  const snapshots = object(envelope.snapshots)
  return walletSyncChecksum({
    formatVersion: WALLET_SYNC_FORMAT_VERSION,
    networkId: text(envelope.networkId),
    addresses: {
      unshielded: text(addresses.unshielded),
      shielded: text(addresses.shielded),
      dust: text(addresses.dust),
    },
    chainAnchor: {
      genesisHash: text(anchor.genesisHash),
      seenBlock: {
        height: typeof seen.height === 'number' ? seen.height : 0,
        hash: text(seen.hash),
      },
    },
    skipLedgerV8DustHistory: envelope.skipLedgerV8DustHistory === true,
    savedAt: text(envelope.savedAt),
    snapshots: {
      shielded: text(snapshots.shielded),
      unshielded: text(snapshots.unshielded),
      dust: text(snapshots.dust),
      transactionHistory: text(snapshots.transactionHistory),
      transactionLifecycle: text(snapshots.transactionLifecycle),
    },
  })
}

function isObject(value: Json | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function objectAt(parent: JsonObject, key: string): JsonObject {
  const value = parent[key]
  if (!isObject(value)) throw new Error(`${key} is not an object`)
  return value
}

function jsonObject(text: string): JsonObject {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse yields only JSON values.
  const parsed = JSON.parse(text) as Json
  if (!isObject(parsed)) throw new Error('the text is not a JSON object')
  return parsed
}

import { createHash } from 'node:crypto'

import { describe, expect, test } from 'vitest'

import {
  sealWalletSyncEnvelope,
  walletSyncChecksum,
  walletSyncEnvelopeSchema,
  type WalletSyncFields,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'

const FIELDS: WalletSyncFields = {
  formatVersion: 1,
  networkId: 'preview',
  addresses: { unshielded: 'unshielded-1', shielded: 'shielded-1', dust: 'dust-1' },
  chainAnchor: { genesisHash: 'genesis-1', seenBlock: { height: 42, hash: 'block-42' } },
  skipLedgerV8DustHistory: true,
  savedAt: '2026-12-02T10:00:00.000Z',
  snapshots: {
    shielded: 'shielded-snapshot',
    unshielded: 'unshielded-snapshot',
    dust: 'dust-snapshot',
    transactionHistory: 'history-snapshot',
    transactionLifecycle: 'lifecycle-snapshot',
  },
}

describe('sealWalletSyncEnvelope', () => {
  test('a sealed envelope parses and its checksum verifies', async () => {
    const sealed = await sealWalletSyncEnvelope(FIELDS)
    const { checksum, ...fields } = walletSyncEnvelopeSchema.parse(
      JSON.parse(JSON.stringify(sealed)),
    )
    expect(fields).toEqual(FIELDS)
    expect(checksum).toBe(await walletSyncChecksum(fields))
  })

  test('sealing replaces a checksum the fields carry', async () => {
    const sealed = await sealWalletSyncEnvelope(FIELDS)
    const stale = { ...sealed, checksum: '0'.repeat(64) }
    expect(await sealWalletSyncEnvelope(stale)).toEqual(sealed)
  })
})

describe('walletSyncChecksum', () => {
  test('is the SHA-256 of the canonical serialisation, in lowercase hex', async () => {
    const canonical = JSON.stringify([
      1,
      'preview',
      ['unshielded-1', 'shielded-1', 'dust-1'],
      ['genesis-1', 42, 'block-42'],
      true,
      '2026-12-02T10:00:00.000Z',
      [
        'shielded-snapshot',
        'unshielded-snapshot',
        'dust-snapshot',
        'history-snapshot',
        'lifecycle-snapshot',
      ],
    ])
    expect(await walletSyncChecksum(FIELDS)).toBe(
      createHash('sha256').update(canonical).digest('hex'),
    )
  })
})

describe('changing any field changes the checksum', () => {
  test.each<{ name: string; changed: WalletSyncFields }>([
    {
      name: 'formatVersion',
      // The type admits one version, and the checksum must still tell another apart.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      changed: { ...FIELDS, formatVersion: 2 as WalletSyncFields['formatVersion'] },
    },
    { name: 'networkId', changed: { ...FIELDS, networkId: 'preprod' } },
    {
      name: 'addresses.unshielded',
      changed: { ...FIELDS, addresses: { ...FIELDS.addresses, unshielded: 'unshielded-2' } },
    },
    {
      name: 'addresses.shielded',
      changed: { ...FIELDS, addresses: { ...FIELDS.addresses, shielded: 'shielded-2' } },
    },
    {
      name: 'addresses.dust',
      changed: { ...FIELDS, addresses: { ...FIELDS.addresses, dust: 'dust-2' } },
    },
    {
      name: 'chainAnchor.genesisHash',
      changed: { ...FIELDS, chainAnchor: { ...FIELDS.chainAnchor, genesisHash: 'genesis-2' } },
    },
    {
      name: 'chainAnchor.seenBlock.height',
      changed: {
        ...FIELDS,
        chainAnchor: { ...FIELDS.chainAnchor, seenBlock: { height: 43, hash: 'block-42' } },
      },
    },
    {
      name: 'chainAnchor.seenBlock.hash',
      changed: {
        ...FIELDS,
        chainAnchor: { ...FIELDS.chainAnchor, seenBlock: { height: 42, hash: 'block-43' } },
      },
    },
    { name: 'skipLedgerV8DustHistory', changed: { ...FIELDS, skipLedgerV8DustHistory: false } },
    { name: 'savedAt', changed: { ...FIELDS, savedAt: '2026-12-02T10:00:10.000Z' } },
    {
      name: 'snapshots.shielded',
      changed: { ...FIELDS, snapshots: { ...FIELDS.snapshots, shielded: 'other' } },
    },
    {
      name: 'snapshots.unshielded',
      changed: { ...FIELDS, snapshots: { ...FIELDS.snapshots, unshielded: 'other' } },
    },
    {
      name: 'snapshots.dust',
      changed: { ...FIELDS, snapshots: { ...FIELDS.snapshots, dust: 'other' } },
    },
    {
      name: 'snapshots.transactionHistory',
      changed: { ...FIELDS, snapshots: { ...FIELDS.snapshots, transactionHistory: 'other' } },
    },
    {
      name: 'snapshots.transactionLifecycle',
      changed: { ...FIELDS, snapshots: { ...FIELDS.snapshots, transactionLifecycle: 'other' } },
    },
    {
      name: 'two snapshots swapped',
      changed: {
        ...FIELDS,
        snapshots: {
          ...FIELDS.snapshots,
          shielded: FIELDS.snapshots.dust,
          dust: FIELDS.snapshots.shielded,
        },
      },
    },
  ])('$name', async ({ changed }) => {
    expect(await walletSyncChecksum(changed)).not.toBe(await walletSyncChecksum(FIELDS))
  })
})

describe('walletSyncEnvelopeSchema', () => {
  test.each<{
    name: string
    damage: (envelope: Record<string, unknown>) => Record<string, unknown>
  }>([
    {
      name: 'an envelope with an unknown property is refused',
      damage: (envelope) => ({ ...envelope, note: 'extra' }),
    },
    {
      name: 'an envelope with an unknown property inside its snapshots is refused',
      damage: (envelope) => ({ ...envelope, snapshots: { ...FIELDS.snapshots, note: 'extra' } }),
    },
    {
      name: 'a checksum that is not 64 hex characters is refused',
      damage: (envelope) => ({ ...envelope, checksum: 'f'.repeat(63) }),
    },
    {
      name: 'a checksum in uppercase hex is refused',
      damage: (envelope) => ({ ...envelope, checksum: 'F'.repeat(64) }),
    },
    {
      name: 'another format version is refused',
      damage: (envelope) => ({ ...envelope, formatVersion: 2 }),
    },
    {
      name: 'an empty snapshot is refused',
      damage: (envelope) => ({ ...envelope, snapshots: { ...FIELDS.snapshots, dust: '' } }),
    },
    {
      name: 'a negative block height is refused',
      damage: (envelope) => ({
        ...envelope,
        chainAnchor: { genesisHash: 'genesis-1', seenBlock: { height: -1, hash: 'block' } },
      }),
    },
  ])('$name', async ({ damage }) => {
    const sealed = await sealWalletSyncEnvelope(FIELDS)
    expect(walletSyncEnvelopeSchema.safeParse(sealed).success).toBe(true)
    expect(walletSyncEnvelopeSchema.safeParse(damage(sealed)).success).toBe(false)
  })
})

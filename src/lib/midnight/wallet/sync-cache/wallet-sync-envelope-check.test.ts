import { beforeAll, describe, expect, test } from 'vitest'

import {
  sealWalletSyncEnvelope,
  walletSyncChecksum,
  type WalletSyncEnvelope,
  type WalletSyncFields,
  type WalletSyncRejection,
  type WalletSyncSnapshots,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import { checkWalletSyncEnvelope } from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope-check'
import {
  buildWalletSyncFixture,
  type WalletSyncFixture,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-fixtures'

type JsonObject = Record<string, unknown>

let fixture: WalletSyncFixture

beforeAll(async () => {
  fixture = await buildWalletSyncFixture()
})

describe('checkWalletSyncEnvelope', () => {
  test.each<{ name: string; envelope: () => WalletSyncEnvelope }>([
    { name: "accepts the wallet's own sealed state", envelope: () => fixture.envelope },
    {
      name: 'accepts a state saved with a NIGHT transaction in flight',
      envelope: () => fixture.inFlight,
    },
  ])('$name', async ({ envelope }) => {
    expect(await checkWalletSyncEnvelope(JSON.stringify(envelope()), fixture.identity)).toEqual({
      envelope: envelope(),
    })
  })

  test('the in-flight state books its NIGHT UTXO as pending', () => {
    const { state } = jsonObject(fixture.inFlight.snapshots.unshielded)
    expect(state).toEqual({
      availableUtxos: [],
      pendingUtxos: [
        {
          utxo: {
            value: '5000000000',
            owner: fixture.identity.addresses.unshielded,
            type: '00'.repeat(32),
            intentHash: '5b'.repeat(32),
            outputNo: 0,
          },
          meta: { ctime: '2026-11-11T08:40:48.000Z', registeredForDustGeneration: true },
          ttl: '2026-11-11T13:00:00.000Z',
        },
      ],
    })
  })

  test('refuses text that is not JSON', async () => {
    expect(await checkWalletSyncEnvelope('{', fixture.identity)).toMatchObject({
      rejection: 'unparseable',
    })
  })

  test("refuses another seed's snapshots under this wallet's addresses", async () => {
    const text = JSON.stringify(
      await sealWalletSyncEnvelope({ ...fixture.envelope, snapshots: fixture.other.snapshots }),
    )
    expect(await checkWalletSyncEnvelope(text, fixture.identity)).toEqual({
      rejection: 'identity-mismatch',
      detail:
        "another wallet's state, mismatched: shielded snapshot coin public key, shielded snapshot encryption public key, unshielded snapshot address, unshielded UTXO owner, dust snapshot public key",
    })
  })

  test.each<{
    name: string
    damage: (envelope: JsonObject) => void
    reseal: boolean
    rejection: WalletSyncRejection
  }>([
    {
      name: 'refuses another format version',
      damage: (envelope) => {
        envelope.formatVersion = 2
      },
      reseal: true,
      rejection: 'unsupported-format',
    },
    {
      name: 'refuses an unknown top-level field',
      damage: (envelope) => {
        envelope.extra = 'x'
      },
      reseal: true,
      rejection: 'unparseable',
    },
    {
      name: 'refuses an unknown nested field',
      damage: (envelope) => {
        objectAt(envelope, 'addresses').extra = 'x'
      },
      reseal: true,
      rejection: 'unparseable',
    },
    {
      name: 'refuses an empty snapshot',
      damage: (envelope) => {
        objectAt(envelope, 'snapshots').transactionLifecycle = ''
      },
      reseal: true,
      rejection: 'unparseable',
    },
    {
      name: 'refuses an envelope missing a field',
      damage: (envelope) => {
        delete envelope.checksum
      },
      reseal: false,
      rejection: 'unparseable',
    },
    {
      name: 'refuses contents that no longer match the checksum',
      damage: (envelope) => {
        envelope.savedAt = '2026-11-12T00:00:00.000Z'
      },
      reseal: false,
      rejection: 'checksum-mismatch',
    },
    {
      name: 'refuses a state written for another network',
      damage: (envelope) => {
        envelope.networkId = 'preprod'
      },
      reseal: true,
      rejection: 'network-mismatch',
    },
    {
      name: 'refuses a snapshot recorded for another network',
      damage: (envelope) => {
        damageSnapshot(envelope, 'shielded', (snapshot) => {
          snapshot.networkId = 'preprod'
        })
      },
      reseal: true,
      rejection: 'network-mismatch',
    },
    {
      name: 'refuses a state written under the other DUST history setting',
      damage: (envelope) => {
        envelope.skipLedgerV8DustHistory = false
      },
      reseal: true,
      rejection: 'dust-history-setting-mismatch',
    },
    ...(['unshielded', 'shielded', 'dust'] as const).map((address) => ({
      name: `refuses another seed's ${address} envelope address`,
      damage: (envelope: JsonObject): void => {
        objectAt(envelope, 'addresses')[address] = fixture.other.identity.addresses[address]
      },
      reseal: true,
      rejection: 'identity-mismatch' as const,
    })),
    {
      name: "refuses another seed's shielded coin key",
      damage: (envelope) => {
        damageSnapshot(envelope, 'shielded', (snapshot) => {
          objectAt(snapshot, 'publicKeys').coinPublicKey = 'c1'.repeat(32)
        })
      },
      reseal: true,
      rejection: 'identity-mismatch',
    },
    {
      name: "refuses another seed's shielded encryption key",
      damage: (envelope) => {
        damageSnapshot(envelope, 'shielded', (snapshot) => {
          objectAt(snapshot, 'publicKeys').encryptionPublicKey = 'e1'.repeat(32)
        })
      },
      reseal: true,
      rejection: 'identity-mismatch',
    },
    {
      name: "refuses another seed's unshielded address",
      damage: (envelope) => {
        damageSnapshot(envelope, 'unshielded', (snapshot) => {
          objectAt(snapshot, 'publicKey').address = 'mn_addr_preview1other'
        })
      },
      reseal: true,
      rejection: 'identity-mismatch',
    },
    {
      name: 'refuses a UTXO owned by another address',
      damage: (envelope) => {
        damageSnapshot(envelope, 'unshielded', (snapshot) => {
          const [entry] = arrayAt(objectAt(snapshot, 'state'), 'availableUtxos')
          if (entry === undefined) throw new Error('the fixture holds one UTXO')
          objectAt(entry, 'utxo').owner = 'mn_addr_preview1other'
        })
      },
      reseal: true,
      rejection: 'identity-mismatch',
    },
    {
      name: "refuses another seed's dust key",
      damage: (envelope) => {
        damageSnapshot(envelope, 'dust', (snapshot) => {
          objectAt(snapshot, 'publicKey').publicKey = '42'
        })
      },
      reseal: true,
      rejection: 'identity-mismatch',
    },
    {
      name: 'refuses an unshielded snapshot the history disagrees with',
      damage: (envelope) => {
        damageSnapshot(envelope, 'unshielded', (snapshot) => {
          objectAt(snapshot, 'state').availableUtxos = []
        })
      },
      reseal: true,
      rejection: 'inconsistent-snapshots',
    },
    {
      name: 'refuses a history without the entry that created the held UTXO',
      damage: (envelope) => {
        damageSnapshot(envelope, 'transactionHistory', (snapshot) => {
          snapshot.entries = []
        })
      },
      reseal: true,
      rejection: 'inconsistent-snapshots',
    },
    {
      name: 'refuses an unshielded cursor behind a finalized transaction',
      damage: (envelope) => {
        damageSnapshot(envelope, 'unshielded', (snapshot) => {
          snapshot.appliedId = '100'
        })
      },
      reseal: true,
      rejection: 'inconsistent-snapshots',
    },
    {
      name: 'refuses a snapshot without its format version',
      damage: (envelope) => {
        damageSnapshot(envelope, 'dust', (snapshot) => {
          delete snapshot.version
        })
      },
      reseal: true,
      rejection: 'unparseable',
    },
  ])('$name', async ({ damage, reseal, rejection }) => {
    const envelope = jsonObject(JSON.stringify(fixture.envelope))
    damage(envelope)
    if (reseal) {
      // The checksum reads only the fields it seals, whatever else the damage changed.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      envelope.checksum = await walletSyncChecksum(envelope as WalletSyncFields)
    }
    expect(await checkWalletSyncEnvelope(JSON.stringify(envelope), fixture.identity)).toMatchObject(
      { rejection },
    )
  })
})

/** Damages one snapshot's own JSON document inside a parsed envelope. */
function damageSnapshot(
  envelope: JsonObject,
  part: keyof WalletSyncSnapshots,
  damage: (snapshot: JsonObject) => void,
): void {
  const snapshots = objectAt(envelope, 'snapshots')
  const text = snapshots[part]
  if (typeof text !== 'string') throw new Error(`the ${part} snapshot is not a string`)
  const snapshot = jsonObject(text)
  damage(snapshot)
  snapshots[part] = JSON.stringify(snapshot)
}

function jsonObject(text: string): JsonObject {
  const parsed: unknown = JSON.parse(text)
  return asObject(parsed, 'the text')
}

function objectAt(parent: JsonObject, key: string): JsonObject {
  return asObject(parent[key], key)
}

function arrayAt(parent: JsonObject, key: string): JsonObject[] {
  const value = parent[key]
  if (!Array.isArray(value)) throw new Error(`${key} is not an array`)
  return value.map((item: unknown) => asObject(item, `an item of ${key}`))
}

function asObject(value: unknown, what: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what} is not a JSON object`)
  }
  // A JSON object parsed from text has only string keys.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return value as JsonObject
}

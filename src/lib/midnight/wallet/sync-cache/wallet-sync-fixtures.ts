import * as ledger from '@midnightntwrk/ledger-v9'
import { InMemoryTransactionHistoryStorage } from '@midnightntwrk/wallet-sdk-abstractions'
import {
  Lifecycle,
  TransactionTraits,
} from '@midnightntwrk/wallet-sdk-capabilities/transactionLifecycle'
import { type DefaultDustConfiguration, DustWallet } from '@midnightntwrk/wallet-sdk-dust-wallet'
import type { SyncService } from '@midnightntwrk/wallet-sdk-dust-wallet/v1'
import {
  lifecycleTransactionTraits,
  type LifecycleTx,
  mergeWalletEntries,
  WalletEntrySchema,
  WalletFacade,
} from '@midnightntwrk/wallet-sdk-facade'
import { ShieldedWallet } from '@midnightntwrk/wallet-sdk-shielded'
import {
  PublicKey as UnshieldedPublicKey,
  UnshieldedWallet,
} from '@midnightntwrk/wallet-sdk-unshielded-wallet'
import { MidnightNetwork } from '@sig-net/midnight'
import { DateTime, Option } from 'effect'

import type { MidnightNetworkConfig } from '@/lib/config/midnight-network-config'
import { type AccountKeys, deriveAccountKeys } from '@/lib/midnight/wallet/seed-wallet-facade'
import type { WalletSyncChain } from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain'
import {
  sealWalletSyncEnvelope,
  type WalletSyncEnvelope,
  type WalletSyncFields,
  type WalletSyncIdentity,
  type WalletSyncSnapshots,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import { walletSyncIdentityOf } from '@/lib/midnight/wallet/sync-cache/wallet-sync-identity'

/**
 * A valid saved state for {@link WALLET_SYNC_FIXTURE_SEED}, the same state saved with a NIGHT
 * transaction in flight, the same state saved with a balanced transaction's lifecycle record, an
 * earlier save of the same wallet, and a second seed's wallet.
 */
export interface WalletSyncFixture {
  readonly keys: AccountKeys
  /** The identity of {@link keys} on `preview`, skipping the ledger 8 DUST history. */
  readonly identity: WalletSyncIdentity
  /** The valid, sealed envelope. */
  readonly envelope: WalletSyncEnvelope
  /** The same envelope with its one NIGHT UTXO booked by a transaction in flight, as the SDK writes it. */
  readonly inFlight: WalletSyncEnvelope
  /** The same envelope with one balanced transaction in its lifecycle records, as the SDK writes it. */
  readonly withLifecycleRecord: WalletSyncEnvelope
  /** The snapshots of an earlier save of the same wallet. */
  readonly earlier: WalletSyncSnapshots
  /** {@link WALLET_SYNC_OTHER_SEED}'s wallet, with the cursors, UTXO and history entry of {@link envelope}. */
  readonly other: {
    readonly keys: AccountKeys
    readonly identity: WalletSyncIdentity
    readonly snapshots: WalletSyncSnapshots
  }
}

/** The fixture wallet's seed, a public test value. */
export const WALLET_SYNC_FIXTURE_SEED = '01'.repeat(32)

/** A second wallet's seed, a public test value. */
export const WALLET_SYNC_OTHER_SEED = '02'.repeat(32)

/** A configuration on `preview` whose endpoints refuse every connection. */
export const WALLET_SYNC_FIXTURE_CONFIG: MidnightNetworkConfig = {
  networkId: MidnightNetwork.Preview,
  indexerURL: 'http://127.0.0.1:9/api/v4/graphql',
  indexerWsURL: 'ws://127.0.0.1:9/api/v4/graphql/ws',
  nodeURL: 'http://127.0.0.1:9',
  proofServerURL: 'http://127.0.0.1:9',
}

/** A chain with genesis `aa`, block 100 `bb`, its tip at 150, transaction 800000 and ledger event 1900000. */
export const WALLET_SYNC_FIXTURE_CHAIN: WalletSyncChain = {
  readBlock: (height) => {
    if (height === undefined) return Promise.resolve({ height: 150, hash: 'tip' })
    const hash = new Map([
      [0, 'aa'],
      [100, 'bb'],
    ]).get(height)
    return Promise.resolve(hash === undefined ? undefined : { height, hash })
  },
  readTip: () =>
    Promise.resolve({
      block: { height: 150, hash: 'tip' },
      lastTransactionId: 800000n,
      lastLedgerEventId: 1900000n,
    }),
}

/**
 * Builds the fixture offline from the SDK's own snapshots of fresh wallets started at the ledger 9
 * variant, with realistic cursors, one NIGHT UTXO and one history entry written in.
 */
export async function buildWalletSyncFixture(): Promise<WalletSyncFixture> {
  const keys = deriveAccountKeys(WALLET_SYNC_FIXTURE_SEED, WALLET_SYNC_FIXTURE_CONFIG.networkId)
  const identity = walletSyncIdentityOf(keys, WALLET_SYNC_FIXTURE_CONFIG.networkId, true)
  const otherKeys = deriveAccountKeys(WALLET_SYNC_OTHER_SEED, WALLET_SYNC_FIXTURE_CONFIG.networkId)
  const otherIdentity = walletSyncIdentityOf(otherKeys, WALLET_SYNC_FIXTURE_CONFIG.networkId, true)
  const fresh = await freshSnapshots(keys)
  const otherFresh = await freshSnapshots(otherKeys)

  const fields: WalletSyncFields = {
    formatVersion: 1,
    networkId: WALLET_SYNC_FIXTURE_CONFIG.networkId,
    addresses: identity.addresses,
    chainAnchor: { genesisHash: 'aa', seenBlock: { height: 100, hash: 'bb' } },
    skipLedgerV8DustHistory: true,
    savedAt: '2026-11-11T12:00:00.000Z',
    snapshots: syncedSnapshots(fresh, identity.addresses.unshielded),
  }
  const envelope = await sealWalletSyncEnvelope(fields)

  const booked = UnshieldedWallet(offlineConfiguration).restore(
    unshieldedWith(
      fresh.unshielded,
      '736462',
      [],
      [{ ...nightUtxo(identity.addresses.unshielded), ttl: '2026-11-11T13:00:00.000Z' }],
    ),
  )
  const unshieldedInFlight = await booked.serializeState()
  await booked.stop()
  const inFlight = await sealWalletSyncEnvelope({
    ...fields,
    snapshots: { ...fields.snapshots, unshielded: unshieldedInFlight },
  })

  const withLifecycleRecord = await sealWalletSyncEnvelope({
    ...fields,
    snapshots: { ...fields.snapshots, transactionLifecycle: balancedLifecycleRecords() },
  })

  const earlier: WalletSyncSnapshots = {
    shielded: withField(fresh.shielded, 'offset', '1800000'),
    unshielded: unshieldedWith(fresh.unshielded, '700000', []),
    dust: projectionsDust(fresh.dust, '90'),
    transactionHistory: JSON.stringify({ version: 'v2', entries: [] }),
    transactionLifecycle: JSON.stringify({ version: 'v2', records: [] }),
  }

  return {
    keys,
    identity,
    envelope,
    inFlight,
    withLifecycleRecord,
    earlier,
    other: {
      keys: otherKeys,
      identity: otherIdentity,
      snapshots: syncedSnapshots(otherFresh, otherIdentity.addresses.unshielded),
    },
  }
}

const resolvedConfiguration = WalletFacade.resolveConfiguration({
  networkId: WALLET_SYNC_FIXTURE_CONFIG.networkId,
  indexerClientConnection: {
    indexerHttpUrl: WALLET_SYNC_FIXTURE_CONFIG.indexerURL,
    indexerWsUrl: WALLET_SYNC_FIXTURE_CONFIG.indexerWsURL,
  },
  provingServerUrl: new URL(WALLET_SYNC_FIXTURE_CONFIG.proofServerURL),
  relayURL: new URL('ws://127.0.0.1:9'),
  costParameters: { additionalFeeOverhead: 0n, feeBlocksMargin: 5 },
  txHistoryStorage: new InMemoryTransactionHistoryStorage(WalletEntrySchema, mergeWalletEntries),
})

// Answering the ledger 9 fork lets the wallets start without asking the indexer for the chain's version.
const offlineConfiguration = {
  ...resolvedConfiguration,
  chainVersionProbe: () => Promise.resolve(resolvedConfiguration.forks.v9),
}

// With the ledger 8 DUST history skipped, a fresh DUST wallet first searches the indexer.
const offlineDustConfiguration: DefaultDustConfiguration & SyncService.DefaultSyncConfiguration = {
  ...offlineConfiguration,
  skipLedgerV8DustHistory: false,
}

interface FreshSnapshots {
  readonly shielded: string
  readonly unshielded: string
  readonly dust: string
}

async function freshSnapshots(keys: AccountKeys): Promise<FreshSnapshots> {
  const shielded = await ShieldedWallet(offlineConfiguration).startWithSeed(keys.seeds.shielded)
  const unshielded = await UnshieldedWallet(offlineConfiguration).startWithPublicKey(
    UnshieldedPublicKey.fromKeyStore(keys.unshieldedKeystore),
  )
  const dust = await DustWallet(offlineDustConfiguration).startWithSeed(
    keys.seeds.dust,
    ledger.LedgerParameters.initialParameters().dust,
  )
  const snapshots = {
    shielded: await shielded.serializeState(),
    unshielded: await unshielded.serializeState(),
    dust: await dust.serializeState(),
  }
  await Promise.all([shielded.stop(), unshielded.stop(), dust.stop()])
  return snapshots
}

/** The lifecycle records of a wallet that balanced one empty transaction, serialised by the SDK. */
function balancedLifecycleRecords(): string {
  const ttl = new Date('2026-11-11T13:00:00.000Z')
  const traits = lifecycleTransactionTraits(resolvedConfiguration.forks.v9)
  const tx: LifecycleTx = {
    protocolVersion: resolvedConfiguration.forks.v9,
    transaction: ledger.Transaction.fromParts(
      WALLET_SYNC_FIXTURE_CONFIG.networkId,
      undefined,
      undefined,
      ledger.Intent.new(ttl),
    ).eraseProofs(),
    form: 'Erased',
  }
  const trait = Option.getOrThrow(TransactionTraits.traitForTx(traits, tx))
  const lifecycle = Lifecycle.balanced(
    Lifecycle.empty<LifecycleTx>(),
    {
      tx,
      identifiers: trait.ids(tx),
      intentHashes: trait.intentHashes(tx),
      inputs: trait.inputs(tx),
      ttl,
      protocolVersion: tx.protocolVersion,
    },
    DateTime.unsafeMake('2026-11-11T12:00:00.000Z'),
  )
  return Lifecycle.serialize(lifecycle, traits)
}

/** The snapshots of a synced wallet holding one NIGHT UTXO, which its one history entry created. */
function syncedSnapshots(fresh: FreshSnapshots, unshieldedAddress: string): WalletSyncSnapshots {
  return {
    shielded: withField(fresh.shielded, 'offset', '1861238'),
    unshielded: unshieldedWith(fresh.unshielded, '736462', [nightUtxo(unshieldedAddress)]),
    dust: projectionsDust(fresh.dust, '120'),
    transactionHistory: JSON.stringify({
      version: 'v2',
      entries: [historyEntry(unshieldedAddress)],
    }),
    transactionLifecycle: JSON.stringify({ version: 'v2', records: [] }),
  }
}

function nightUtxo(owner: string): object {
  return {
    utxo: {
      value: '5000000000',
      owner,
      type: '00'.repeat(32),
      intentHash: '5b'.repeat(32),
      outputNo: 0,
    },
    meta: { ctime: '2026-11-11T08:40:48.000Z', registeredForDustGeneration: true },
  }
}

function historyEntry(owner: string): object {
  return {
    hash: '2d'.repeat(32),
    identifiers: [`00${'32'.repeat(32)}`],
    protocolVersion: 2001100,
    status: 'SUCCESS',
    timestamp: '2026-11-10T13:29:24.000Z',
    lifecycle: {
      status: 'finalized',
      finalizedBlock: { hash: '4a'.repeat(32), height: 90, timestamp: '2026-11-10T13:29:24.000Z' },
    },
    unshielded: {
      id: 735229,
      createdUtxos: [
        {
          value: '5000000000',
          owner,
          tokenType: '00'.repeat(32),
          intentHash: '5b'.repeat(32),
          outputIndex: 0,
        },
      ],
      spentUtxos: [],
    },
  }
}

function withField(snapshot: string, field: string, value: string): string {
  return JSON.stringify({ ...jsonObject(snapshot), [field]: value })
}

/** A DUST snapshot whose last projections pass synced to block `height`. */
function projectionsDust(snapshot: string, height: string): string {
  return JSON.stringify({ ...jsonObject(snapshot), syncKind: 'projections', offset: height })
}

function unshieldedWith(
  snapshot: string,
  cursor: string,
  utxos: readonly object[],
  pending: readonly object[] = [],
): string {
  const parsed = jsonObject(snapshot)
  const state = parsed.state
  if (typeof state !== 'object' || state === null) {
    throw new Error('the unshielded snapshot holds no state object')
  }
  return JSON.stringify({
    ...parsed,
    appliedId: cursor,
    state: { ...state, availableUtxos: utxos, pendingUtxos: pending },
  })
}

function jsonObject(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('the snapshot is not a JSON object')
  }
  // A JSON object parsed from text has only string keys.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return parsed as Record<string, unknown>
}

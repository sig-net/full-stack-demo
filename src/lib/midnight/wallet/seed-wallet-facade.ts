import {
  createLedger9MidnightProvider,
  createLedger9WalletProvider,
  LedgerTransaction,
  type MidnightProvider,
  type WalletProvider,
} from '@midnight-ntwrk/midnight-js/types'
import * as ledger from '@midnightntwrk/ledger-v9'
import { bytesToHex, hexToBytes as sigNetHexToBytes } from '@sig-net/midnight'
import {
  type FinalizedTx,
  InMemoryTransactionHistoryStorage,
} from '@midnightntwrk/wallet-sdk-abstractions'
import { TransactionLifecycleServiceImpl } from '@midnightntwrk/wallet-sdk-capabilities/transactionLifecycle'
import { makeIndexerChainVersionProbe } from '@midnightntwrk/wallet-sdk-capabilities/chainVersion'
import {
  CustomForkingDustWallet,
  type DefaultDustConfiguration,
  dustVariantConfigurations,
} from '@midnightntwrk/wallet-sdk-dust-wallet'
import { V1Builder } from '@midnightntwrk/wallet-sdk-dust-wallet/v1'
import { SyncService, V2Builder } from '@midnightntwrk/wallet-sdk-dust-wallet/v2'
import {
  type DefaultConfiguration,
  type FacadeState,
  lifecycleTransactionTraits,
  mergeWalletEntries,
  type ResolvedConfiguration,
  type WalletEntry,
  WalletEntrySchema,
  WalletFacade,
} from '@midnightntwrk/wallet-sdk-facade'
import { WalletSeeds } from '@midnightntwrk/wallet-sdk-hd'
import {
  NodeClient,
  NodeClientError,
  PolkadotNodeClient,
  type SubmissionEvent,
} from '@midnightntwrk/wallet-sdk-node-client/effect'
import { ShieldedWallet, type ShieldedWalletClass } from '@midnightntwrk/wallet-sdk-shielded'
import {
  createKeystore,
  PublicKey as UnshieldedPublicKey,
  type UnshieldedKeystore,
  UnshieldedWallet,
} from '@midnightntwrk/wallet-sdk-unshielded-wallet'
import { Cause, Duration, Effect, Exit, type Schema } from 'effect'

import type { MidnightNetworkConfig, MidnightNetworkId } from '@/lib/config/midnight-network-config'
import {
  type DustProgressSource,
  startAfterDustFirstPass,
} from '@/lib/midnight/wallet/dust-first-start'
import type { RestoredWalletState } from '@/lib/midnight/wallet/sync-cache/wallet-sync-facade-state'

export type { WalletFacade } from '@midnightntwrk/wallet-sdk-facade'

/** The live key material for one account, reused for signing and balancing. */
export interface AccountKeys {
  /** The per-wallet seeds the facade starts from, as sensitive as the secret keys derived from them. */
  readonly seeds: WalletSeeds
  readonly shieldedSecretKeys: ledger.ZswapSecretKeys
  readonly dustSecretKey: ledger.DustSecretKey
  readonly unshieldedKeystore: UnshieldedKeystore
}

// The wallet SDK prices a proof-erased transaction while the node prices real proof bytes, so
// the overhead keeps balanced transactions clear of BalanceCheckOverspend.
const COST_PARAMETERS = {
  additionalFeeOverhead: 50_000_000_000_000n,
  feeBlocksMargin: 5,
}

const NODE_CONNECT_TIMEOUT = Duration.minutes(2)

/**
 * Indexer events a shielded or DUST wallet applies per batch, by the runtime that syncs it. A batch
 * runs without yielding, so the browser's size bounds how long the page stalls: a full sync of a
 * public test network in the page measured 96 s with stalls up to about 200 ms at 100, against
 * 232 s with stalls up to about 70 ms at the SDK's default of 10.
 */
export const SYNC_BATCH_SIZES = { browser: 100, server: 1000 } as const

function hexToBytes(hex: string): Uint8Array {
  const compact = hex.trim().replace(/^0x/i, '')
  if (!/^[0-9a-fA-F]+$/.test(compact) || compact.length % 2 !== 0) {
    throw new Error('Seed must be hex.')
  }
  return Uint8Array.from(compact.matchAll(/.{2}/g), (match) => parseInt(match[0], 16))
}

/**
 * Derives the account-zero seeds and keys retained by one wallet session.
 *
 * @param seed - Hex seed supplied through the transient connection form.
 * @param networkId - Network encoding for the unshielded keystore.
 * @returns Seeds for starting the facade, and keys for shielded balances, dust and unshielded signing.
 * @throws {Error} If seed parsing or role derivation fails.
 */
export function deriveAccountKeys(seed: string, networkId: MidnightNetworkId): AccountKeys {
  const seeds = WalletSeeds.fromMasterSeed(hexToBytes(seed))
  return {
    seeds,
    shieldedSecretKeys: ledger.ZswapSecretKeys.fromSeed(seeds.shielded),
    dustSecretKey: ledger.DustSecretKey.fromSeed(seeds.dust),
    unshieldedKeystore: createKeystore({ kind: 'schnorr', secret: seeds.unshielded }, networkId),
  }
}

/**
 * Owns each submission transport until completion or wallet teardown, including pending connection.
 *
 * @param keys - Memory-owned account capabilities.
 * @param config - Validated endpoints captured by the wallet generation.
 * @param syncBatchSize - Indexer events the shielded and DUST wallets apply per batch.
 * @param saved - With `history` the facade starts fresh and records into that storage, and with
 *   `restored` it resumes from the saved snapshots and lifecycle records and records into `restored.history`.
 * @returns The facade whose owner starts synchronisation and closes it on disposal.
 */
export function initialiseWalletFacade(
  keys: AccountKeys,
  config: MidnightNetworkConfig,
  syncBatchSize: number,
  saved?: { readonly history: WalletHistoryStorage } | { readonly restored: RestoredWalletState },
): Promise<WalletFacade> {
  const restored = saved !== undefined && 'restored' in saved ? saved.restored : undefined
  const history =
    restored?.history ??
    (saved !== undefined && 'history' in saved ? saved.history : newWalletHistory())
  let dustBuilt!: (dust: DustProgressSource) => void
  const dust = new Promise<DustProgressSource>((resolve) => {
    dustBuilt = resolve
  })
  return WalletFacade.init({
    configuration: walletFacadeConfiguration(config, history),
    ...(restored === undefined
      ? {}
      : {
          transactionLifecycleService: (cfg, deps) =>
            TransactionLifecycleServiceImpl.init({
              txTraits: lifecycleTransactionTraits(cfg.forks.v9),
              initialState: restored.lifecycle,
              configuration: cfg,
              clock: deps.clock,
            }),
        }),
    // Each submission owns one connection, bounded by NODE_CONNECT_TIMEOUT and closed with the
    // wallet, and rejects with the node client's own error, the node's reason in its cause chain.
    submissionService: (cfg) => {
      let closed = false
      let closing: Promise<void> | undefined
      const pending = new Map<AbortController, Promise<unknown>>()
      function submitTransaction(
        transaction: FinalizedTx,
        waitForStatus: SubmissionEvent.Cases.Submitted['_tag'],
      ): Promise<SubmissionEvent.Cases.Submitted>
      function submitTransaction(
        transaction: FinalizedTx,
        waitForStatus: SubmissionEvent.Cases.InBlock['_tag'],
      ): Promise<SubmissionEvent.Cases.InBlock>
      function submitTransaction(
        transaction: FinalizedTx,
        waitForStatus: SubmissionEvent.Cases.Finalized['_tag'],
      ): Promise<SubmissionEvent.Cases.Finalized>
      function submitTransaction(transaction: FinalizedTx): Promise<SubmissionEvent.Cases.InBlock>
      function submitTransaction(
        transaction: FinalizedTx,
        waitForStatus?: SubmissionEvent.SubmissionEvent['_tag'],
      ): Promise<SubmissionEvent.SubmissionEvent>
      async function submitTransaction(
        transaction: FinalizedTx,
        waitForStatus: SubmissionEvent.SubmissionEvent['_tag'] = 'InBlock',
      ): Promise<SubmissionEvent.SubmissionEvent> {
        if (closed) throw new Error(DISCONNECTED)
        const abort = new AbortController()
        const submission = Effect.runPromiseExit(
          Effect.scoped(
            Effect.flatMap(
              PolkadotNodeClient.make({
                nodeURL: cfg.relayURL,
                reconnectionTimeout: NODE_CONNECT_TIMEOUT,
              }),
              (client) =>
                Effect.provideService(
                  NodeClient.sendMidnightTransactionAndWait(transaction.serialize(), waitForStatus),
                  NodeClient.NodeClient,
                  client,
                ),
            ),
          ),
          { signal: abort.signal },
        )
        pending.set(abort, submission)
        try {
          const exit = await submission
          if (Exit.isSuccess(exit)) return exit.value
          const failure = Cause.squash(exit.cause)
          if (closed) throw new Error(DISCONNECTED, { cause: failure })
          if (failure instanceof NodeClientError.ConnectionError) {
            const message = 'Could not reach the Midnight node. Check the node endpoint and retry.'
            throw new Error(message, { cause: failure })
          }
          throw failure
        } finally {
          pending.delete(abort)
        }
      }
      return {
        submitTransaction,
        close: () => {
          closed = true
          closing ??= Promise.all(
            [...pending].map(([abort, submission]) => {
              abort.abort()
              return submission
            }),
          ).then(() => undefined)
          return closing
        },
      }
    },
    shielded: async (cfg) =>
      startAfterDustFirstPass(
        await (restored === undefined
          ? shieldedWalletClass(cfg, syncBatchSize).startWithSeed(keys.seeds.shielded)
          : shieldedWalletClass(cfg, syncBatchSize).restore(restored.snapshots.shielded)),
        dust,
      ),
    unshielded: (cfg) =>
      restored === undefined
        ? UnshieldedWallet(cfg).startWithPublicKey(
            UnshieldedPublicKey.fromKeyStore(keys.unshieldedKeystore),
          )
        : UnshieldedWallet(cfg).restore(restored.snapshots.unshielded),
    dust: async (cfg) => {
      const wallet = await (restored === undefined
        ? dustWalletClass(cfg, syncBatchSize).startWithSeed(
            keys.seeds.dust,
            ledger.LedgerParameters.initialParameters().dust,
          )
        : dustWalletClass(cfg, syncBatchSize).restore(restored.snapshots.dust))
      dustBuilt(wallet)
      return wallet
    },
  })
}

const DISCONNECTED = 'Wallet disconnected.'

/** The transaction history storage a facade keeps, which serialises into the wallet's saved sync state. */
export type WalletHistoryStorage = InMemoryTransactionHistoryStorage<
  WalletEntry,
  Schema.Schema.Encoded<typeof WalletEntrySchema>
>

/** An empty transaction history storage for one facade. */
export function newWalletHistory(): WalletHistoryStorage {
  return new InMemoryTransactionHistoryStorage(WalletEntrySchema, mergeWalletEntries)
}

/** The configuration every demo facade is initialised with, keeping its transaction history in `history`. */
export function walletFacadeConfiguration(
  config: MidnightNetworkConfig,
  history: WalletHistoryStorage,
): DefaultConfiguration {
  return {
    networkId: config.networkId,
    indexerClientConnection: {
      indexerHttpUrl: config.indexerURL,
      indexerWsUrl: config.indexerWsURL,
    },
    provingServerUrl: new URL(config.proofServerURL),
    // The facade talks to the node over WebSocket, so http(s) becomes ws(s).
    relayURL: new URL(config.nodeURL.replace(/^http/, 'ws')),
    costParameters: COST_PARAMETERS,
    txHistoryStorage: history,
  }
}

/** The shielded wallet class every demo facade builds, applying `syncBatchSize` indexer events per batch. */
export function shieldedWalletClass(
  cfg: ResolvedConfiguration,
  syncBatchSize: number,
): ShieldedWalletClass {
  return ShieldedWallet({ ...cfg, batchUpdates: { size: syncBatchSize } })
}

/**
 * The DUST wallet class every demo facade builds, from {@link dustWalletConfiguration}: from the
 * ledger 9 upgrade on it syncs from the indexer's DUST projections, which never hand over to a
 * later protocol variant.
 */
export function dustWalletClass(cfg: ResolvedConfiguration, syncBatchSize: number) {
  const configuration = dustWalletConfiguration(cfg, syncBatchSize)
  const { v1, v2, migration } = dustVariantConfigurations(configuration)
  return CustomForkingDustWallet(
    {
      ...configuration,
      chainVersionProbe: makeIndexerChainVersionProbe(configuration),
      dustTimelineStartProbe: () =>
        Effect.runPromise(SyncService.findDustTimelineStart(configuration, cfg.forks.v9)),
    },
    { builder: new V1Builder().withDefaults(), configuration: v1 },
    {
      // withSync resets the start material, so withStartAuxDefaults must follow it.
      builder: new V2Builder()
        .withDefaults()
        .withSync(SyncService.makeEventLessSyncService, SyncService.makeEventLessSyncCapability)
        .withStartAuxDefaults()
        .withMigration(migration),
      configuration: v2,
    },
  )
}

/** The DUST wallet class {@link dustWalletClass} builds. */
export type DemoDustWalletClass = ReturnType<typeof dustWalletClass>

/** The DUST wallet starts at the chain's ledger 9 upgrade, so it holds no DUST history from before it. */
export const SKIP_LEDGER_V8_DUST_HISTORY = true

/**
 * The DUST projections sync's nullifier lookups send the indexer a prefix of this many bits fewer
 * than the DUST commitment tree's population: at the SDK's default of 7 a preprod lookup matches
 * about 4,600 spends (26 MB), which kept a wallet holding DUST from syncing.
 */
export const DUST_NULLIFIER_ANONYMITY_LEVEL = 2

/** The configuration every demo DUST wallet starts with, applying `syncBatchSize` indexer events per batch. */
export function dustWalletConfiguration(
  cfg: ResolvedConfiguration,
  syncBatchSize: number,
): DefaultDustConfiguration & SyncService.DefaultSyncConfiguration {
  // DustWallet's declared configuration omits the sync fields its default sync reads.
  return {
    ...cfg,
    batchUpdates: { size: syncBatchSize },
    skipLedgerV8DustHistory: SKIP_LEDGER_V8_DUST_HISTORY,
    anonymityLevel: DUST_NULLIFIER_ANONYMITY_LEVEL,
  }
}

// Balancing recipes expire 30 minutes out.
const BALANCE_TTL_MS = 30 * 60 * 1000

/**
 * Balances with a bounded recipe lifetime and signs with the same account used for submission.
 * Transactions cross between midnight-js and the facade as bytes, since each seals them in its own
 * handle type.
 *
 * @param facade - Started wallet facade owned by the calling session.
 * @param keys - Signing keys paired with that facade.
 * @returns SDK transaction capabilities for provider composition.
 */
export function createWalletAndMidnightProvider(
  facade: WalletFacade,
  keys: AccountKeys,
): WalletProvider & MidnightProvider {
  const walletProvider = createLedger9WalletProvider({
    getCoinPublicKey: () => keys.shieldedSecretKeys.coinPublicKey,
    getEncryptionPublicKey: () => keys.shieldedSecretKeys.encryptionPublicKey,
    async balanceTx(tx, ttl) {
      const recipe = await facade.balanceUnboundTransaction(
        facade.adoptTransaction(tx.serialize(), 'Unbound'),
        { ttl: ttl ?? new Date(Date.now() + BALANCE_TTL_MS) },
      )
      const signed = await facade.signRecipe(recipe, keys.unshieldedKeystore.signDataAsync)
      return await facade.finalizeRecipe(signed)
    },
  })
  const midnightProvider = createLedger9MidnightProvider((tx) =>
    facade.submitTransaction(facade.adoptTransaction(tx.serialize(), 'Finalized')),
  )
  return {
    supportedEras: walletProvider.supportedEras,
    getCoinPublicKey: () => walletProvider.getCoinPublicKey(),
    getEncryptionPublicKey: () => walletProvider.getEncryptionPublicKey(),
    balanceTx: (tx, ttl) => walletProvider.balanceTx(tx, ttl),
    submitTx: (tx) => midnightProvider.submitTx(tx),
  }
}

/**
 * Balances, signs and finalises the unbound bytes of a proven call through the provider,
 * resolving with the finalised bytes, both in hex as the transaction resource carries them.
 */
export async function finalizeUnboundTransaction(
  provider: WalletProvider,
  unboundTx: string,
): Promise<string> {
  const finalized = await provider.balanceTx(unboundTransactionOf(unboundTx))
  return bytesToHex(finalized.serialize())
}

/**
 * The DUST every coin the wallet holds had generated at its latest synced block, in SPECK, the
 * coins a transaction in flight spends included. A spend takes its coin out of the spendable set
 * until the change lands, so a wallet holding one coin reads a spendable balance of 0 for a
 * transaction's whole flight, while this sum holds steady.
 */
export function totalDust(dust: FacadeState['dust']): bigint {
  return dust.totalCoins.reduce((sum, coin) => sum + coin.generatedNow, 0n)
}

function unboundTransactionOf(unboundTx: string): LedgerTransaction<'Unbound', 'v9'> {
  return LedgerTransaction.seal(
    'v9',
    'Unbound',
    ledger.Transaction.deserialize<ledger.SignatureEnabled, ledger.Proof, ledger.PreBinding>(
      'signature',
      'proof',
      'pre-binding',
      sigNetHexToBytes(unboundTx),
    ),
  )
}

import 'server-only'

import type {
  LoggerProvider,
  ProofProvider,
  PublicDataProvider,
} from '@midnight-ntwrk/midnight-js/types'
import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider'
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider'
import { MpcOutputCacheReader } from '@sig-net/midnight'
import {
  nodeZkConfigRegistry,
  NodeZkConfigProvider,
} from '@midnight-ntwrk/midnight-js-node-zk-config-provider'
import {
  flushPending,
  VAULT_PRIVATE_STATE_ID,
  type VaultCircuitId,
  type VaultProviders,
} from '@sig-net/midnight-examples-erc20-vault-contract'
import { resolve } from 'node:path'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { JsonRpcProvider } from 'ethers'
import type { Pool } from 'pg'

import { getServerConfig, type ServerConfig } from '@/lib/config/server-config'
import { isLocalEnvironment } from '@/lib/config/local-environment'
import { createDatabase, createDatabasePool } from '@/lib/db/database'
import { UnitOfWork } from '@/lib/db/unit-of-work'
import type { EthereumAccountReader } from '@/lib/ethereum/account-reader'
import { EthereumAccountReaderEthersImpl } from '@/lib/ethereum/account-reader-ethers-impl'
import type { LocalEthereumFaucetService } from '@/lib/ethereum/local-faucet-v1/local-ethereum-faucet-service'
import { LocalEthereumFaucetServiceAdaptor } from '@/lib/ethereum/local-faucet-v1/local-ethereum-faucet-service-adaptor'
import { LocalEthereumFaucetServiceAnvilImpl } from '@/lib/ethereum/local-faucet-v1/local-ethereum-faucet-service-anvil-impl'
import { EthereumTransactionEventConsumer } from '@/lib/ethereum/transaction-v1/transaction-event-consumer'
import type { EthereumTransactionLedger } from '@/lib/ethereum/transaction-v1/transaction-ledger'
import { EthereumTransactionLedgerEthersImpl } from '@/lib/ethereum/transaction-v1/transaction-ledger-ethers-impl'
import type { EthereumTransactionRepository } from '@/lib/ethereum/transaction-v1/transaction-repository'
import { EthereumTransactionRepositorySQLImpl } from '@/lib/ethereum/transaction-v1/transaction-repository-sql-impl'
import type { EthereumTransactionStateController } from '@/lib/ethereum/transaction-v1/transaction-state-controller'
import { EthereumTransactionStateControllerImpl } from '@/lib/ethereum/transaction-v1/transaction-state-controller-impl'
import type { EthereumTransactionStateResolver } from '@/lib/ethereum/transaction-v1/transaction-state-resolver'
import { EthereumTransactionStateResolverImpl } from '@/lib/ethereum/transaction-v1/transaction-state-resolver-impl'
import { delayUnlessAborted } from '@/lib/delay-unless-aborted'
import type { EventConsumer } from '@/lib/event/event-consumer'
import type { EventConsumerHub } from '@/lib/event/event-consumer-hub'
import {
  EventConsumerHubImpl,
  EVENTS_GROUP_ID,
  runEventConsumerHub,
} from '@/lib/event/event-consumer-hub-impl'
import type { EventPublisher } from '@/lib/event/event-publisher'
import { EventPublisherKafkaImpl } from '@/lib/event/event-publisher-kafka-impl'
import { EventPublisherOutboxImpl } from '@/lib/event/event-publisher-outbox-impl'
import type { OutboxEntryProcessor } from '@/lib/event/outbox-entry-v1/outbox-entry-processor'
import {
  OutboxEntryProcessorImpl,
  runOutboxEntryProcessor,
} from '@/lib/event/outbox-entry-v1/outbox-entry-processor-impl'
import type { OutboxEntryRepository } from '@/lib/event/outbox-entry-v1/outbox-entry-repository'
import { OutboxEntryRepositorySQLImpl } from '@/lib/event/outbox-entry-v1/outbox-entry-repository-sql-impl'
import {
  createConsumer,
  createProducer,
  kafkaConnectionOptions,
  type StringConsumer,
  type StringProducer,
} from '@/lib/kafka/clients'
import { lazySingleton } from '@/lib/lazy-singleton'
import { caughtError, type Logger } from '@/lib/logging/logger'
import { createPinoLogger } from '@/lib/logging/logger-pino-impl'
import type { ActivityRepository } from '@/lib/midnight/ethereum-erc20-vault/activity-v1/activity-repository'
import { ActivityRepositorySQLImpl } from '@/lib/midnight/ethereum-erc20-vault/activity-v1/activity-repository-sql-impl'
import type { ActivityService } from '@/lib/midnight/ethereum-erc20-vault/activity-v1/activity-service'
import { ActivityServiceAdaptor } from '@/lib/midnight/ethereum-erc20-vault/activity-v1/activity-service-adaptor'
import { ActivityServiceImpl } from '@/lib/midnight/ethereum-erc20-vault/activity-v1/activity-service-impl'
import { DepositEventConsumer } from '@/lib/midnight/ethereum-erc20-vault/deposit-v1/deposit-event-consumer'
import { DepositCallBuilder } from '@/lib/midnight/ethereum-erc20-vault/deposit-v1/deposit-call-builder'
import { WithdrawCallBuilder } from '@/lib/midnight/ethereum-erc20-vault/withdraw-v1/withdraw-call-builder'
import type { DepositRepository } from '@/lib/midnight/ethereum-erc20-vault/deposit-v1/deposit-repository'
import { DepositRepositorySQLImpl } from '@/lib/midnight/ethereum-erc20-vault/deposit-v1/deposit-repository-sql-impl'
import type { DepositService } from '@/lib/midnight/ethereum-erc20-vault/deposit-v1/deposit-service'
import { DepositServiceAdaptor } from '@/lib/midnight/ethereum-erc20-vault/deposit-v1/deposit-service-adaptor'
import { DepositServiceImpl } from '@/lib/midnight/ethereum-erc20-vault/deposit-v1/deposit-service-impl'
import type { DepositStateController } from '@/lib/midnight/ethereum-erc20-vault/deposit-v1/deposit-state-controller'
import { DepositStateControllerImpl } from '@/lib/midnight/ethereum-erc20-vault/deposit-v1/deposit-state-controller-impl'
import type { DepositStateResolver } from '@/lib/midnight/ethereum-erc20-vault/deposit-v1/deposit-state-resolver'
import { DepositStateResolverImpl } from '@/lib/midnight/ethereum-erc20-vault/deposit-v1/deposit-state-resolver-impl'
import type { Erc20Reader } from '@/lib/midnight/ethereum-erc20-vault/erc20-reader'
import { Erc4626ReaderEthersImpl } from '@/lib/ethereum/erc4626-reader-ethers-impl'
import { Erc20ReaderEthersImpl } from '@/lib/midnight/ethereum-erc20-vault/erc20-reader-ethers-impl'
import { ApprovalCallBuilder } from '@/lib/midnight/ethereum-erc20-vault/approval-v1/approval-call-builder'
import { ApprovalEventConsumer } from '@/lib/midnight/ethereum-erc20-vault/approval-v1/approval-event-consumer'
import type { ApprovalRepository } from '@/lib/midnight/ethereum-erc20-vault/approval-v1/approval-repository'
import { ApprovalRepositorySQLImpl } from '@/lib/midnight/ethereum-erc20-vault/approval-v1/approval-repository-sql-impl'
import type { ApprovalService } from '@/lib/midnight/ethereum-erc20-vault/approval-v1/approval-service'
import { ApprovalServiceAdaptor } from '@/lib/midnight/ethereum-erc20-vault/approval-v1/approval-service-adaptor'
import { ApprovalServiceImpl } from '@/lib/midnight/ethereum-erc20-vault/approval-v1/approval-service-impl'
import type { ApprovalStateController } from '@/lib/midnight/ethereum-erc20-vault/approval-v1/approval-state-controller'
import { ApprovalStateControllerImpl } from '@/lib/midnight/ethereum-erc20-vault/approval-v1/approval-state-controller-impl'
import type { ApprovalStateResolver } from '@/lib/midnight/ethereum-erc20-vault/approval-v1/approval-state-resolver'
import { ApprovalStateResolverImpl } from '@/lib/midnight/ethereum-erc20-vault/approval-v1/approval-state-resolver-impl'
import { RedeemCallBuilder } from '@/lib/midnight/ethereum-erc20-vault/redeem-v1/redeem-call-builder'
import { RedeemEventConsumer } from '@/lib/midnight/ethereum-erc20-vault/redeem-v1/redeem-event-consumer'
import type { RedeemRepository } from '@/lib/midnight/ethereum-erc20-vault/redeem-v1/redeem-repository'
import { RedeemRepositorySQLImpl } from '@/lib/midnight/ethereum-erc20-vault/redeem-v1/redeem-repository-sql-impl'
import type { RedeemService } from '@/lib/midnight/ethereum-erc20-vault/redeem-v1/redeem-service'
import { RedeemServiceAdaptor } from '@/lib/midnight/ethereum-erc20-vault/redeem-v1/redeem-service-adaptor'
import { RedeemServiceImpl } from '@/lib/midnight/ethereum-erc20-vault/redeem-v1/redeem-service-impl'
import type { RedeemStateController } from '@/lib/midnight/ethereum-erc20-vault/redeem-v1/redeem-state-controller'
import { RedeemStateControllerImpl } from '@/lib/midnight/ethereum-erc20-vault/redeem-v1/redeem-state-controller-impl'
import type { RedeemStateResolver } from '@/lib/midnight/ethereum-erc20-vault/redeem-v1/redeem-state-resolver'
import { RedeemStateResolverImpl } from '@/lib/midnight/ethereum-erc20-vault/redeem-v1/redeem-state-resolver-impl'
import { SupplyCallBuilder } from '@/lib/midnight/ethereum-erc20-vault/supply-v1/supply-call-builder'
import { SupplyEventConsumer } from '@/lib/midnight/ethereum-erc20-vault/supply-v1/supply-event-consumer'
import type { SupplyRepository } from '@/lib/midnight/ethereum-erc20-vault/supply-v1/supply-repository'
import { SupplyRepositorySQLImpl } from '@/lib/midnight/ethereum-erc20-vault/supply-v1/supply-repository-sql-impl'
import type { SupplyService } from '@/lib/midnight/ethereum-erc20-vault/supply-v1/supply-service'
import { SupplyServiceAdaptor } from '@/lib/midnight/ethereum-erc20-vault/supply-v1/supply-service-adaptor'
import { SupplyServiceImpl } from '@/lib/midnight/ethereum-erc20-vault/supply-v1/supply-service-impl'
import type { SupplyStateController } from '@/lib/midnight/ethereum-erc20-vault/supply-v1/supply-state-controller'
import { SupplyStateControllerImpl } from '@/lib/midnight/ethereum-erc20-vault/supply-v1/supply-state-controller-impl'
import type { SupplyStateResolver } from '@/lib/midnight/ethereum-erc20-vault/supply-v1/supply-state-resolver'
import { SupplyStateResolverImpl } from '@/lib/midnight/ethereum-erc20-vault/supply-v1/supply-state-resolver-impl'
import { SwapCallBuilder } from '@/lib/midnight/ethereum-erc20-vault/swap-v1/swap-call-builder'
import { SwapEventConsumer } from '@/lib/midnight/ethereum-erc20-vault/swap-v1/swap-event-consumer'
import type { SwapRepository } from '@/lib/midnight/ethereum-erc20-vault/swap-v1/swap-repository'
import { SwapRepositorySQLImpl } from '@/lib/midnight/ethereum-erc20-vault/swap-v1/swap-repository-sql-impl'
import type { SwapService } from '@/lib/midnight/ethereum-erc20-vault/swap-v1/swap-service'
import { SwapServiceAdaptor } from '@/lib/midnight/ethereum-erc20-vault/swap-v1/swap-service-adaptor'
import { SwapServiceImpl } from '@/lib/midnight/ethereum-erc20-vault/swap-v1/swap-service-impl'
import type { SwapStateController } from '@/lib/midnight/ethereum-erc20-vault/swap-v1/swap-state-controller'
import { SwapStateControllerImpl } from '@/lib/midnight/ethereum-erc20-vault/swap-v1/swap-state-controller-impl'
import type { SwapStateResolver } from '@/lib/midnight/ethereum-erc20-vault/swap-v1/swap-state-resolver'
import { SwapStateResolverImpl } from '@/lib/midnight/ethereum-erc20-vault/swap-v1/swap-state-resolver-impl'
import { WithdrawEventConsumer } from '@/lib/midnight/ethereum-erc20-vault/withdraw-v1/withdraw-event-consumer'
import type { WithdrawRepository } from '@/lib/midnight/ethereum-erc20-vault/withdraw-v1/withdraw-repository'
import { WithdrawRepositorySQLImpl } from '@/lib/midnight/ethereum-erc20-vault/withdraw-v1/withdraw-repository-sql-impl'
import type { WithdrawService } from '@/lib/midnight/ethereum-erc20-vault/withdraw-v1/withdraw-service'
import { WithdrawServiceAdaptor } from '@/lib/midnight/ethereum-erc20-vault/withdraw-v1/withdraw-service-adaptor'
import { WithdrawServiceImpl } from '@/lib/midnight/ethereum-erc20-vault/withdraw-v1/withdraw-service-impl'
import type { WithdrawStateController } from '@/lib/midnight/ethereum-erc20-vault/withdraw-v1/withdraw-state-controller'
import { WithdrawStateControllerImpl } from '@/lib/midnight/ethereum-erc20-vault/withdraw-v1/withdraw-state-controller-impl'
import type { WithdrawStateResolver } from '@/lib/midnight/ethereum-erc20-vault/withdraw-v1/withdraw-state-resolver'
import { WithdrawStateResolverImpl } from '@/lib/midnight/ethereum-erc20-vault/withdraw-v1/withdraw-state-resolver-impl'
import { UniswapQuoterEthersImpl } from '@/lib/ethereum/uniswap-quoter-ethers-impl'
import { FlushEventConsumer } from '@/lib/midnight/ethereum-erc20-vault/flush-event-consumer'
import type { Flusher } from '@/lib/midnight/ethereum-erc20-vault/flusher'
import { FlusherImpl } from '@/lib/midnight/ethereum-erc20-vault/flusher-impl'
import type { ReadinessService } from '@/lib/midnight/ethereum-erc20-vault/readiness-v1/readiness-service'
import { ReadinessServiceAdaptor } from '@/lib/midnight/ethereum-erc20-vault/readiness-v1/readiness-service-adaptor'
import { ReadinessServiceImpl } from '@/lib/midnight/ethereum-erc20-vault/readiness-v1/readiness-service-impl'
import type { RespondOutcomeSource } from '@/lib/midnight/ethereum-erc20-vault/respond-outcome-source'
import { RespondOutcomeSourceEvmNodeImpl } from '@/lib/midnight/ethereum-erc20-vault/respond-outcome-source-evm-node-impl'
import { RespondOutcomeSourceMpcCacheImpl } from '@/lib/midnight/ethereum-erc20-vault/respond-outcome-source-mpc-cache-impl'
import {
  type SignetReaders,
  signetReaders,
} from '@/lib/midnight/ethereum-erc20-vault/signet-readers'
import type { SupportedTokenService } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token-service'
import { SupportedTokenServiceAdaptor } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token-service-adaptor'
import { SupportedTokenServiceImpl } from '@/lib/midnight/ethereum-erc20-vault/supported-token-v1/supported-token-service-impl'
import type { VaultAction } from '@/lib/midnight/ethereum-erc20-vault/vault-action'
import type { VaultCircuits } from '@/lib/midnight/ethereum-erc20-vault/vault-circuits'
import {
  permissionlessVaultPrivateState,
  PROOF_TIMEOUT_MS,
  VAULT_CALL_TTL_SECONDS,
  type VaultCallProviders,
} from '@/lib/midnight/ethereum-erc20-vault/vault-call'
import {
  compiledVaultContract,
  VaultCircuitsMidnightJsImpl,
} from '@/lib/midnight/ethereum-erc20-vault/vault-circuits-midnight-js-impl'
import type { VaultLedger } from '@/lib/midnight/ethereum-erc20-vault/vault-ledger'
import { VaultLedgerIndexerImpl } from '@/lib/midnight/ethereum-erc20-vault/vault-ledger-indexer-impl'
import { VaultRequestEventConsumer } from '@/lib/midnight/ethereum-erc20-vault/vault-request-v1/vault-request-event-consumer'
import type { VaultRequestRepository } from '@/lib/midnight/ethereum-erc20-vault/vault-request-v1/vault-request-repository'
import { VaultRequestRepositorySQLImpl } from '@/lib/midnight/ethereum-erc20-vault/vault-request-v1/vault-request-repository-sql-impl'
import type { VaultRequestStateController } from '@/lib/midnight/ethereum-erc20-vault/vault-request-v1/vault-request-state-controller'
import { VaultRequestStateControllerImpl } from '@/lib/midnight/ethereum-erc20-vault/vault-request-v1/vault-request-state-controller-impl'
import type { VaultRequestStateResolver } from '@/lib/midnight/ethereum-erc20-vault/vault-request-v1/vault-request-state-resolver'
import {
  type RespondOutcomeSources,
  VaultRequestStateResolverImpl,
} from '@/lib/midnight/ethereum-erc20-vault/vault-request-v1/vault-request-state-resolver-impl'
import { MidnightTransactionEventConsumer } from '@/lib/midnight/transaction-v1/transaction-event-consumer'
import type { MidnightTransactionLedger } from '@/lib/midnight/transaction-v1/transaction-ledger'
import { MidnightTransactionLedgerImpl } from '@/lib/midnight/transaction-v1/transaction-ledger-midnight-impl'
import type { MidnightTransactionRepository } from '@/lib/midnight/transaction-v1/transaction-repository'
import { MidnightTransactionRepositorySQLImpl } from '@/lib/midnight/transaction-v1/transaction-repository-sql-impl'
import type { MidnightTransactionStateController } from '@/lib/midnight/transaction-v1/transaction-state-controller'
import { MidnightTransactionStateControllerImpl } from '@/lib/midnight/transaction-v1/transaction-state-controller-impl'
import type { MidnightTransactionStateResolver } from '@/lib/midnight/transaction-v1/transaction-state-resolver'
import { MidnightTransactionStateResolverImpl } from '@/lib/midnight/transaction-v1/transaction-state-resolver-impl'
import type { SpotPriceService } from '@/lib/pricing/spot-price-service'
import { SpotPriceServiceAdaptor } from '@/lib/pricing/spot-price-service-adaptor'
import { SpotPriceServiceImpl } from '@/lib/pricing/spot-price-service-impl'
import type { SpotPriceSource } from '@/lib/pricing/spot-price-source'
import { SpotPriceSourceCoinGeckoImpl } from '@/lib/pricing/spot-price-source-coingecko-impl'
import { MemoryPrivateStateProvider } from '@/lib/midnight/memory-private-state-provider'
import {
  GENESIS_MINT_WALLET_SEED,
  type LocalMidnightFaucetService,
} from '@/lib/midnight/local-faucet-v1/local-midnight-faucet-service'
import { LocalMidnightFaucetServiceAdaptor } from '@/lib/midnight/local-faucet-v1/local-midnight-faucet-service-adaptor'
import { LocalMidnightFaucetServiceSeedImpl } from '@/lib/midnight/local-faucet-v1/local-midnight-faucet-service-seed-impl'
import type { RelayerWallet } from '@/lib/midnight/wallet/relayer-wallet'
import { registerNightForDust } from '@/lib/midnight/wallet/register-night-for-dust'
import { RelayerWalletSeedImpl } from '@/lib/midnight/wallet/relayer-wallet-seed-impl'
import { SYNC_BATCH_SIZES } from '@/lib/midnight/wallet/seed-wallet-facade'
import {
  openCachedWallet,
  type OpenWallet,
} from '@/lib/midnight/wallet/sync-cache/open-cached-wallet'
import { indexerWalletSyncChain } from '@/lib/midnight/wallet/sync-cache/wallet-sync-chain-indexer'
import type { WalletSyncStateRepository } from '@/lib/midnight/wallet/sync-cache/wallet-sync-state-repository'
import { WalletSyncStateRepositorySQLImpl } from '@/lib/midnight/wallet/sync-cache/wallet-sync-state-repository-sql-impl'
import type { WalletSyncStore } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'
import { WalletSyncStoreSQLImpl } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store-sql-impl'
import { sweep, type SweepTask } from '@/lib/sweep'

/**
 * Every long-lived component of the server, grouped as the packages under `src/lib` are. A
 * package is built by one function that receives only the packages built before it, so the
 * dependency direction between packages is fixed here and cannot form a cycle.
 */
export interface Backend {
  readonly config: ServerConfig
  readonly logging: LoggingBackend
  readonly db: DbBackend
  readonly kafka: KafkaBackend
  readonly event: EventBackend
  readonly ethereum: EthereumBackend
  readonly midnight: MidnightBackend
  readonly pricing: PricingBackend
  /**
   * Starts the long-running work of the process: the relayer wallet's sync, the consumers on the
   * hub, the hub's Kafka loop, the outbox relay and the sweep. It runs once per instance, a later
   * call sharing the first's promise, and resolves once the loops are running, before the wallet
   * has synced.
   */
  start(): Promise<void>
  /**
   * Ends every loop `start()` began, stops the relayer and faucet wallets, which write their sync
   * state through the pool one last time, and closes the Kafka consumer, the outbox listener's
   * connection and the Kafka producer, waiting up to `STOP_TIMEOUT_MS` for the resolve or flush
   * that was mid-run. The pool stays open for its owner to end after `stop()` resolves. A stopped
   * backend never starts again.
   */
  stop(): Promise<void>
}

/** The packages alone, which the lifecycle is built over. */
type BackendPackages = Omit<Backend, 'start' | 'stop'>

export interface LoggingBackend {
  /** The root logger, which every component writes through as a child naming it. */
  readonly logger: Logger
  /** The midnight-js SDK's own lines, tagged `component: 'midnight-js'`. */
  readonly midnightJsLoggerProvider: LoggerProvider
}

export interface DbBackend {
  readonly pool: Pool
  readonly database: NodePgDatabase
  readonly unitOfWork: UnitOfWork
}

export interface KafkaBackend {
  readonly createConsumer: (groupId: string) => StringConsumer
  /** The one producer of the process, connected on its first send and closed by `stop()`. */
  readonly producer: StringProducer
  readonly publisher: EventPublisher
}

export interface EventBackend {
  /** What the domain publishes through: the outbox, relayed to Kafka by the processor. */
  readonly publisher: EventPublisher
  readonly consumerHub: EventConsumerHub
  readonly outboxEntryV1: {
    readonly repository: OutboxEntryRepository
    readonly processor: OutboxEntryProcessor
  }
}

/** Market data for display: spot prices in USD, cached in the process in front of the public source. */
export interface PricingBackend {
  readonly spotPriceV1: {
    readonly source: SpotPriceSource
    readonly service: SpotPriceService
    readonly adaptor: SpotPriceServiceAdaptor
  }
}

export interface EthereumBackend {
  /** The RPC node on `EVM_RPC_URL`, with ethers' request cache off so every read is fresh. */
  readonly provider: JsonRpcProvider
  /** Free ETH for test accounts. The service exists on the local stack only, and the adaptor refuses everywhere else. */
  readonly localFaucetV1: {
    readonly service: LocalEthereumFaucetService | null
    readonly adaptor: LocalEthereumFaucetServiceAdaptor
  }
  readonly transactionV1: {
    readonly repository: EthereumTransactionRepository
    readonly stateController: EthereumTransactionStateController
    readonly ledger: EthereumTransactionLedger
    readonly stateResolver: EthereumTransactionStateResolver
    readonly eventConsumer: EthereumTransactionEventConsumer
  }
}

export interface MidnightBackend {
  /** The backend's own wallet, started once by the start-up, and its keys go into the relayer's calls. */
  readonly relayerWallet: RelayerWallet
  /** The indexer, as midnight-js reads contract state through it. */
  readonly publicDataProvider: PublicDataProvider
  /** Free NIGHT for any wallet. The service exists on the local stack only, and the adaptor refuses everywhere else. */
  readonly localFaucetV1: {
    readonly service: LocalMidnightFaucetService | null
    readonly adaptor: LocalMidnightFaucetServiceAdaptor
    /** Stops the faucet's wallet, and does nothing where there is no faucet. */
    readonly stop: () => Promise<void>
  }
  readonly walletSyncStateV1: {
    readonly repository: WalletSyncStateRepository
    readonly store: WalletSyncStore
  }
  readonly transactionV1: {
    readonly repository: MidnightTransactionRepository
    readonly stateController: MidnightTransactionStateController
    readonly ledger: MidnightTransactionLedger
    readonly stateResolver: MidnightTransactionStateResolver
    readonly eventConsumer: MidnightTransactionEventConsumer
  }
  readonly ethereumErc20Vault: {
    readonly circuits: VaultCircuits
    readonly ledger: VaultLedger
    readonly signetReaders: SignetReaders
    readonly respondOutcomeSources: RespondOutcomeSources
    /** Nudged by `flushEventConsumer` and by the sweep, and never by a vault request's resolver. */
    readonly flusher: Flusher
    readonly flushEventConsumer: FlushEventConsumer
    readonly vaultRequestV1: {
      readonly repository: VaultRequestRepository
      readonly stateController: VaultRequestStateController
      readonly stateResolver: VaultRequestStateResolver
      readonly eventConsumer: VaultRequestEventConsumer
    }
    readonly depositV1: {
      readonly repository: DepositRepository
      readonly stateController: DepositStateController
      readonly stateResolver: DepositStateResolver
      readonly eventConsumer: DepositEventConsumer
      readonly service: DepositService
      readonly adaptor: DepositServiceAdaptor
      /** The browser's side of a deposit call, over the backend's own providers. */
      readonly callBuilder: DepositCallBuilder
    }
    /** The caller's withdrawals: a vault coin burnt for an ERC20 transfer the vault account signs to a destination. */
    readonly withdrawV1: {
      readonly repository: WithdrawRepository
      readonly stateController: WithdrawStateController
      readonly stateResolver: WithdrawStateResolver
      readonly eventConsumer: WithdrawEventConsumer
      readonly service: WithdrawService
      readonly adaptor: WithdrawServiceAdaptor
      /** The browser's side of a withdraw call, over the backend's own providers. */
      readonly callBuilder: WithdrawCallBuilder
    }
    readonly swapV1: {
      readonly repository: SwapRepository
      readonly stateController: SwapStateController
      readonly stateResolver: SwapStateResolver
      readonly eventConsumer: SwapEventConsumer
      readonly service: SwapService
      readonly adaptor: SwapServiceAdaptor
      /** The browser's side of a swap call, over the backend's own providers. */
      readonly callBuilder: SwapCallBuilder
    }
    /** The caller's supplies: a vault coin of the stata underlying burnt for a deposit into Aave's static wrapper the vault account signs. */
    readonly supplyV1: {
      readonly repository: SupplyRepository
      readonly stateController: SupplyStateController
      readonly stateResolver: SupplyStateResolver
      readonly eventConsumer: SupplyEventConsumer
      readonly service: SupplyService
      readonly adaptor: SupplyServiceAdaptor
      /** The browser's side of a supply call, over the backend's own providers. */
      readonly callBuilder: SupplyCallBuilder
    }
    /** The caller's redeems: a vault coin of the wrapper's shares burnt for a redemption the vault account signs, paid out as the underlying. */
    readonly redeemV1: {
      readonly repository: RedeemRepository
      readonly stateController: RedeemStateController
      readonly stateResolver: RedeemStateResolver
      readonly eventConsumer: RedeemEventConsumer
      readonly service: RedeemService
      readonly adaptor: RedeemServiceAdaptor
      /** The browser's side of a redeem call, over the backend's own providers. */
      readonly callBuilder: RedeemCallBuilder
    }
    /** The deployer's approvals of the vault's spenders, the gate the swap's router spends under. */
    readonly approvalV1: {
      readonly repository: ApprovalRepository
      readonly stateController: ApprovalStateController
      readonly stateResolver: ApprovalStateResolver
      readonly eventConsumer: ApprovalEventConsumer
      readonly service: ApprovalService
      readonly adaptor: ApprovalServiceAdaptor
      /** The browser's side of an approval call, over the backend's own providers. */
      readonly callBuilder: ApprovalCallBuilder
    }
    /** The read model over the lifecycle tables: the database derives its rows, so it has no writer. */
    readonly activityV1: {
      readonly repository: ActivityRepository
      readonly service: ActivityService
      readonly adaptor: ActivityServiceAdaptor
    }
    /** Reads of the vault's allowlist and of what a caller's deposit account holds of it on Ethereum. */
    readonly supportedTokenV1: {
      readonly erc20Reader: Erc20Reader
      readonly service: SupportedTokenService
      readonly adaptor: SupportedTokenServiceAdaptor
    }
    /** Reads of whether the payers the backend can see hold what an action costs them. */
    readonly readinessV1: {
      readonly accountReader: EthereumAccountReader
      readonly service: ReadinessService
      readonly adaptor: ReadinessServiceAdaptor
    }
  }
}

/**
 * The one backend of this module graph. Next.js evaluates instrumentation and request code in
 * separate graphs, so each gets its own instance and only the instrumentation one consumes.
 */
export const getBackend: () => Promise<Backend> = lazySingleton(async () =>
  createBackend(await getServerConfig()),
)

/** Builds the packages in dependency order. Nothing here connects until first use. */
export function createBackend(config: ServerConfig): Backend {
  const logging = createLogging(config)
  const { logger } = logging
  const db = createDb(config, logger)
  const kafka = createKafka(config, logger)
  const event = createEvent(db, kafka, logger)
  const ethereum = createEthereum(db, event, config, logger)
  const midnight = createMidnight(
    db,
    event,
    ethereum,
    config,
    logging.midnightJsLoggerProvider,
    logger,
  )
  const pricing = createPricing(ethereum, logger)
  const packages: BackendPackages = {
    config,
    logging,
    db,
    kafka,
    event,
    ethereum,
    midnight,
    pricing,
  }
  return { ...packages, ...createLifecycle(packages) }
}

function createLogging(config: ServerConfig): LoggingBackend {
  const logger = createPinoLogger(config.serverOnly.logging)
  return { logger, midnightJsLoggerProvider: logger.midnightJsLoggerProvider() }
}

function createPricing(ethereum: EthereumBackend, logger: Logger): PricingBackend {
  const source = new SpotPriceSourceCoinGeckoImpl()
  const service = new SpotPriceServiceImpl(
    source,
    new Erc4626ReaderEthersImpl(ethereum.provider),
    logger.child({ component: 'SpotPriceServiceImpl' }),
  )
  return {
    spotPriceV1: {
      source,
      service,
      adaptor: new SpotPriceServiceAdaptor(
        service,
        logger.child({ component: 'SpotPriceServiceAdaptor' }),
      ),
    },
  }
}

/** The sweep's period, which bounds how long a lost event or an expiry goes unnoticed. */
const SWEEP_INTERVAL_MS = 30_000
/** How long a stop waits for a resolve or flush mid-run before it leaves the run to finish detached. */
const STOP_TIMEOUT_MS = 30_000

/** One abort ends every loop, so a stop cannot leave one running. */
function createLifecycle(backend: BackendPackages): Pick<Backend, 'start' | 'stop'> {
  const { config, logging, db, kafka, event, ethereum, midnight } = backend
  const { logger } = logging
  const lifecycleLogger = logger.child({ component: 'Backend' })
  const stopping = new AbortController()
  let loops: Promise<void>[] = []
  const start = lazySingleton(async () => {
    startRelayerWallet(midnight.relayerWallet, lifecycleLogger)
    const consumers: EventConsumer[] = [
      midnight.transactionV1.eventConsumer,
      ethereum.transactionV1.eventConsumer,
      midnight.ethereumErc20Vault.vaultRequestV1.eventConsumer,
      midnight.ethereumErc20Vault.depositV1.eventConsumer,
      midnight.ethereumErc20Vault.withdrawV1.eventConsumer,
      midnight.ethereumErc20Vault.swapV1.eventConsumer,
      midnight.ethereumErc20Vault.supplyV1.eventConsumer,
      midnight.ethereumErc20Vault.redeemV1.eventConsumer,
      midnight.ethereumErc20Vault.approvalV1.eventConsumer,
      midnight.ethereumErc20Vault.flushEventConsumer,
    ]
    for (const consumer of consumers) event.consumerHub.registerConsumer(consumer)
    const { signal } = stopping
    loops = [
      runEventConsumerHub(
        event.consumerHub,
        () => kafka.createConsumer(EVENTS_GROUP_ID),
        signal,
        logger.child({ component: 'runEventConsumerHub' }),
      ),
      runOutboxEntryProcessor(
        event.outboxEntryV1.processor,
        db.pool,
        signal,
        logger.child({ component: 'runOutboxEntryProcessor' }),
      ),
      sweep(
        sweepTasks(ethereum, midnight),
        SWEEP_INTERVAL_MS,
        signal,
        logger.child({ component: 'sweep' }),
      ),
    ]
    lifecycleLogger.info('backend started', {
      networkId: config.client.midnightNetwork.networkId,
      chainId: config.client.ethereum.chainId,
      logLevel: config.serverOnly.logging.level,
      logFormat: config.serverOnly.logging.format,
      count: consumers.length,
      intervalMs: SWEEP_INTERVAL_MS,
    })
  })
  const stop = async (): Promise<void> => {
    stopping.abort()
    await endWithin(Promise.all(loops), STOP_TIMEOUT_MS, lifecycleLogger)
    try {
      await midnight.relayerWallet.stop()
    } catch (error: unknown) {
      lifecycleLogger.error('stopping the relayer wallet failed', { err: caughtError(error) })
    }
    try {
      await midnight.localFaucetV1.stop()
    } catch (error: unknown) {
      lifecycleLogger.error('stopping the faucet wallet failed', { err: caughtError(error) })
    }
    try {
      await kafka.producer.close()
    } catch (error: unknown) {
      lifecycleLogger.error('closing the Kafka producer failed', { err: caughtError(error) })
    }
    lifecycleLogger.info('backend stopped')
  }
  return { start, stop }
}

/** Every resolver's sweep, then the flusher, so a request a sweep moved into a flush state is flushed at once. */
function sweepTasks(ethereum: EthereumBackend, midnight: MidnightBackend): SweepTask[] {
  const { vaultRequestV1, depositV1, withdrawV1, swapV1, supplyV1, redeemV1, approvalV1, flusher } =
    midnight.ethereumErc20Vault
  return [
    {
      name: 'Midnight transactions',
      run: () => midnight.transactionV1.stateResolver.resolvePending(),
    },
    {
      name: 'Ethereum transactions',
      run: () => ethereum.transactionV1.stateResolver.resolvePending(),
    },
    { name: 'vault requests', run: () => vaultRequestV1.stateResolver.resolvePending() },
    { name: 'deposits', run: () => depositV1.stateResolver.resolvePending() },
    { name: 'withdrawals', run: () => withdrawV1.stateResolver.resolvePending() },
    { name: 'swaps', run: () => swapV1.stateResolver.resolvePending() },
    { name: 'supplies', run: () => supplyV1.stateResolver.resolvePending() },
    { name: 'redeems', run: () => redeemV1.stateResolver.resolvePending() },
    { name: 'approvals', run: () => approvalV1.stateResolver.resolvePending() },
    // The flusher coalesces and logs its own failures, and a flush that proves runs for minutes,
    // so the pass fires it and moves on.
    {
      name: 'flush',
      run: async () => {
        void flusher.flush()
      },
    },
  ]
}

/** Resolves when the work ends, or logs and resolves once the bound passes, holding no timer past either. */
async function endWithin(work: Promise<unknown>, ms: number, logger: Logger): Promise<void> {
  const timer = new AbortController()
  const expired = delayUnlessAborted(ms, timer.signal).then(() => !timer.signal.aborted)
  const ended = work.then(() => false)
  if (await Promise.race([ended, expired])) {
    logger.error('loops still running at the stop timeout', { durationMs: ms })
  }
  timer.abort()
}

/**
 * Begins the wallet's sync at once, since a sync can take minutes. The backend starts without
 * waiting, and a resolver that reaches the wallet before the sync ends waits on it.
 */
function startRelayerWallet(relayerWallet: RelayerWallet, logger: Logger): void {
  const started = Date.now()
  relayerWallet.start().then(
    () => {
      logger.info('relayer wallet synced', { durationMs: Date.now() - started })
    },
    (error: unknown) => {
      logger.error('relayer wallet failed to start, the next relayer transaction retries', {
        durationMs: Date.now() - started,
        err: caughtError(error),
      })
    },
  )
}

function createDb(config: ServerConfig, logger: Logger): DbBackend {
  const pool = createDatabasePool(config.serverOnly.dbConnectionString)
  const database = createDatabase(pool)
  return {
    pool,
    database,
    unitOfWork: new UnitOfWork(database, logger.child({ component: 'UnitOfWork' })),
  }
}

function createKafka(config: ServerConfig, logger: Logger): KafkaBackend {
  const options = kafkaConnectionOptions(config.serverOnly.kafka.brokers)
  const producer = createProducer(options)
  return {
    createConsumer: (groupId) => createConsumer(options, groupId),
    producer,
    publisher: new EventPublisherKafkaImpl(
      producer,
      logger.child({ component: 'EventPublisherKafkaImpl' }),
    ),
  }
}

function createEvent(db: DbBackend, kafka: KafkaBackend, logger: Logger): EventBackend {
  const repository = new OutboxEntryRepositorySQLImpl(db.database)
  return {
    publisher: new EventPublisherOutboxImpl(
      repository,
      logger.child({ component: 'EventPublisherOutboxImpl' }),
    ),
    consumerHub: new EventConsumerHubImpl(logger.child({ component: 'EventConsumerHubImpl' })),
    outboxEntryV1: {
      repository,
      processor: new OutboxEntryProcessorImpl(
        repository,
        kafka.publisher,
        db.unitOfWork,
        logger.child({ component: 'OutboxEntryProcessorImpl' }),
      ),
    },
  }
}

function createEthereum(
  db: DbBackend,
  event: EventBackend,
  config: ServerConfig,
  logger: Logger,
): EthereumBackend {
  const repository = new EthereumTransactionRepositorySQLImpl(db.database)
  const stateController = new EthereumTransactionStateControllerImpl(
    repository,
    event.publisher,
    logger.child({ component: 'EthereumTransactionStateControllerImpl' }),
  )
  // The ledger decides a consumed nonce by a receipt read, which a cached earlier null would spoil.
  const provider = new JsonRpcProvider(config.client.ethereum.rpcURL, undefined, {
    cacheTimeout: -1,
  })
  const ledger = new EthereumTransactionLedgerEthersImpl(
    provider,
    logger.child({ component: 'EthereumTransactionLedgerEthersImpl' }),
  )
  const stateResolver = new EthereumTransactionStateResolverImpl(
    repository,
    stateController,
    ledger,
    db.unitOfWork,
    logger.child({ component: 'EthereumTransactionStateResolverImpl' }),
  )
  const localEthereumFaucetService = isLocalEnvironment(config.client)
    ? new LocalEthereumFaucetServiceAnvilImpl(provider)
    : null
  return {
    provider,
    localFaucetV1: {
      service: localEthereumFaucetService,
      adaptor: new LocalEthereumFaucetServiceAdaptor(
        localEthereumFaucetService,
        logger.child({ component: 'LocalEthereumFaucetServiceAdaptor' }),
      ),
    },
    transactionV1: {
      repository,
      stateController,
      ledger,
      stateResolver,
      eventConsumer: new EthereumTransactionEventConsumer(
        stateResolver,
        logger.child({ component: 'EthereumTransactionEventConsumer' }),
      ),
    },
  }
}

function createMidnight(
  db: DbBackend,
  event: EventBackend,
  ethereum: EthereumBackend,
  config: ServerConfig,
  midnightJsLoggerProvider: LoggerProvider,
  logger: Logger,
): MidnightBackend {
  const { midnightNetwork } = config.client
  const walletSyncStateRepository = new WalletSyncStateRepositorySQLImpl(db.database)
  const walletSyncStore = new WalletSyncStoreSQLImpl(walletSyncStateRepository)
  const walletSyncChain = indexerWalletSyncChain(midnightNetwork.indexerURL)
  const openWalletFor =
    (component: string): OpenWallet =>
    (keys, onProgress, signal) =>
      openCachedWallet({
        keys,
        config: midnightNetwork,
        syncBatchSize: SYNC_BATCH_SIZES.server,
        store: walletSyncStore,
        chain: walletSyncChain,
        logger: logger.child({ component }),
        onProgress,
        signal,
      })
  const relayerWallet = processRelayerWallet(
    () =>
      new RelayerWalletSeedImpl(
        midnightNetwork,
        config.serverOnly.midnightRelayer.seed,
        openWalletFor('RelayerWalletSeedImpl'),
        registerNightForDust,
        logger.child({ component: 'RelayerWalletSeedImpl' }),
      ),
  )
  const publicDataProvider = indexerPublicDataProvider({
    queryURL: midnightNetwork.indexerURL,
    subscriptionURL: midnightNetwork.indexerWsURL,
  })
  // The registry discovers every contract's key bundle under the root and binds a call to its
  // bundle by verifier key, so one prover serves every vault and cross-contract calls.
  const proofProvider = lazySingleton(async () =>
    httpClientProofProvider({
      url: midnightNetwork.proofServerURL,
      zkConfigProvider: await nodeZkConfigRegistry(config.serverOnly.midnightProver.zkAssetsRoot),
      timeout: PROOF_TIMEOUT_MS,
    }),
  )
  const transactionV1 = createMidnightTransactionV1(
    db,
    event,
    config,
    relayerWallet,
    proofProvider,
    logger,
  )
  const localMidnightFaucetService = isLocalEnvironment(config.client)
    ? new LocalMidnightFaucetServiceSeedImpl(
        midnightNetwork,
        GENESIS_MINT_WALLET_SEED,
        openWalletFor('LocalMidnightFaucetServiceSeedImpl'),
        logger.child({ component: 'LocalMidnightFaucetServiceSeedImpl' }),
      )
    : null
  return {
    relayerWallet,
    publicDataProvider,
    localFaucetV1: {
      service: localMidnightFaucetService,
      adaptor: new LocalMidnightFaucetServiceAdaptor(
        localMidnightFaucetService,
        logger.child({ component: 'LocalMidnightFaucetServiceAdaptor' }),
      ),
      stop: () => localMidnightFaucetService?.stop() ?? Promise.resolve(),
    },
    walletSyncStateV1: {
      repository: walletSyncStateRepository,
      store: walletSyncStore,
    },
    transactionV1,
    ethereumErc20Vault: createMidnightEthereumErc20Vault(
      db,
      event,
      ethereum,
      config,
      publicDataProvider,
      proofProvider,
      relayerWallet,
      transactionV1,
      midnightJsLoggerProvider,
      logger,
    ),
  }
}

/**
 * One relayer wallet per server process, since each module graph builds its own backend and a
 * wallet syncs the whole chain. Instrumentation's graph builds it first, so another graph may only
 * call methods that exchange plain values (`dustBalance()`), never pass it its own SDK objects.
 */
function processRelayerWallet(create: () => RelayerWallet): RelayerWallet {
  globalThis.relayerWalletOfProcess ??= create()
  return globalThis.relayerWalletOfProcess
}

declare global {
  var relayerWalletOfProcess: RelayerWallet | undefined
}

function createMidnightTransactionV1(
  db: DbBackend,
  event: EventBackend,
  config: ServerConfig,
  relayerWallet: RelayerWallet,
  proofProvider: () => Promise<ProofProvider>,
  logger: Logger,
): MidnightBackend['transactionV1'] {
  const { midnightNetwork } = config.client
  const repository = new MidnightTransactionRepositorySQLImpl(db.database)
  const stateController = new MidnightTransactionStateControllerImpl(
    repository,
    event.publisher,
    logger.child({ component: 'MidnightTransactionStateControllerImpl' }),
  )
  const ledger = new MidnightTransactionLedgerImpl(
    proofProvider,
    midnightNetwork.indexerURL,
    midnightNetwork.nodeURL,
    logger.child({ component: 'MidnightTransactionLedgerImpl' }),
  )
  const stateResolver = new MidnightTransactionStateResolverImpl(
    repository,
    stateController,
    ledger,
    relayerWallet,
    db.unitOfWork,
    logger.child({ component: 'MidnightTransactionStateResolverImpl' }),
  )
  return {
    repository,
    stateController,
    ledger,
    stateResolver,
    eventConsumer: new MidnightTransactionEventConsumer(
      stateResolver,
      logger.child({ component: 'MidnightTransactionEventConsumer' }),
    ),
  }
}

/** The vault's own bundle under the zk-assets root, as `yarn zk-assets` lays it out. */
const VAULT_ZK_ASSETS_DIRECTORY = 'ethereum-erc20-vault'

function createMidnightEthereumErc20Vault(
  db: DbBackend,
  event: EventBackend,
  ethereum: EthereumBackend,
  config: ServerConfig,
  publicDataProvider: PublicDataProvider,
  proofProvider: () => Promise<ProofProvider>,
  relayerWallet: RelayerWallet,
  transactionV1: MidnightBackend['transactionV1'],
  midnightJsLoggerProvider: LoggerProvider,
  logger: Logger,
): MidnightBackend['ethereumErc20Vault'] {
  const { midnightNetwork, midnightSignet } = config.client
  const vaultAddress = config.client.midnightEthereumErc20Vault.contractAddress
  const assetsPath = resolve(
    config.serverOnly.midnightProver.zkAssetsRoot,
    VAULT_ZK_ASSETS_DIRECTORY,
  )
  const zkConfigProvider = new NodeZkConfigProvider<VaultCircuitId>(assetsPath)
  const compiledContract = compiledVaultContract(assetsPath)
  const callProviders: VaultCallProviders = {
    publicDataProvider,
    zkConfigProvider,
    compiledContract,
    vaultAddress,
    config: { networkId: midnightNetwork.networkId, ttlSeconds: VAULT_CALL_TTL_SECONDS },
  }
  const circuits = new VaultCircuitsMidnightJsImpl(
    callProviders,
    relayerWallet.publicKeys(),
    logger.child({ component: 'VaultCircuitsMidnightJsImpl' }),
  )
  const depositCallBuilder = new DepositCallBuilder(callProviders, proofProvider)
  const withdrawCallBuilder = new WithdrawCallBuilder(callProviders, proofProvider)
  const supplyCallBuilder = new SupplyCallBuilder(callProviders, proofProvider)
  const redeemCallBuilder = new RedeemCallBuilder(callProviders, proofProvider)
  const swapCallBuilder = new SwapCallBuilder(callProviders, proofProvider)
  const approvalCallBuilder = new ApprovalCallBuilder(callProviders, proofProvider)
  const ledger = new VaultLedgerIndexerImpl(publicDataProvider, vaultAddress)
  const readers = signetReaders({
    vaultAddress,
    responderAddress: midnightSignet.responderContractAddress,
    publicDataProvider,
    indexerURL: midnightNetwork.indexerURL,
  })
  const respondOutcomeSources = createRespondOutcomeSources(ethereum, config, readers, logger)
  const vaultRequestV1 = createMidnightEthereumErc20VaultRequestV1(
    db,
    event,
    ethereum,
    transactionV1,
    { circuits, ledger, signetReaders: readers, respondOutcomeSources },
    logger,
  )
  const providers = createVaultProviders(
    callProviders,
    proofProvider,
    relayerWallet,
    midnightJsLoggerProvider,
  )
  const flusher = new FlusherImpl(
    async () => flushPending(await providers(), compiledContract, vaultAddress),
    () => vaultRequestV1.stateResolver.resolveWaitingFlushes(),
    logger.child({ component: 'FlusherImpl' }),
  )
  return {
    circuits,
    ledger,
    signetReaders: readers,
    respondOutcomeSources,
    flusher,
    flushEventConsumer: new FlushEventConsumer(
      flusher,
      logger.child({ component: 'FlushEventConsumer' }),
    ),
    vaultRequestV1,
    depositV1: createMidnightEthereumErc20VaultDepositV1(
      db,
      event,
      ethereum,
      config,
      transactionV1,
      vaultRequestV1,
      { ledger },
      depositCallBuilder,
      logger,
    ),
    withdrawV1: createMidnightEthereumErc20VaultWithdrawV1(
      db,
      event,
      config,
      transactionV1,
      vaultRequestV1,
      { ledger },
      withdrawCallBuilder,
      logger,
    ),
    swapV1: createMidnightEthereumErc20VaultSwapV1(
      db,
      event,
      ethereum,
      config,
      transactionV1,
      vaultRequestV1,
      { ledger },
      swapCallBuilder,
      logger,
    ),
    supplyV1: createMidnightEthereumErc20VaultSupplyV1(
      db,
      event,
      ethereum,
      config,
      transactionV1,
      vaultRequestV1,
      { ledger },
      supplyCallBuilder,
      logger,
    ),
    redeemV1: createMidnightEthereumErc20VaultRedeemV1(
      db,
      event,
      config,
      transactionV1,
      vaultRequestV1,
      { ledger },
      redeemCallBuilder,
      logger,
    ),
    approvalV1: createMidnightEthereumErc20VaultApprovalV1(
      db,
      event,
      ethereum,
      config,
      transactionV1,
      vaultRequestV1,
      { ledger },
      approvalCallBuilder,
      logger,
    ),
    activityV1: createMidnightEthereumErc20VaultActivityV1(db, config, logger),
    supportedTokenV1: createMidnightEthereumErc20VaultSupportedTokenV1(
      ethereum,
      config,
      ledger,
      transactionV1.ledger,
      logger,
    ),
    readinessV1: createMidnightEthereumErc20VaultReadinessV1(
      ethereum,
      config,
      ledger,
      relayerWallet,
      logger,
    ),
  }
}

function createMidnightEthereumErc20VaultReadinessV1(
  ethereum: EthereumBackend,
  config: ServerConfig,
  ledger: VaultLedger,
  relayerWallet: RelayerWallet,
  logger: Logger,
): MidnightBackend['ethereumErc20Vault']['readinessV1'] {
  const accountReader = new EthereumAccountReaderEthersImpl(ethereum.provider)
  const service = new ReadinessServiceImpl(
    ledger,
    accountReader,
    relayerWallet,
    config.client.midnightSignet,
    config.client.midnightEthereumErc20Vault,
  )
  return {
    accountReader,
    service,
    adaptor: new ReadinessServiceAdaptor(
      service,
      config.client.midnightNetwork.networkId,
      logger.child({ component: 'ReadinessServiceAdaptor' }),
    ),
  }
}

function createMidnightEthereumErc20VaultWithdrawV1(
  db: DbBackend,
  event: EventBackend,
  config: ServerConfig,
  transactionV1: MidnightBackend['transactionV1'],
  vaultRequestV1: MidnightBackend['ethereumErc20Vault']['vaultRequestV1'],
  vault: Pick<MidnightBackend['ethereumErc20Vault'], 'ledger'>,
  callBuilder: WithdrawCallBuilder,
  logger: Logger,
): MidnightBackend['ethereumErc20Vault']['withdrawV1'] {
  const repository = new WithdrawRepositorySQLImpl(db.database)
  const stateController = new WithdrawStateControllerImpl(
    repository,
    event.publisher,
    transactionV1.stateController,
    vaultRequestV1.stateController,
    logger.child({ component: 'WithdrawStateControllerImpl' }),
  )
  const stateResolver = new WithdrawStateResolverImpl(
    repository,
    stateController,
    transactionV1.repository,
    vaultRequestV1.repository,
    vault.ledger,
    db.unitOfWork,
    logger.child({ component: 'WithdrawStateResolverImpl' }),
  )
  const service = new WithdrawServiceImpl(
    repository,
    stateController,
    vaultRequestV1.repository,
    db.unitOfWork,
    config.client.midnightSignet,
    config.client.midnightEthereumErc20Vault,
  )
  return {
    repository,
    stateController,
    stateResolver,
    eventConsumer: new WithdrawEventConsumer(
      stateResolver,
      logger.child({ component: 'WithdrawEventConsumer' }),
    ),
    service,
    adaptor: new WithdrawServiceAdaptor(
      service,
      config.client.midnightNetwork.networkId,
      logger.child({ component: 'WithdrawServiceAdaptor' }),
    ),
    callBuilder,
  }
}

function createMidnightEthereumErc20VaultSupplyV1(
  db: DbBackend,
  event: EventBackend,
  ethereum: EthereumBackend,
  config: ServerConfig,
  transactionV1: MidnightBackend['transactionV1'],
  vaultRequestV1: MidnightBackend['ethereumErc20Vault']['vaultRequestV1'],
  vault: Pick<MidnightBackend['ethereumErc20Vault'], 'ledger'>,
  callBuilder: SupplyCallBuilder,
  logger: Logger,
): MidnightBackend['ethereumErc20Vault']['supplyV1'] {
  const repository = new SupplyRepositorySQLImpl(db.database)
  const stateController = new SupplyStateControllerImpl(
    repository,
    event.publisher,
    transactionV1.stateController,
    vaultRequestV1.stateController,
    logger.child({ component: 'SupplyStateControllerImpl' }),
  )
  const stateResolver = new SupplyStateResolverImpl(
    repository,
    stateController,
    transactionV1.repository,
    vaultRequestV1.repository,
    vault.ledger,
    db.unitOfWork,
    logger.child({ component: 'SupplyStateResolverImpl' }),
  )
  const service = new SupplyServiceImpl(
    repository,
    stateController,
    vaultRequestV1.repository,
    vault.ledger,
    new Erc20ReaderEthersImpl(ethereum.provider),
    db.unitOfWork,
    config.client.midnightSignet,
    config.client.midnightEthereumErc20Vault,
  )
  return {
    repository,
    stateController,
    stateResolver,
    eventConsumer: new SupplyEventConsumer(
      stateResolver,
      logger.child({ component: 'SupplyEventConsumer' }),
    ),
    service,
    adaptor: new SupplyServiceAdaptor(
      service,
      config.client.midnightNetwork.networkId,
      logger.child({ component: 'SupplyServiceAdaptor' }),
    ),
    callBuilder,
  }
}

function createMidnightEthereumErc20VaultRedeemV1(
  db: DbBackend,
  event: EventBackend,
  config: ServerConfig,
  transactionV1: MidnightBackend['transactionV1'],
  vaultRequestV1: MidnightBackend['ethereumErc20Vault']['vaultRequestV1'],
  vault: Pick<MidnightBackend['ethereumErc20Vault'], 'ledger'>,
  callBuilder: RedeemCallBuilder,
  logger: Logger,
): MidnightBackend['ethereumErc20Vault']['redeemV1'] {
  const repository = new RedeemRepositorySQLImpl(db.database)
  const stateController = new RedeemStateControllerImpl(
    repository,
    event.publisher,
    transactionV1.stateController,
    vaultRequestV1.stateController,
    logger.child({ component: 'RedeemStateControllerImpl' }),
  )
  const stateResolver = new RedeemStateResolverImpl(
    repository,
    stateController,
    transactionV1.repository,
    vaultRequestV1.repository,
    vault.ledger,
    db.unitOfWork,
    logger.child({ component: 'RedeemStateResolverImpl' }),
  )
  const service = new RedeemServiceImpl(
    repository,
    stateController,
    vaultRequestV1.repository,
    vault.ledger,
    db.unitOfWork,
    config.client.midnightSignet,
    config.client.midnightEthereumErc20Vault,
  )
  return {
    repository,
    stateController,
    stateResolver,
    eventConsumer: new RedeemEventConsumer(
      stateResolver,
      logger.child({ component: 'RedeemEventConsumer' }),
    ),
    service,
    adaptor: new RedeemServiceAdaptor(
      service,
      config.client.midnightNetwork.networkId,
      logger.child({ component: 'RedeemServiceAdaptor' }),
    ),
    callBuilder,
  }
}

function createMidnightEthereumErc20VaultSwapV1(
  db: DbBackend,
  event: EventBackend,
  ethereum: EthereumBackend,
  config: ServerConfig,
  transactionV1: MidnightBackend['transactionV1'],
  vaultRequestV1: MidnightBackend['ethereumErc20Vault']['vaultRequestV1'],
  vault: Pick<MidnightBackend['ethereumErc20Vault'], 'ledger'>,
  callBuilder: SwapCallBuilder,
  logger: Logger,
): MidnightBackend['ethereumErc20Vault']['swapV1'] {
  const repository = new SwapRepositorySQLImpl(db.database)
  const stateController = new SwapStateControllerImpl(
    repository,
    event.publisher,
    transactionV1.stateController,
    vaultRequestV1.stateController,
    logger.child({ component: 'SwapStateControllerImpl' }),
  )
  const stateResolver = new SwapStateResolverImpl(
    repository,
    stateController,
    transactionV1.repository,
    vaultRequestV1.repository,
    vault.ledger,
    db.unitOfWork,
    logger.child({ component: 'SwapStateResolverImpl' }),
  )
  const service = new SwapServiceImpl(
    repository,
    stateController,
    vaultRequestV1.repository,
    new UniswapQuoterEthersImpl(ethereum.provider, config.client.ethereum.uniswapQuoterAddress),
    db.unitOfWork,
    config.client.midnightSignet,
    config.client.midnightEthereumErc20Vault,
  )
  return {
    repository,
    stateController,
    stateResolver,
    eventConsumer: new SwapEventConsumer(
      stateResolver,
      logger.child({ component: 'SwapEventConsumer' }),
    ),
    service,
    adaptor: new SwapServiceAdaptor(
      service,
      config.client.midnightNetwork.networkId,
      logger.child({ component: 'SwapServiceAdaptor' }),
    ),
    callBuilder,
  }
}

function createMidnightEthereumErc20VaultApprovalV1(
  db: DbBackend,
  event: EventBackend,
  ethereum: EthereumBackend,
  config: ServerConfig,
  transactionV1: MidnightBackend['transactionV1'],
  vaultRequestV1: MidnightBackend['ethereumErc20Vault']['vaultRequestV1'],
  vault: Pick<MidnightBackend['ethereumErc20Vault'], 'ledger'>,
  callBuilder: ApprovalCallBuilder,
  logger: Logger,
): MidnightBackend['ethereumErc20Vault']['approvalV1'] {
  const repository = new ApprovalRepositorySQLImpl(db.database)
  const stateController = new ApprovalStateControllerImpl(
    repository,
    event.publisher,
    transactionV1.stateController,
    vaultRequestV1.stateController,
    logger.child({ component: 'ApprovalStateControllerImpl' }),
  )
  const stateResolver = new ApprovalStateResolverImpl(
    repository,
    stateController,
    transactionV1.repository,
    vaultRequestV1.repository,
    vault.ledger,
    db.unitOfWork,
    logger.child({ component: 'ApprovalStateResolverImpl' }),
  )
  const service = new ApprovalServiceImpl(
    repository,
    stateController,
    vaultRequestV1.repository,
    vault.ledger,
    new Erc20ReaderEthersImpl(ethereum.provider),
    db.unitOfWork,
    config.client.midnightSignet,
    config.client.midnightEthereumErc20Vault,
  )
  return {
    repository,
    stateController,
    stateResolver,
    eventConsumer: new ApprovalEventConsumer(
      stateResolver,
      logger.child({ component: 'ApprovalEventConsumer' }),
    ),
    service,
    adaptor: new ApprovalServiceAdaptor(
      service,
      config.client.midnightNetwork.networkId,
      logger.child({ component: 'ApprovalServiceAdaptor' }),
    ),
    callBuilder,
  }
}

function createMidnightEthereumErc20VaultSupportedTokenV1(
  ethereum: EthereumBackend,
  config: ServerConfig,
  vaultLedger: VaultLedger,
  transactionLedger: MidnightTransactionLedger,
  logger: Logger,
): MidnightBackend['ethereumErc20Vault']['supportedTokenV1'] {
  const erc20Reader = new Erc20ReaderEthersImpl(ethereum.provider)
  const service = new SupportedTokenServiceImpl(
    vaultLedger,
    transactionLedger,
    erc20Reader,
    config.client.midnightSignet,
    config.client.midnightEthereumErc20Vault,
  )
  return {
    erc20Reader,
    service,
    adaptor: new SupportedTokenServiceAdaptor(
      service,
      config.client.midnightNetwork.networkId,
      logger.child({ component: 'SupportedTokenServiceAdaptor' }),
    ),
  }
}

function createMidnightEthereumErc20VaultActivityV1(
  db: DbBackend,
  config: ServerConfig,
  logger: Logger,
): MidnightBackend['ethereumErc20Vault']['activityV1'] {
  const repository = new ActivityRepositorySQLImpl(db.database)
  const service = new ActivityServiceImpl(repository)
  return {
    repository,
    service,
    adaptor: new ActivityServiceAdaptor(
      service,
      config.client.midnightNetwork.networkId,
      logger.child({ component: 'ActivityServiceAdaptor' }),
    ),
  }
}

/**
 * The relayer's full provider set for the vault, assembled on first use: the wallet slots resolve
 * once the relayer wallet has synced, and the proof provider once its key registry has loaded.
 */
function createVaultProviders(
  callProviders: VaultCallProviders,
  proofProvider: () => Promise<ProofProvider>,
  relayerWallet: RelayerWallet,
  loggerProvider: LoggerProvider,
): () => Promise<VaultProviders> {
  return lazySingleton(async (): Promise<VaultProviders> => {
    const privateStateProvider = await MemoryPrivateStateProvider.holding(
      callProviders.vaultAddress,
      VAULT_PRIVATE_STATE_ID,
      permissionlessVaultPrivateState(),
    )
    const wallet = await relayerWallet.provider()
    return {
      privateStateProvider,
      publicDataProvider: callProviders.publicDataProvider,
      zkConfigProvider: callProviders.zkConfigProvider,
      proofProvider: await proofProvider(),
      walletProvider: wallet,
      midnightProvider: wallet,
      config: callProviders.config,
      loggerProvider,
    }
  })
}

/** One source per action over that action's reader, of the kind `RESPOND_OUTPUT_SOURCE` names. */
function createRespondOutcomeSources(
  ethereum: EthereumBackend,
  config: ServerConfig,
  readers: SignetReaders,
  logger: Logger,
): RespondOutcomeSources {
  const respondOutput = config.serverOnly.midnightRespondOutput
  const source = (action: VaultAction): RespondOutcomeSource => {
    switch (respondOutput.source) {
      case 'evm-node':
        return new RespondOutcomeSourceEvmNodeImpl(
          readers[action],
          ethereum.provider,
          logger.child({ component: 'RespondOutcomeSourceEvmNodeImpl' }),
        )
      case 'mpc-cache':
        return new RespondOutcomeSourceMpcCacheImpl(
          readers[action],
          new MpcOutputCacheReader({
            cacheUrl: respondOutput.mpcOutputCacheURL,
            networkId: config.client.midnightNetwork.networkId,
            signerContractAddress: config.client.midnightSignet.signerContractAddress,
          }),
        )
      default: {
        const unhandled: never = respondOutput
        throw new Error(`Unhandled source ${JSON.stringify(unhandled)}`)
      }
    }
  }
  return {
    deposit: source('deposit'),
    withdraw: source('withdraw'),
    swap: source('swap'),
    supply: source('supply'),
    redeem: source('redeem'),
    approve: source('approve'),
  }
}

function createMidnightEthereumErc20VaultRequestV1(
  db: DbBackend,
  event: EventBackend,
  ethereum: EthereumBackend,
  transactionV1: MidnightBackend['transactionV1'],
  vault: Pick<
    MidnightBackend['ethereumErc20Vault'],
    'circuits' | 'ledger' | 'signetReaders' | 'respondOutcomeSources'
  >,
  logger: Logger,
): MidnightBackend['ethereumErc20Vault']['vaultRequestV1'] {
  const repository = new VaultRequestRepositorySQLImpl(db.database)
  const stateController = new VaultRequestStateControllerImpl(
    repository,
    event.publisher,
    transactionV1.repository,
    transactionV1.stateController,
    ethereum.transactionV1.repository,
    ethereum.transactionV1.stateController,
    logger.child({ component: 'VaultRequestStateControllerImpl' }),
  )
  const stateResolver = new VaultRequestStateResolverImpl(
    repository,
    stateController,
    vault.ledger,
    vault.circuits,
    vault.signetReaders,
    vault.respondOutcomeSources,
    transactionV1.repository,
    ethereum.transactionV1.repository,
    db.unitOfWork,
    logger.child({ component: 'VaultRequestStateResolverImpl' }),
  )
  return {
    repository,
    stateController,
    stateResolver,
    eventConsumer: new VaultRequestEventConsumer(
      stateResolver,
      logger.child({ component: 'VaultRequestEventConsumer' }),
    ),
  }
}

function createMidnightEthereumErc20VaultDepositV1(
  db: DbBackend,
  event: EventBackend,
  ethereum: EthereumBackend,
  config: ServerConfig,
  transactionV1: MidnightBackend['transactionV1'],
  vaultRequestV1: MidnightBackend['ethereumErc20Vault']['vaultRequestV1'],
  vault: Pick<MidnightBackend['ethereumErc20Vault'], 'ledger'>,
  callBuilder: DepositCallBuilder,
  logger: Logger,
): MidnightBackend['ethereumErc20Vault']['depositV1'] {
  const repository = new DepositRepositorySQLImpl(db.database)
  const stateController = new DepositStateControllerImpl(
    repository,
    event.publisher,
    transactionV1.stateController,
    vaultRequestV1.stateController,
    logger.child({ component: 'DepositStateControllerImpl' }),
  )
  const stateResolver = new DepositStateResolverImpl(
    repository,
    stateController,
    transactionV1.repository,
    vaultRequestV1.repository,
    vault.ledger,
    db.unitOfWork,
    logger.child({ component: 'DepositStateResolverImpl' }),
  )
  const service = new DepositServiceImpl(
    repository,
    stateController,
    vaultRequestV1.repository,
    ethereum.provider,
    db.unitOfWork,
    config.client.midnightSignet,
    config.client.midnightEthereumErc20Vault,
    config.client.midnightNetwork,
  )
  return {
    repository,
    stateController,
    stateResolver,
    eventConsumer: new DepositEventConsumer(
      stateResolver,
      logger.child({ component: 'DepositEventConsumer' }),
    ),
    service,
    adaptor: new DepositServiceAdaptor(
      service,
      config.client.midnightNetwork.networkId,
      logger.child({ component: 'DepositServiceAdaptor' }),
    ),
    callBuilder,
  }
}

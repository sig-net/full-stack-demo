import 'server-only'

import type { MidnightProvider, WalletProvider } from '@midnight-ntwrk/midnight-js/types'
import type { MidnightNetworkConfig } from '@/lib/config/midnight-network-config'
import { caughtError, type Logger } from '@/lib/logging/logger'
import { messageOf } from '@/lib/message-of'
import type { registerNightForDust } from '@/lib/midnight/wallet/register-night-for-dust'
import type { RelayerWallet } from '@/lib/midnight/wallet/relayer-wallet'
import {
  type AccountKeys,
  createWalletAndMidnightProvider,
  deriveAccountKeys,
  finalizeUnboundTransaction,
  totalDust,
} from '@/lib/midnight/wallet/seed-wallet-facade'
import type {
  OpenedCachedWallet,
  OpenWallet,
} from '@/lib/midnight/wallet/sync-cache/open-cached-wallet'
import type { WalletPublicKeys } from '@/lib/midnight/wallet/wallet'
import { WalletStart } from '@/lib/midnight/wallet/wallet-start'
import {
  formatSyncPosition,
  type WalletSyncProgress,
} from '@/lib/midnight/wallet/wallet-sync-progress'

/** The relayer over a seed-derived wallet facade, the same facade the browser's seed wallet runs on. */
export class RelayerWalletSeedImpl implements RelayerWallet {
  private readonly keys: AccountKeys
  private readonly open: OpenWallet
  private readonly registerNight: typeof registerNightForDust
  private readonly logger: Logger
  private readonly walletStart: WalletStart<StartedWallet>
  /** Set once the first sync completes and kept from then on. */
  private synced: StartedWallet | undefined
  /** The reason the last start failed, cleared by a start that completes. */
  private startFailure: string | undefined
  /** The running sync's latest report, cleared when a start fails. */
  private progress: WalletSyncProgress | undefined

  constructor(
    config: MidnightNetworkConfig,
    seed: string,
    open: OpenWallet,
    registerNight: typeof registerNightForDust,
    logger: Logger,
  ) {
    this.keys = deriveAccountKeys(seed, config.networkId)
    this.open = open
    this.registerNight = registerNight
    this.logger = logger
    this.walletStart = new WalletStart({
      open: (signal) => this.sync(signal),
      stop: (wallet) => wallet.opened.stop(),
      stoppedReason: 'The relayer wallet was stopped',
      onStarted: (wallet) => {
        this.synced = wallet
        this.startFailure = undefined
        void this.registerUnregisteredNight(wallet.opened)
      },
      onFailed: (error) => {
        this.startFailure = messageOf(error)
        this.progress = undefined
      },
    })
  }

  async start(): Promise<void> {
    await this.walletStart.started()
  }

  publicKeys(): WalletPublicKeys {
    return {
      coinPublicKey: this.keys.shieldedSecretKeys.coinPublicKey,
      encryptionPublicKey: this.keys.shieldedSecretKeys.encryptionPublicKey,
    }
  }

  unshieldedAddress(): string {
    return this.keys.unshieldedKeystore.getBech32Address().toString()
  }

  async dustBalance(): Promise<bigint> {
    if (this.synced === undefined) {
      const failure = this.startFailure
      const progress = this.progress
      // The failure is recorded by the start's `onFailed` and reported by the next call.
      this.walletStart.started().catch(() => undefined)
      throw new Error(
        failure !== undefined
          ? `The relayer wallet failed to start and is retrying: ${failure}`
          : progress === undefined
            ? 'The relayer wallet is still synchronising.'
            : `The relayer wallet is still synchronising: shielded ${formatSyncPosition(progress.shielded)}, unshielded ${formatSyncPosition(progress.unshielded)}, DUST ${formatSyncPosition(progress.dust)}.`,
      )
    }
    // The relayer holds one coin, which every flush, send and attestation spends in turn.
    return totalDust((await this.synced.opened.facade.waitForSyncedState()).dust)
  }

  async finalize(unboundTx: string): Promise<string> {
    return finalizeUnboundTransaction((await this.requireStarted()).provider, unboundTx)
  }

  /** The start in progress, refused when nothing started the wallet, so a finalise never starts a sync of its own. */
  private requireStarted(): Promise<StartedWallet> {
    const started = this.walletStart.current()
    if (started === undefined) {
      throw new Error('The relayer wallet was not started: start the backend first')
    }
    return started
  }

  async provider(): Promise<WalletProvider & MidnightProvider> {
    return (await this.walletStart.started()).provider
  }

  async stop(): Promise<void> {
    this.synced = undefined
    this.startFailure = undefined
    this.progress = undefined
    await this.walletStart.stop()
  }

  /** Registers the NIGHT the synced wallet holds unregistered for DUST generation, logging the outcome. */
  private async registerUnregisteredNight(opened: OpenedCachedWallet): Promise<void> {
    const started = Date.now()
    try {
      const state = await opened.facade.waitForSyncedState()
      const registered = await this.registerNight(opened.facade, this.keys, state)
      if (registered > 0n) {
        this.logger.info('relayer night registered for dust', {
          nightStar: registered,
          durationMs: Date.now() - started,
        })
      }
    } catch (error) {
      this.logger.error('registering the relayer night for dust failed, the next start retries', {
        durationMs: Date.now() - started,
        err: caughtError(error),
      })
    }
  }

  private async sync(signal: AbortSignal): Promise<StartedWallet> {
    let loggedAt: number | undefined
    const opened = await this.open(
      this.keys,
      (progress) => {
        if (signal.aborted) return
        this.progress = progress
        const now = Date.now()
        if (loggedAt !== undefined && now - loggedAt < SYNC_LOG_INTERVAL_MS) return
        loggedAt = now
        this.logger.info('relayer wallet syncing', {
          shieldedApplied: progress.shielded.applied,
          shieldedHead: progress.shielded.head,
          unshieldedApplied: progress.unshielded.applied,
          unshieldedHead: progress.unshielded.head,
          dustApplied: progress.dust.applied,
          dustHead: progress.dust.head,
        })
      },
      signal,
    )
    return { opened, provider: createWalletAndMidnightProvider(opened.facade, this.keys) }
  }
}

/** The facade reports many updates a second while it syncs, so the progress line is written at most this often. */
const SYNC_LOG_INTERVAL_MS = 10_000

interface StartedWallet {
  readonly opened: OpenedCachedWallet
  readonly provider: WalletProvider & MidnightProvider
}

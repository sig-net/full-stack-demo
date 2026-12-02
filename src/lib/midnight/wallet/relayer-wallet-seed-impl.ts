import 'server-only'

import type { MidnightProvider, WalletProvider } from '@midnight-ntwrk/midnight-js/types'
import type { MidnightNetworkConfig } from '@/lib/config/midnight-network-config'
import type { Logger } from '@/lib/logging/logger'
import { messageOf } from '@/lib/message-of'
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
import {
  formatSyncPosition,
  type WalletSyncProgress,
} from '@/lib/midnight/wallet/wallet-sync-progress'

/** The relayer over a seed-derived wallet facade, the same facade the browser's seed wallet runs on. */
export class RelayerWalletSeedImpl implements RelayerWallet {
  private readonly keys: AccountKeys
  private readonly open: OpenWallet
  private readonly logger: Logger
  private starting: Promise<StartedWallet> | undefined
  /** Aborts the start in `starting` until it completes. */
  private abortStart: AbortController | undefined
  /** The last `stop()`, which a later start waits for so the stopped wallet's last write lands first. */
  private stopping: Promise<void> | undefined
  /** Set once the first sync completes and kept from then on. */
  private synced: StartedWallet | undefined
  /** The reason the last start failed, cleared by a start that completes. */
  private startFailure: string | undefined
  /** The running sync's latest report, cleared when a start fails. */
  private progress: WalletSyncProgress | undefined

  constructor(config: MidnightNetworkConfig, seed: string, open: OpenWallet, logger: Logger) {
    this.keys = deriveAccountKeys(seed, config.networkId)
    this.open = open
    this.logger = logger
  }

  async start(): Promise<void> {
    await this.started()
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
      // The failure is recorded by `started()` and reported by the next call.
      this.started().catch(() => undefined)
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
    if (this.starting === undefined) {
      throw new Error('The relayer wallet was not started: start the backend first')
    }
    return this.starting
  }

  async provider(): Promise<WalletProvider & MidnightProvider> {
    return (await this.started()).provider
  }

  async stop(): Promise<void> {
    const starting = this.starting
    if (starting === undefined) return
    this.abortStart?.abort(new Error('The relayer wallet was stopped'))
    this.starting = undefined
    this.abortStart = undefined
    this.synced = undefined
    this.startFailure = undefined
    this.progress = undefined
    this.stopping = (async () => {
      let wallet: StartedWallet
      try {
        wallet = await starting
      } catch {
        // An aborted open has stopped its wallet itself.
        return
      }
      await wallet.opened.stop()
    })()
    await this.stopping
  }

  private started(): Promise<StartedWallet> {
    if (this.starting !== undefined) return this.starting
    const abortStart = new AbortController()
    const starting = this.sync(abortStart.signal).then(
      (wallet) => {
        if (this.starting === starting) {
          this.synced = wallet
          this.abortStart = undefined
          this.startFailure = undefined
        }
        return wallet
      },
      (error: unknown) => {
        if (this.starting === starting) {
          this.starting = undefined
          this.abortStart = undefined
          this.startFailure = messageOf(error)
          this.progress = undefined
        }
        throw error
      },
    )
    this.starting = starting
    this.abortStart = abortStart
    return starting
  }

  private async sync(signal: AbortSignal): Promise<StartedWallet> {
    // A failed stop was the stopping caller's to report.
    if (this.stopping !== undefined) await this.stopping.catch(() => undefined)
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

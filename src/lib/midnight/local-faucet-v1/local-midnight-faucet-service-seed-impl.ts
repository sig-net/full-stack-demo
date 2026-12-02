import 'server-only'

import type { MidnightNetworkConfig } from '@/lib/config/midnight-network-config'
import {
  type FundNightArgs,
  type LocalMidnightFaucetService,
  NIGHT_FAUCET_AMOUNT,
} from '@/lib/midnight/local-faucet-v1/local-midnight-faucet-service'
import type { NightFunding } from '@/lib/midnight/local-faucet-v1/night-funding'
import type { Logger } from '@/lib/logging/logger'
import { registerNightForDust } from '@/lib/midnight/wallet/register-night-for-dust'
import { type AccountKeys, deriveAccountKeys } from '@/lib/midnight/wallet/seed-wallet-facade'
import type {
  OpenedCachedWallet,
  OpenWallet,
} from '@/lib/midnight/wallet/sync-cache/open-cached-wallet'
import { transferNight } from '@/lib/midnight/wallet/transfer-night'

/**
 * The faucet over the funding wallet's seed, its wallet opened on the first funding and kept
 * until {@link LocalMidnightFaucetServiceSeedImpl.stop}. Fundings run one at a time: two
 * transfers built from one state would reserve the same coins.
 */
export class LocalMidnightFaucetServiceSeedImpl implements LocalMidnightFaucetService {
  private readonly config: MidnightNetworkConfig
  private readonly keys: AccountKeys
  private readonly open: OpenWallet
  private readonly logger: Logger
  private starting: Promise<OpenedCachedWallet> | undefined
  /** Aborts the open in `starting` until it completes. */
  private abortStart: AbortController | undefined
  private queue: Promise<unknown> = Promise.resolve()

  constructor(config: MidnightNetworkConfig, seed: string, open: OpenWallet, logger: Logger) {
    this.config = config
    this.keys = deriveAccountKeys(seed, config.networkId)
    this.open = open
    this.logger = logger
  }

  fundNight(args: FundNightArgs): Promise<NightFunding> {
    const funding = this.queue.then(() => this.transfer(args))
    this.queue = funding.catch(() => undefined)
    return funding
  }

  private async transfer({
    unshieldedAddress,
    amount = NIGHT_FAUCET_AMOUNT,
  }: FundNightArgs): Promise<NightFunding> {
    const started = Date.now()
    const { facade } = await this.started()
    const state = await facade.waitForSyncedState()
    if (state.dust.balance(new Date()) < FUNDER_DUST_MINIMUM) {
      await registerNightForDust(facade, this.keys, state)
      this.logger.info('funder night registered for dust')
    }
    const transactionId = await transferNight(
      facade,
      this.keys,
      this.config.networkId,
      unshieldedAddress,
      amount,
    )
    this.logger.info('night funded', { txId: transactionId, durationMs: Date.now() - started })
    return { unshieldedAddress, amount, transactionId }
  }

  /**
   * Aborts an open in progress or stops the opened wallet, which saves its sync state one last
   * time, and forgets it so that a later funding opens the wallet again. Resolves at once when
   * no funding opened the wallet, and never rejects because an aborted open did.
   */
  async stop(): Promise<void> {
    const starting = this.starting
    if (starting === undefined) return
    this.abortStart?.abort(new Error('The faucet wallet was stopped'))
    this.starting = undefined
    this.abortStart = undefined
    let opened: OpenedCachedWallet
    try {
      opened = await starting
    } catch {
      // An aborted open has stopped its wallet itself.
      return
    }
    await opened.stop()
  }

  private started(): Promise<OpenedCachedWallet> {
    if (this.starting !== undefined) return this.starting
    const abortStart = new AbortController()
    const starting = this.open(this.keys, () => undefined, abortStart.signal).then(
      (opened) => {
        if (this.starting === starting) this.abortStart = undefined
        return opened
      },
      (error: unknown) => {
        if (this.starting === starting) {
          this.starting = undefined
          this.abortStart = undefined
        }
        throw error
      },
    )
    this.starting = starting
    this.abortStart = abortStart
    return starting
  }
}

/** One DUST in SPECK: a transfer's fee is a twentieth of it, so the funder registers NIGHT only once short. */
const FUNDER_DUST_MINIMUM = 1_000_000_000_000_000n

import { caughtError, type Logger } from '@/lib/logging/logger'
import { storeFailureOf } from '@/lib/midnight/wallet/sync-cache/store-failure'
import {
  sealWalletSyncEnvelope,
  type WalletSyncFields,
  type WalletSyncRefusal,
  type WalletSyncSnapshots,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-envelope'
import {
  snapshotFacts,
  unshieldedInconsistencies,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-snapshot-facts'
import type {
  WalletSyncKey,
  WalletSyncStore,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'

/**
 * Keeps one running wallet's saved sync state current: every {@link WALLET_SYNC_WRITE_INTERVAL_MS}
 * it captures the wallet and stores the snapshots when they differ from the last ones written,
 * never stores snapshots whose facts cannot be read, and logs a failed capture or write without
 * interrupting the wallet.
 */
export class WalletSyncWriter {
  private readonly store: WalletSyncStore
  private readonly key: WalletSyncKey
  private readonly header: Omit<WalletSyncFields, 'savedAt' | 'snapshots'>
  private readonly capture: () => Promise<WalletSyncSnapshots>
  private readonly logger: Logger
  private lastWritten: WalletSyncSnapshots | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private queue: Promise<boolean> | undefined
  private cancelled = false

  /**
   * @param header - Everything the envelope carries besides the snapshots and their time.
   * @param capture - Serialises the running wallet.
   * @param lastWritten - The snapshots already stored, which are not rewritten unchanged.
   */
  constructor(
    store: WalletSyncStore,
    key: WalletSyncKey,
    header: Omit<WalletSyncFields, 'savedAt' | 'snapshots'>,
    capture: () => Promise<WalletSyncSnapshots>,
    logger: Logger,
    lastWritten?: WalletSyncSnapshots,
  ) {
    this.store = store
    this.key = key
    this.header = header
    this.capture = capture
    this.logger = logger
    this.lastWritten = lastWritten
  }

  /** Starts writing on the interval, on a timer that never keeps a Node process alive. */
  start(): void {
    if (this.timer !== undefined || this.cancelled) return
    const timer = setInterval(() => {
      if (this.queue === undefined) void this.flush(false)
    }, WALLET_SYNC_WRITE_INTERVAL_MS)
    // A Node timer has `unref`, a page's timer is a number.
    if (typeof timer === 'object' && 'unref' in timer) timer.unref()
    this.timer = timer
  }

  /**
   * Captures and writes the wallet now, after any write in progress.
   *
   * @param force - Whether to write even when the snapshots equal the last ones written.
   * @returns Whether a state was written, false after a logged failure.
   */
  async flush(force: boolean): Promise<boolean> {
    const write = (this.queue ?? Promise.resolve(false)).then(() => this.write(force))
    this.queue = write
    try {
      return await write
    } finally {
      if (this.queue === write) this.queue = undefined
    }
  }

  /** Stops the interval, then writes the wallet one last time if it changed. */
  async stop(): Promise<void> {
    clearInterval(this.timer)
    this.timer = undefined
    await this.flush(false)
  }

  /** Stops the interval for good and waits for a write in progress: every later flush, start and stop writes nothing. */
  async cancel(): Promise<void> {
    this.cancelled = true
    clearInterval(this.timer)
    this.timer = undefined
    await this.queue
  }

  /**
   * Captures the wallet, again after a turn of the event loop while the unshielded snapshot and
   * the history disagree.
   *
   * @returns The snapshots, the refusal of a capture whose facts cannot be read, or undefined when
   *   every capture disagreed.
   */
  private async captureConsistent(): Promise<WalletSyncSnapshots | WalletSyncRefusal | undefined> {
    for (let attempt = 0; attempt < WALLET_SYNC_CAPTURE_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 0))
      const snapshots = await this.capture()
      const facts = snapshotFacts(snapshots)
      if ('rejection' in facts) return facts
      if (unshieldedInconsistencies(facts, this.header.addresses.unshielded).length === 0) {
        return snapshots
      }
    }
    return undefined
  }

  private async write(force: boolean): Promise<boolean> {
    if (this.cancelled) return false
    try {
      const captured = await this.captureConsistent()
      if (captured === undefined) {
        this.logger.warn('wallet sync state not written: snapshots disagree', {
          networkId: this.header.networkId,
          count: WALLET_SYNC_CAPTURE_ATTEMPTS,
        })
        return false
      }
      if ('rejection' in captured) {
        this.logger.warn('wallet sync state not written', {
          networkId: this.header.networkId,
          err: new Error(captured.detail),
        })
        return false
      }
      if (!force && this.lastWritten !== undefined && sameSnapshots(captured, this.lastWritten)) {
        return false
      }
      const envelope = await sealWalletSyncEnvelope({
        ...this.header,
        savedAt: new Date().toISOString(),
        snapshots: captured,
      })
      try {
        await this.store.write(this.key, JSON.stringify(envelope))
      } catch (caught) {
        this.logger.warn('wallet sync state write failed', {
          networkId: this.header.networkId,
          err: storeFailureOf(caught),
        })
        return false
      }
      this.lastWritten = captured
      return true
    } catch (caught) {
      this.logger.warn('wallet sync state write failed', {
        networkId: this.header.networkId,
        err: caughtError(caught),
      })
      return false
    }
  }
}

/** How often a {@link WalletSyncWriter} captures its wallet, in milliseconds. */
export const WALLET_SYNC_WRITE_INTERVAL_MS = 10_000

/** How many captures a {@link WalletSyncWriter} makes while the unshielded snapshot and the history disagree before it skips the write. */
export const WALLET_SYNC_CAPTURE_ATTEMPTS = 3

function sameSnapshots(a: WalletSyncSnapshots, b: WalletSyncSnapshots): boolean {
  return (
    a.shielded === b.shielded &&
    a.unshielded === b.unshielded &&
    a.dust === b.dust &&
    a.transactionHistory === b.transactionHistory &&
    a.transactionLifecycle === b.transactionLifecycle
  )
}

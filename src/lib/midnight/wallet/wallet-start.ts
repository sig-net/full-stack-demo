/**
 * The start of one wallet: shared by every caller while it runs, abortable until it completes, and
 * waiting for the last {@link WalletStart.stop} before it opens, so the stopped wallet's last write
 * lands first.
 */
export class WalletStart<Started> {
  private readonly options: WalletStartOptions<Started>
  private starting: Promise<Started> | undefined
  /** Aborts the start in `starting` until it completes. */
  private abortStart: AbortController | undefined
  /** The last `stop()`, awaited only when there is one so that a first start opens synchronously. */
  private stopping: Promise<void> | undefined

  constructor(options: WalletStartOptions<Started>) {
    this.options = options
  }

  /** The start in progress or completed, or a new one: a start that fails is forgotten, so the next call starts again. */
  started(): Promise<Started> {
    if (this.starting !== undefined) return this.starting
    const abortStart = new AbortController()
    const { signal } = abortStart
    const starting = (async () => {
      // A failed stop was the stopping caller's to report.
      if (this.stopping !== undefined) await this.stopping.catch(() => undefined)
      signal.throwIfAborted()
      return this.options.open(signal)
    })().then(
      (started) => {
        if (this.starting === starting) {
          this.abortStart = undefined
          this.options.onStarted?.(started)
        }
        return started
      },
      (error: unknown) => {
        if (this.starting === starting) {
          this.starting = undefined
          this.abortStart = undefined
          this.options.onFailed?.(error)
        }
        throw error
      },
    )
    this.starting = starting
    this.abortStart = abortStart
    return starting
  }

  /** The start in progress or completed, without starting one. */
  current(): Promise<Started> | undefined {
    return this.starting
  }

  /**
   * Aborts a start in progress or stops what a completed one produced, and forgets it. Resolves at
   * once when nothing was started, and never rejects because an aborted start did.
   */
  async stop(): Promise<void> {
    const starting = this.starting
    if (starting === undefined) return
    this.abortStart?.abort(new Error(this.options.stoppedReason))
    this.starting = undefined
    this.abortStart = undefined
    this.stopping = (async () => {
      let started: Started
      try {
        started = await starting
      } catch {
        // An aborted open has stopped its wallet itself.
        return
      }
      await this.options.stop(started)
    })()
    await this.stopping
  }
}

/** What a {@link WalletStart} opens and stops, and what it reports of the current start. */
export interface WalletStartOptions<Started> {
  /** Opens the wallet, giving up with the signal's reason when it aborts. */
  readonly open: (signal: AbortSignal) => Promise<Started>
  readonly stop: (started: Started) => Promise<void>
  /** The message of the error a start in progress is aborted with. */
  readonly stoppedReason: string
  readonly onStarted?: (started: Started) => void
  readonly onFailed?: (error: unknown) => void
}

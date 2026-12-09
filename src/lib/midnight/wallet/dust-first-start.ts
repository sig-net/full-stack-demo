/**
 * `shielded` with its `start` held until `dust` completes its first sync pass, because the page
 * applies every wallet's sync on one thread and a shielded replay alongside starves the DUST pass.
 *
 * @param dust - Resolves to the facade's DUST wallet once the facade has built it.
 * @returns A view of `shielded` whose `stop` also cancels a held start.
 */
export function startAfterDustFirstPass<W extends GatedWallet>(
  shielded: W,
  dust: Promise<DustProgressSource>,
): W {
  let cancel: (() => void) | undefined
  let stopped = false
  const dustFirstPass = (): Promise<boolean> =>
    dust.then(
      (wallet) =>
        new Promise<boolean>((resolve) => {
          let settled = false
          let subscription: { unsubscribe(): void } | undefined
          const settle = (passed: boolean): void => {
            if (settled) return
            settled = true
            resolve(passed)
            subscription?.unsubscribe()
          }
          cancel = () => settle(false)
          if (stopped) return settle(false)
          subscription = wallet.state.subscribe({
            next: (state) => {
              if (state.progress.isStrictlyComplete()) settle(true)
            },
            error: () => settle(false),
            complete: () => settle(false),
          })
          // A state that completes the pass on subscribing settles before the subscription exists.
          if (settled) subscription.unsubscribe()
        }),
    )
  return new Proxy(shielded, {
    get(target, property) {
      if (property === 'start') {
        return async (...args: Parameters<W['start']>): Promise<void> => {
          if ((await dustFirstPass()) && !stopped) await target.start(...args)
        }
      }
      if (property === 'stop') {
        return (): Promise<void> => {
          stopped = true
          cancel?.()
          return target.stop()
        }
      }
      // The SDK's wallets keep private fields, so their methods must run against the wallet itself.
      const value: unknown = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/** The part of a wallet {@link startAfterDustFirstPass} holds back. */
export interface GatedWallet {
  start(...args: never[]): Promise<void>
  stop(): Promise<void>
}

/** The part of the DUST wallet {@link startAfterDustFirstPass} watches. */
export interface DustProgressSource {
  readonly state: {
    subscribe(observer: {
      next(state: { readonly progress: { isStrictlyComplete(): boolean } }): void
      error(error: unknown): void
      complete(): void
    }): { unsubscribe(): void }
  }
}

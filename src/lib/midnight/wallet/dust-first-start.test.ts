import { describe, expect, test, vi } from 'vitest'

import {
  type DustProgressSource,
  type GatedWallet,
  startAfterDustFirstPass,
} from '@/lib/midnight/wallet/dust-first-start'

describe('startAfterDustFirstPass', () => {
  test('holds the start until the DUST wallet completes its first pass', async () => {
    const dust = fakeDust(false)
    const shielded = fakeShielded()
    const gated = startAfterDustFirstPass(shielded, Promise.resolve(dust))

    const started = gated.start('keys')
    await settle()
    expect(shielded.start).not.toHaveBeenCalled()

    dust.emit(false)
    await settle()
    expect(shielded.start).not.toHaveBeenCalled()

    dust.emit(true)
    await started
    expect(shielded.start).toHaveBeenCalledWith('keys')
    expect(dust.subscribers()).toBe(0)
  })

  test('starts at once when the DUST wallet is already synced', async () => {
    const dust = fakeDust(true)
    const shielded = fakeShielded()

    await startAfterDustFirstPass(shielded, Promise.resolve(dust)).start('keys')

    expect(shielded.start).toHaveBeenCalledWith('keys')
    expect(dust.subscribers()).toBe(0)
  })

  test('a stop cancels a held start', async () => {
    const dust = fakeDust(false)
    const shielded = fakeShielded()
    const gated = startAfterDustFirstPass(shielded, Promise.resolve(dust))

    const started = gated.start('keys')
    await settle()
    await gated.stop()
    await started
    dust.emit(true)
    await settle()

    expect(shielded.start).not.toHaveBeenCalled()
    expect(shielded.stop).toHaveBeenCalledOnce()
    expect(dust.subscribers()).toBe(0)
  })

  test('a DUST state that ends before the pass leaves the wallet unstarted', async () => {
    const dust = fakeDust(false)
    const shielded = fakeShielded()
    const gated = startAfterDustFirstPass(shielded, Promise.resolve(dust))

    const started = gated.start('keys')
    await settle()
    dust.end()
    await started

    expect(shielded.start).not.toHaveBeenCalled()
  })

  test('passes every other member through to the wallet', () => {
    const shielded = fakeShielded()
    const gated = startAfterDustFirstPass(shielded, Promise.resolve(fakeDust(false)))

    expect(gated.address()).toBe('shielded-address')
  })
})

function fakeShielded() {
  // A private field throws when a method runs against the proxy instead of the wallet.
  class Wallet implements GatedWallet {
    readonly #address = 'shielded-address'
    start = vi.fn(async (_keys: string): Promise<void> => {})
    stop = vi.fn(async (): Promise<void> => {})
    address(): string {
      return this.#address
    }
  }
  return new Wallet()
}

function fakeDust(initiallySynced: boolean) {
  type Observer = Parameters<DustProgressSource['state']['subscribe']>[0]
  const observers = new Set<Observer>()
  const stateOf = (synced: boolean) => ({ progress: { isStrictlyComplete: () => synced } })
  const source: DustProgressSource = {
    state: {
      subscribe(observer) {
        observers.add(observer)
        observer.next(stateOf(initiallySynced))
        return { unsubscribe: () => observers.delete(observer) }
      },
    },
  }
  return {
    ...source,
    emit: (synced: boolean) => [...observers].forEach((o) => o.next(stateOf(synced))),
    end: () => [...observers].forEach((o) => o.complete()),
    subscribers: () => observers.size,
  }
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

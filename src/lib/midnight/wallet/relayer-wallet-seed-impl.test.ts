import type { DustWalletTypes } from '@midnightntwrk/wallet-sdk-dust-wallet'
import type { FacadeState, WalletFacade } from '@midnightntwrk/wallet-sdk-facade'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { MIDNIGHT_NETWORK_DEFAULTS } from '@/lib/config/midnight-network-config'
import { RelayerWalletSeedImpl } from '@/lib/midnight/wallet/relayer-wallet-seed-impl'
import type {
  OpenedCachedWallet,
  OpenWallet,
} from '@/lib/midnight/wallet/sync-cache/open-cached-wallet'
import type { WalletSyncProgress } from '@/lib/midnight/wallet/wallet-sync-progress'
import { mock } from '@/lib/testing/mock'
import { RecordingLogger } from '@/lib/testing/recording-logger'

const SEED = `${'00'.repeat(31)}01`
/** One spendable coin and one a transaction in flight spends, both counted. */
const DUST = 7n
const coin = (generatedNow: bigint): DustWalletTypes.DustFullInfo =>
  mock<DustWalletTypes.DustFullInfo>('DustFullInfo', { generatedNow })

const syncedWallet = (): OpenedCachedWallet => ({
  facade: mock<WalletFacade>('WalletFacade', {
    waitForSyncedState: () =>
      Promise.resolve(
        mock<FacadeState>('FacadeState', {
          dust: mock<FacadeState['dust']>('DustWalletState', {
            totalCoins: [coin(3n), coin(4n)],
          }),
        }),
      ),
  }),
  stop: () => Promise.resolve(),
})
const synced = (): Promise<OpenedCachedWallet> => Promise.resolve(syncedWallet())
const syncing = (): Promise<OpenedCachedWallet> => new Promise(() => undefined)
const PROGRESS: WalletSyncProgress = {
  shielded: { applied: 160295n, head: 160295n, synced: true },
  unshielded: { applied: 0n, head: 0n, synced: false },
  dust: { applied: 74906n, head: 161823n, synced: false },
}
const syncingWithProgress = (
  onProgress: (progress: WalletSyncProgress) => void,
): Promise<OpenedCachedWallet> => {
  onProgress(PROGRESS)
  return syncing()
}
const failing = (): Promise<OpenedCachedWallet> => Promise.reject(new Error('indexer down'))

const nothingToRegister = (): Promise<bigint> => Promise.resolve(0n)

/** Lets a settled start's handlers run before the next call. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('RelayerWalletSeedImpl.dustBalance', () => {
  test.each<{
    name: string
    /** The outcome of each start, in the order the wallet asks for them. */
    starts: ((onProgress: (progress: WalletSyncProgress) => void) => Promise<OpenedCachedWallet>)[]
    /** What runs before the call under test. */
    before: (wallet: RelayerWalletSeedImpl) => Promise<void>
    expected: { balance: bigint } | { refusal: string }
    startCount: number
  }>([
    {
      name: 'a wallet nothing has started is refused at once, and the call starts it',
      starts: [syncing],
      before: () => Promise.resolve(),
      expected: { refusal: 'The relayer wallet is still synchronising.' },
      startCount: 1,
    },
    {
      name: 'a sync in progress is refused at once without a second start',
      starts: [syncing],
      before: async (wallet) => {
        void wallet.start()
        await settle()
      },
      expected: { refusal: 'The relayer wallet is still synchronising.' },
      startCount: 1,
    },
    {
      name: 'a sync that has reported progress is refused with each wallet position',
      starts: [syncingWithProgress],
      before: async (wallet) => {
        void wallet.start()
        await settle()
      },
      expected: {
        refusal:
          'The relayer wallet is still synchronising: shielded synced, unshielded connecting, DUST 74906/161823 (46%).',
      },
      startCount: 1,
    },
    {
      name: 'a synced wallet answers its DUST, the coins in flight included',
      starts: [synced],
      before: (wallet) => wallet.start(),
      expected: { balance: DUST },
      startCount: 1,
    },
    {
      name: 'a failed start is reported with its reason, and the call starts the wallet again',
      starts: [failing, syncing],
      before: async (wallet) => {
        await wallet.start().catch(() => undefined)
      },
      expected: { refusal: 'The relayer wallet failed to start and is retrying: indexer down' },
      startCount: 2,
    },
  ])('$name', async ({ starts, before, expected, startCount }) => {
    let started = 0
    const open: OpenWallet = (_keys, onProgress) => {
      const start = starts[started]
      started += 1
      if (start === undefined) throw new Error('the test scripted no further start')
      return start(onProgress)
    }
    const wallet = new RelayerWalletSeedImpl(
      MIDNIGHT_NETWORK_DEFAULTS.undeployed,
      SEED,
      open,
      nothingToRegister,
      new RecordingLogger(),
    )
    await before(wallet)
    const call = wallet.dustBalance()
    if ('balance' in expected) {
      await expect(call).resolves.toBe(expected.balance)
    } else {
      await expect(call).rejects.toThrow(expected.refusal)
    }
    expect(started).toBe(startCount)
  })
})

describe('RelayerWalletSeedImpl sync logging', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  test.each<{
    name: string
    /** Milliseconds after the start at which the facade reports progress. */
    reportsAt: number[]
    /** How many `relayer wallet syncing` lines the reports produce. */
    lines: number
  }>([
    { name: 'the first report is written at once', reportsAt: [0], lines: 1 },
    {
      name: 'reports within ten seconds of a line are not written',
      reportsAt: [0, 5_000, 9_999],
      lines: 1,
    },
    {
      name: 'a report ten seconds after the last line is written',
      reportsAt: [0, 5_000, 10_000],
      lines: 2,
    },
  ])('$name', async ({ reportsAt, lines }) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    const logger = new RecordingLogger()
    const wallet = new RelayerWalletSeedImpl(
      MIDNIGHT_NETWORK_DEFAULTS.undeployed,
      SEED,
      (_keys, onProgress) => {
        for (const at of reportsAt) {
          vi.setSystemTime(at)
          onProgress(PROGRESS)
        }
        return syncing()
      },
      nothingToRegister,
      logger,
    )
    void wallet.start()
    await Promise.resolve()
    const syncingLines = logger
      .at('info')
      .filter((line) => line.message === 'relayer wallet syncing')
    expect(syncingLines).toHaveLength(lines)
    expect(syncingLines[0]?.fields).toEqual({
      shieldedApplied: 160295n,
      shieldedHead: 160295n,
      unshieldedApplied: 0n,
      unshieldedHead: 0n,
      dustApplied: 74906n,
      dustHead: 161823n,
    })
  })
})

describe('RelayerWalletSeedImpl NIGHT registration', () => {
  test.each<{
    name: string
    open: () => Promise<OpenedCachedWallet>
    register: () => Promise<bigint>
    /** How many times the start asks for a registration. */
    registrations: number
    lines: { level: 'info' | 'error'; message: string }[]
  }>([
    {
      name: 'a completed start registers the NIGHT it holds unregistered and logs the amount',
      open: synced,
      register: () => Promise.resolve(5_000_000_000n),
      registrations: 1,
      lines: [{ level: 'info', message: 'relayer night registered for dust' }],
    },
    {
      name: 'a start whose NIGHT is all registered logs nothing',
      open: synced,
      register: nothingToRegister,
      registrations: 1,
      lines: [],
    },
    {
      name: 'a failed registration is logged and leaves the wallet started',
      open: synced,
      register: () => Promise.reject(new Error('no DUST generated in time')),
      registrations: 1,
      lines: [
        {
          level: 'error',
          message: 'registering the relayer night for dust failed, the next start retries',
        },
      ],
    },
    {
      name: 'a failed start registers nothing',
      open: failing,
      register: nothingToRegister,
      registrations: 0,
      lines: [],
    },
  ])('$name', async ({ open, register, registrations, lines }) => {
    const logger = new RecordingLogger()
    const registerNight = vi.fn(register)
    const wallet = new RelayerWalletSeedImpl(
      MIDNIGHT_NETWORK_DEFAULTS.undeployed,
      SEED,
      open,
      registerNight,
      logger,
    )
    await wallet.start().catch(() => undefined)
    await settle()
    expect(registerNight).toHaveBeenCalledTimes(registrations)
    expect(
      [...logger.at('info'), ...logger.at('error')]
        .filter((line) => line.message.includes('night'))
        .map(({ level, message }) => ({ level, message })),
    ).toEqual(lines)
    if (registrations > 0) await expect(wallet.dustBalance()).resolves.toBe(DUST)
  })
})

describe('RelayerWalletSeedImpl.stop', () => {
  test.each<{
    name: string
    run: (
      wallet: RelayerWalletSeedImpl,
      opened: OpenedWallets,
      releaseStops: () => void,
    ) => Promise<void>
    /** Whether every stop stays pending until the case releases it. */
    holdStops?: boolean
    /** The opens the wallet asks for, in order. */
    opens: ((signal: AbortSignal) => Promise<OpenedCachedWallet>)[]
    expected: { opens: number; stops: number; aborted: boolean[] }
  }>([
    {
      name: 'stop stops the opened wallet',
      opens: [() => Promise.resolve(syncedWallet())],
      run: async (wallet) => {
        await wallet.start()
        await wallet.stop()
      },
      expected: { opens: 1, stops: 1, aborted: [false] },
    },
    {
      name: 'stop during a start aborts the open and does not reject',
      opens: [
        (signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              reject(signal.reason)
            })
          }),
      ],
      run: async (wallet) => {
        const start = wallet.start()
        await settle()
        await expect(wallet.stop()).resolves.toBeUndefined()
        await expect(start).rejects.toThrow('The relayer wallet was stopped')
      },
      expected: { opens: 1, stops: 0, aborted: [true] },
    },
    {
      name: 'stop before any start does nothing',
      opens: [],
      run: async (wallet) => {
        await expect(wallet.stop()).resolves.toBeUndefined()
      },
      expected: { opens: 0, stops: 0, aborted: [] },
    },
    {
      name: 'a call after a stop opens the wallet again',
      opens: [() => Promise.resolve(syncedWallet()), () => Promise.resolve(syncedWallet())],
      run: async (wallet) => {
        await wallet.start()
        await wallet.stop()
        await expect(wallet.dustBalance()).rejects.toThrow(
          'The relayer wallet is still synchronising.',
        )
        await wallet.start()
        await expect(wallet.dustBalance()).resolves.toBe(DUST)
      },
      expected: { opens: 2, stops: 1, aborted: [false, false] },
    },
    {
      name: "a start after a stop waits for the stopped wallet's last write",
      opens: [() => Promise.resolve(syncedWallet()), () => Promise.resolve(syncedWallet())],
      holdStops: true,
      run: async (wallet, opened, releaseStops) => {
        await wallet.start()
        const stopping = wallet.stop()
        const restarted = wallet.start()
        await settle()
        expect(opened.signals).toHaveLength(1)
        releaseStops()
        await stopping
        await restarted
      },
      expected: { opens: 2, stops: 1, aborted: [false, false] },
    },
  ])('$name', async ({ opens, holdStops = false, run, expected }) => {
    const opened: OpenedWallets = { stops: 0, signals: [] }
    let releaseStops = (): void => undefined
    const stopsReleased = new Promise<void>((resolve) => {
      releaseStops = resolve
    })
    const open: OpenWallet = (_keys, _onProgress, signal) => {
      const next = opens[opened.signals.length]
      opened.signals.push(signal)
      if (next === undefined) throw new Error('the test scripted no further open')
      return next(signal).then((wallet) => ({
        facade: wallet.facade,
        stop: async () => {
          opened.stops += 1
          if (holdStops) await stopsReleased
          await wallet.stop()
        },
      }))
    }
    const wallet = new RelayerWalletSeedImpl(
      MIDNIGHT_NETWORK_DEFAULTS.undeployed,
      SEED,
      open,
      nothingToRegister,
      new RecordingLogger(),
    )
    await run(wallet, opened, releaseStops)
    expect(opened.signals).toHaveLength(expected.opens)
    expect(opened.stops).toBe(expected.stops)
    expect(opened.signals.map((signal) => signal.aborted)).toEqual(expected.aborted)
  })
})

/** What the scripted opens of one case saw. */
interface OpenedWallets {
  stops: number
  signals: AbortSignal[]
}

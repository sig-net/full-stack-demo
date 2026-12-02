import type { FacadeState, WalletFacade } from '@midnightntwrk/wallet-sdk-facade'
import { IDBFactory } from 'fake-indexeddb'
import { expect, test } from 'vitest'

import { MIDNIGHT_NETWORK_DEFAULTS } from '@/lib/config/midnight-network-config'
import type { LocalStorageSlot } from '@/lib/local-storage-slot'
import type { LogFields } from '@/lib/logging/logger'
import { forgetSeedWallet, watchStoredSeedChanged } from '@/lib/midnight/wallet/forget-seed-wallet'
import { SeedWallet } from '@/lib/midnight/wallet/seed-wallet'
import type { WalletSyncKey } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'
import { IndexedDbWalletSyncStore } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store-indexeddb'
import type { Wallet } from '@/lib/midnight/wallet/wallet'
import { mock } from '@/lib/testing/mock'
import { RecordingLogger } from '@/lib/testing/recording-logger'

const CONFIG = MIDNIGHT_NETWORK_DEFAULTS.undeployed
const SEED = `${'00'.repeat(31)}01`
const OTHER_SEED = `${'00'.repeat(31)}02`
const KEY: WalletSyncKey = { networkId: CONFIG.networkId, unshieldedAddress: 'address-1' }
const OTHER_KEY: WalletSyncKey = { networkId: CONFIG.networkId, unshieldedAddress: 'address-2' }

interface Tab {
  /** This tab's store, over the IndexedDB factory every tab of the case shares. */
  readonly store: IndexedDbWalletSyncStore
  readonly logger: RecordingLogger
  /** What the case's doubles saw, in order. */
  readonly events: string[]
}

test.each<{
  name: string
  /** Runs with `KEY` and `OTHER_KEY` already saved, and returns whether the forgetting resolved. */
  act: (tab: Tab) => Promise<string>
  expected: {
    outcome: string
    events: string[]
    /** What `KEY` and `OTHER_KEY` read afterwards. */
    saved: [string | undefined, string | undefined]
    warnings: { message: string; fields: LogFields }[]
  }
}>([
  {
    name: 'a wallet whose stop rejects still has its saved states cleared',
    act: async ({ store, logger, events }) => {
      const wallet = new SeedWallet(CONFIG, SEED, () => {
        events.push('open')
        return Promise.resolve({
          facade: syncedFacade(),
          stop: () => {
            events.push('stop')
            return Promise.reject(new Error('stop failed'))
          },
        })
      })
      await wallet.initialise()
      return outcomeOf(forgetSeedWallet(wallet, store, logger))
    },
    expected: {
      outcome: 'resolved',
      events: ['open', 'stop'],
      saved: [undefined, undefined],
      warnings: [
        {
          message: 'wallet teardown failed',
          fields: { component: 'SeedWallet', err: new Error('stop failed') },
        },
      ],
    },
  },
  {
    name: 'forgetting before a wallet exists clears the saved states',
    act: ({ store, logger }) => outcomeOf(forgetSeedWallet(null, store, logger)),
    expected: { outcome: 'resolved', events: [], saved: [undefined, undefined], warnings: [] },
  },
  {
    name: "the saved states are cleared after the teardown's last write",
    act: ({ store, logger, events }) =>
      outcomeOf(forgetSeedWallet(walletWritingOnDisconnect(store, events), store, logger)),
    expected: {
      outcome: 'resolved',
      events: ['disconnect', 'last write'],
      saved: [undefined, undefined],
      warnings: [],
    },
  },
  {
    name: 'a clearing that fails is logged and the forgetting still resolves',
    act: ({ logger, events }) =>
      outcomeOf(
        forgetSeedWallet(
          null,
          {
            removeAll: () => {
              events.push('removeAll')
              return Promise.reject(new Error('IndexedDB unavailable'))
            },
          },
          logger,
        ),
      ),
    expected: {
      outcome: 'resolved',
      events: ['removeAll'],
      saved: ['saved', 'other'],
      warnings: [
        {
          message: 'wallet sync states not removed',
          fields: { component: 'SeedWallet', err: new Error('IndexedDB unavailable') },
        },
      ],
    },
  },
])('$name', async ({ act, expected }) => {
  const factory = new IDBFactory()
  const store = new IndexedDbWalletSyncStore(factory)
  await store.write(KEY, 'saved')
  await store.write(OTHER_KEY, 'other')
  const logger = new RecordingLogger().child({ component: 'SeedWallet' })
  const events: string[] = []

  const outcome = await act({ store, logger, events })

  const reader = new IndexedDbWalletSyncStore(factory)
  expect({
    outcome,
    events,
    saved: [await reader.read(KEY), await reader.read(OTHER_KEY)],
    warnings: logger.at('warn').map(({ message, fields }) => ({ message, fields })),
  }).toEqual(expected)
})

test.each<{
  name: string
  /** What the slot holds when the watch starts. */
  stored: string | null
  installed: string | null
  /** Whether the watch is ended before the change. */
  ended?: boolean
  change: (slot: LocalStorageSlot) => void
  expectedCalls: number
}>([
  {
    name: "a seed replaced by another tab disconnects this tab's wallet",
    stored: SEED,
    installed: SEED,
    change: (slot) => {
      slot.write(OTHER_SEED)
    },
    expectedCalls: 1,
  },
  {
    name: 'a seed cleared while the page holds a wallet calls once',
    stored: SEED,
    installed: SEED,
    change: (slot) => {
      slot.clear()
    },
    expectedCalls: 1,
  },
  {
    name: "the page's own seed in the slot calls nothing",
    stored: null,
    installed: SEED,
    change: (slot) => {
      slot.write(SEED)
    },
    expectedCalls: 0,
  },
  {
    name: 'a change while the page holds no wallet calls nothing',
    stored: SEED,
    installed: null,
    change: (slot) => {
      slot.write(OTHER_SEED)
    },
    expectedCalls: 0,
  },
  {
    name: 'a watch that was ended calls nothing',
    stored: SEED,
    installed: SEED,
    ended: true,
    change: (slot) => {
      slot.clear()
    },
    expectedCalls: 0,
  },
])('$name', ({ stored, installed, ended = false, change, expectedCalls }) => {
  const slot = sharedSlot(stored)
  let calls = 0
  const end = watchStoredSeedChanged(
    slot,
    () => installed,
    () => {
      calls += 1
    },
  )
  if (ended) end()

  change(slot)

  expect(calls).toBe(expectedCalls)
})

test("a seed cleared by another tab disconnects this tab's wallet and leaves no saved state", async () => {
  const factory = new IDBFactory()
  const slot = sharedSlot(SEED)
  const logger = new RecordingLogger()
  const events: string[] = []
  const storeA = new IndexedDbWalletSyncStore(factory)
  const storeB = new IndexedDbWalletSyncStore(factory)
  await storeA.write(KEY, 'saved')
  const walletB = walletWritingOnDisconnect(storeB, events)
  let installedB: string | null = SEED
  let forgettingB: Promise<void> | undefined
  watchStoredSeedChanged(
    slot,
    () => installedB,
    () => {
      events.push('B cleared')
      installedB = null
      forgettingB = forgetSeedWallet(walletB, storeB, logger)
    },
  )
  watchStoredSeedChanged(
    slot,
    () => null,
    () => {
      events.push('A cleared')
    },
  )

  slot.clear()
  await forgetSeedWallet(null, storeA, logger)
  await forgettingB

  expect({
    events,
    saved: [await storeA.read(KEY), await storeB.read(KEY)],
    warnings: logger.at('warn'),
  }).toEqual({
    events: ['B cleared', 'disconnect', 'last write'],
    saved: [undefined, undefined],
    warnings: [],
  })
})

function outcomeOf(forgetting: Promise<void>): Promise<string> {
  return forgetting.then(
    () => 'resolved',
    (failure: unknown) => (failure instanceof Error ? failure.message : String(failure)),
  )
}

/** A wallet whose teardown saves its state once more, as an opened wallet's `stop()` does. */
function walletWritingOnDisconnect(
  store: IndexedDbWalletSyncStore,
  events: string[],
): Pick<Wallet, 'disconnect'> {
  return {
    disconnect: async () => {
      events.push('disconnect')
      await store.write(KEY, 'written by the teardown')
      events.push('last write')
    },
  }
}

/** One stored seed as every tab sees it: a write or a clear notifies every subscriber. */
function sharedSlot(initial: string | null): LocalStorageSlot {
  let value = initial
  const listeners = new Set<() => void>()
  const notify = (): void => {
    for (const listener of [...listeners]) listener()
  }
  return {
    read: () => value,
    write: (written) => {
      value = written
      notify()
    },
    clear: () => {
      value = null
      notify()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

function syncedFacade(): WalletFacade {
  return mock<WalletFacade>('WalletFacade', {
    state: () =>
      mock<FacadeStates>('Observable', {
        subscribe: (
          observer?: Partial<{ next: (state: FacadeState) => void }> | StateListener | null,
        ) => {
          if (typeof observer === 'function') observer(SYNCED_STATE)
          else observer?.next?.(SYNCED_STATE)
          return mock<ReturnType<FacadeStates['subscribe']>>('Subscription', {
            unsubscribe: () => undefined,
          })
        },
      }),
  })
}

type FacadeStates = ReturnType<WalletFacade['state']>
type StateListener = (state: FacadeState) => void

const complete = { isStrictlyComplete: () => true }
const SYNCED_STATE = mock<FacadeState>('FacadeState', {
  isSynced: true,
  shielded: mock<FacadeState['shielded']>('ShieldedWalletState', {
    progress: mock<FacadeState['shielded']['progress']>('ShieldedProgress', {
      appliedIndex: 9n,
      highestRelevantWalletIndex: 9n,
      ...complete,
    }),
  }),
  unshielded: mock<FacadeState['unshielded']>('UnshieldedWalletState', {
    progress: mock<FacadeState['unshielded']['progress']>('UnshieldedProgress', {
      appliedId: 4n,
      highestTransactionId: 4n,
      ...complete,
    }),
  }),
  dust: mock<FacadeState['dust']>('DustWalletState', {
    progress: mock<FacadeState['dust']['progress']>('DustProgress', {
      appliedIndex: 7n,
      highestRelevantWalletIndex: 7n,
      ...complete,
    }),
  }),
})

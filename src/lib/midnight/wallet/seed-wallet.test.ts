import type { FacadeState, WalletFacade } from '@midnightntwrk/wallet-sdk-facade'
import { expect, test } from 'vitest'

import { MIDNIGHT_NETWORK_DEFAULTS } from '@/lib/config/midnight-network-config'
import { SeedWallet } from '@/lib/midnight/wallet/seed-wallet'
import type {
  OpenedCachedWallet,
  OpenWallet,
} from '@/lib/midnight/wallet/sync-cache/open-cached-wallet'
import type { WalletSyncKey } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'
import { MemoryWalletSyncStore } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store-memory'
import type { WalletSyncProgress } from '@/lib/midnight/wallet/wallet-sync-progress'
import { mock } from '@/lib/testing/mock'

const CONFIG = MIDNIGHT_NETWORK_DEFAULTS.undeployed
const SEED = `${'00'.repeat(31)}01`
const SAVED = 'saved sync state'
const DISCONNECTED = 'Wallet disconnected.'
const PROGRESS: WalletSyncProgress = {
  shielded: { applied: 160295n, head: 160295n, synced: true },
  unshielded: { applied: 0n, head: 0n, synced: false },
  dust: { applied: 74906n, head: 161823n, synced: false },
}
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

test.each<{
  name: string
  /** Whether the open completes its first sync, or waits until it is aborted. */
  open: 'synced' | 'syncing'
  end: 'none' | 'disconnect'
  expected: {
    initialise: 'resolved' | typeof DISCONNECTED
    firstProgress: WalletSyncProgress
    /** What happened to the wallet in order, `abort` being the open's signal firing. */
    events: string[]
    savedAfter: string | undefined
  }
}>([
  {
    name: 'opens through the function it was given and reports its progress',
    open: 'synced',
    end: 'none',
    expected: {
      initialise: 'resolved',
      firstProgress: PROGRESS,
      events: ['open'],
      savedAfter: SAVED,
    },
  },
  {
    name: 'disconnect stops the opened wallet and leaves the saved state',
    open: 'synced',
    end: 'disconnect',
    expected: {
      initialise: 'resolved',
      firstProgress: PROGRESS,
      events: ['open', 'stop'],
      savedAfter: SAVED,
    },
  },
  {
    name: 'disconnect during a sync aborts the open and leaves the saved state',
    open: 'syncing',
    end: 'disconnect',
    expected: {
      initialise: DISCONNECTED,
      firstProgress: PROGRESS,
      events: ['open', 'abort'],
      savedAfter: SAVED,
    },
  },
])('$name', async ({ open: opening, end, expected }) => {
  const events: string[] = []
  const saved = new MemoryWalletSyncStore()
  let key: WalletSyncKey | undefined
  const open: OpenWallet = async (keys, onProgress, given) => {
    events.push('open')
    key = {
      networkId: CONFIG.networkId,
      unshieldedAddress: keys.unshieldedKeystore.getBech32Address().toString(),
    }
    await saved.write(key, SAVED)
    onProgress(PROGRESS)
    if (opening === 'syncing') {
      await new Promise<never>((_resolve, reject) => {
        given.addEventListener('abort', () => {
          events.push('abort')
          reject(given.reason)
        })
      })
    }
    return openedWallet(events)
  }
  const progress: WalletSyncProgress[] = []
  const wallet = new SeedWallet(CONFIG, SEED, open)

  const initialised = wallet
    .initialise((reported) => {
      progress.push(reported)
    })
    .then(
      () => 'resolved',
      (failure: unknown) => (failure instanceof Error ? failure.message : String(failure)),
    )
  if (opening === 'syncing') {
    await expect.poll(() => progress.length).toBe(1)
  } else {
    await initialised
  }
  if (end === 'disconnect') await wallet.disconnect()

  expect({
    initialise: await initialised,
    firstProgress: progress[0],
    events,
    savedAfter: key === undefined ? undefined : await saved.read(key),
  }).toEqual(expected)
})

function openedWallet(events: string[]): OpenedCachedWallet {
  return {
    facade: mock<WalletFacade>('WalletFacade', {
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
    }),
    stop: () => {
      events.push('stop')
      return Promise.resolve()
    },
  }
}

type FacadeStates = ReturnType<WalletFacade['state']>
type StateListener = (state: FacadeState) => void

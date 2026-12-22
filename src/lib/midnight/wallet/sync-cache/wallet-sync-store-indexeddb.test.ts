import { MidnightNetwork } from '@sig-net/midnight'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, test } from 'vitest'

import type { WalletSyncKey } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'
import {
  BROWSER_DATABASE_NAME,
  IndexedDbWalletSyncStore,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-store-indexeddb'

const KEY: WalletSyncKey = { networkId: MidnightNetwork.Preview, unshieldedAddress: 'address-1' }
const SAME_ADDRESS_ELSEWHERE: WalletSyncKey = { ...KEY, networkId: MidnightNetwork.Preprod }
const OTHER_ADDRESS: WalletSyncKey = { ...KEY, unshieldedAddress: 'address-2' }
const LONG_TEXT = 'x'.repeat(200_000)

describe('IndexedDbWalletSyncStore', () => {
  test.each<{
    name: string
    act: (factory: IDBFactory, store: IndexedDbWalletSyncStore) => Promise<void>
    /** What each key reads after the act, through a store over the same factory, in the order KEY, SAME_ADDRESS_ELSEWHERE, OTHER_ADDRESS. */
    expected: [string | undefined, string | undefined, string | undefined]
  }>([
    {
      name: 'reads nothing before a write',
      act: () => Promise.resolve(),
      expected: [undefined, undefined, undefined],
    },
    {
      name: 'reads back what was written',
      act: (_factory, store) => store.write(KEY, LONG_TEXT),
      expected: [LONG_TEXT, undefined, undefined],
    },
    {
      name: 'a second write replaces the first',
      act: async (_factory, store) => {
        await store.write(KEY, 'first')
        await store.write(KEY, 'second')
      },
      expected: ['second', undefined, undefined],
    },
    {
      name: 'remove leaves nothing to read',
      act: async (_factory, store) => {
        await store.write(KEY, 'first')
        await store.write(OTHER_ADDRESS, 'other')
        await store.remove(KEY)
      },
      expected: [undefined, undefined, 'other'],
    },
    {
      name: 'remove of an absent state resolves',
      act: async (_factory, store) => {
        await store.write(OTHER_ADDRESS, 'other')
        await store.remove(KEY)
      },
      expected: [undefined, undefined, 'other'],
    },
    {
      name: 'removeAll leaves nothing under any key',
      act: async (_factory, store) => {
        await store.write(KEY, 'on preview')
        await store.write(SAME_ADDRESS_ELSEWHERE, 'on preprod')
        await store.write(OTHER_ADDRESS, 'other')
        await store.removeAll()
      },
      expected: [undefined, undefined, undefined],
    },
    {
      name: 'removeAll of an empty store resolves',
      act: (_factory, store) => store.removeAll(),
      expected: [undefined, undefined, undefined],
    },
    {
      name: 'keeps two networks apart under one address',
      act: async (_factory, store) => {
        await store.write(KEY, 'on preview')
        await store.write(SAME_ADDRESS_ELSEWHERE, 'on preprod')
      },
      expected: ['on preview', 'on preprod', undefined],
    },
    {
      name: 'a second store over the same factory reads what the first wrote',
      act: async (factory) => {
        await new IndexedDbWalletSyncStore(factory).write(KEY, 'from the first store')
      },
      expected: ['from the first store', undefined, undefined],
    },
  ])('$name', async ({ act, expected }) => {
    const factory = new IDBFactory()
    await act(factory, new IndexedDbWalletSyncStore(factory))
    const reader = new IndexedDbWalletSyncStore(factory)
    expect([
      await reader.read(KEY),
      await reader.read(SAME_ADDRESS_ELSEWHERE),
      await reader.read(OTHER_ADDRESS),
    ]).toEqual(expected)
  })

  test.each<{
    name: string
    call: (store: IndexedDbWalletSyncStore) => Promise<unknown>
  }>([
    {
      name: 'a database that cannot be opened rejects the call',
      call: (store) => store.read(KEY),
    },
  ])('$name', async ({ call }) => {
    const factory = new IDBFactory()
    await openNewerDatabase(factory)
    await expect(call(new IndexedDbWalletSyncStore(factory))).rejects.toThrow(
      'browser database could not be opened',
    )
  })
})

/** Leaves the demo's database at a version above the store's, so the store's open fails with a version error. */
function openNewerDatabase(factory: IDBFactory): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.open(BROWSER_DATABASE_NAME, 2)
    request.onsuccess = () => {
      request.result.close()
      resolve()
    }
    request.onerror = () => {
      reject(new Error('could not open the newer database', { cause: request.error }))
    }
  })
}

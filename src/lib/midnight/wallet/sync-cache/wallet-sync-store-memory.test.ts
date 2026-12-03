import { MidnightNetwork } from '@sig-net/midnight'
import { describe, expect, test } from 'vitest'

import type { WalletSyncKey } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'
import { MemoryWalletSyncStore } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store-memory'

const KEY: WalletSyncKey = { networkId: MidnightNetwork.Preview, unshieldedAddress: 'address-1' }
const SAME_ADDRESS_ELSEWHERE: WalletSyncKey = { ...KEY, networkId: MidnightNetwork.Preprod }
const OTHER_ADDRESS: WalletSyncKey = { ...KEY, unshieldedAddress: 'address-2' }

describe('MemoryWalletSyncStore', () => {
  test.each<{
    name: string
    act: (store: MemoryWalletSyncStore) => Promise<void>
    /** What each key reads after the act, in the order KEY, SAME_ADDRESS_ELSEWHERE, OTHER_ADDRESS. */
    expected: [string | undefined, string | undefined, string | undefined]
  }>([
    {
      name: 'reads nothing before a write',
      act: () => Promise.resolve(),
      expected: [undefined, undefined, undefined],
    },
    {
      name: 'reads back what was written',
      act: (store) => store.write(KEY, 'first'),
      expected: ['first', undefined, undefined],
    },
    {
      name: 'a write replaces the value',
      act: async (store) => {
        await store.write(KEY, 'first')
        await store.write(KEY, 'second')
      },
      expected: ['second', undefined, undefined],
    },
    {
      name: 'remove leaves nothing to read',
      act: async (store) => {
        await store.write(KEY, 'first')
        await store.write(OTHER_ADDRESS, 'other')
        await store.remove(KEY)
      },
      expected: [undefined, undefined, 'other'],
    },
    {
      name: 'removing what was never written changes nothing',
      act: async (store) => {
        await store.write(OTHER_ADDRESS, 'other')
        await store.remove(KEY)
      },
      expected: [undefined, undefined, 'other'],
    },
    {
      name: 'the same address on two networks is two entries',
      act: async (store) => {
        await store.write(KEY, 'on preview')
        await store.write(SAME_ADDRESS_ELSEWHERE, 'on preprod')
      },
      expected: ['on preview', 'on preprod', undefined],
    },
  ])('$name', async ({ act, expected }) => {
    const store = new MemoryWalletSyncStore()
    await act(store)
    expect([
      await store.read(KEY),
      await store.read(SAME_ADDRESS_ELSEWHERE),
      await store.read(OTHER_ADDRESS),
    ]).toEqual(expected)
  })
})

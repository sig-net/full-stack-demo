import { MidnightNetwork } from '@sig-net/midnight'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  type WalletSyncState,
  walletSyncStateName,
} from '@/lib/midnight/wallet/sync-cache/wallet-sync-state'
import type { WalletSyncKey } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'
import { WalletSyncStoreSQLImpl } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store-sql-impl'
import { MemoryRepository } from '@/lib/repository/repository-memory-impl'

const KEY: WalletSyncKey = { networkId: MidnightNetwork.Preview, unshieldedAddress: 'address-1' }
const NAME = walletSyncStateName(KEY)
const FIRST_TIME = new Date('2026-12-01T10:00:00.000Z')
const SECOND_TIME = new Date('2026-12-01T10:05:00.000Z')

describe('WalletSyncStoreSQLImpl', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(FIRST_TIME)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test.each<{
    name: string
    act: (store: WalletSyncStoreSQLImpl) => Promise<void>
    /** The rows the repository holds after the act. */
    expectedRows: WalletSyncState[]
    /** What the store reads under KEY after the act. */
    expectedRead: string | undefined
  }>([
    {
      name: 'write creates the row and a second write updates it',
      act: async (store) => {
        await store.write(KEY, 'first')
        await store.write(KEY, 'second')
      },
      expectedRows: [
        { name: NAME, text: 'second', createTime: FIRST_TIME, updateTime: FIRST_TIME },
      ],
      expectedRead: 'second',
    },
    {
      name: 'a second write keeps createTime and moves updateTime',
      act: async (store) => {
        await store.write(KEY, 'first')
        vi.setSystemTime(SECOND_TIME)
        await store.write(KEY, 'second')
      },
      expectedRows: [
        { name: NAME, text: 'second', createTime: FIRST_TIME, updateTime: SECOND_TIME },
      ],
      expectedRead: 'second',
    },
    {
      name: 'remove clears the text and keeps the row',
      act: async (store) => {
        await store.write(KEY, 'first')
        vi.setSystemTime(SECOND_TIME)
        await store.remove(KEY)
      },
      expectedRows: [{ name: NAME, text: null, createTime: FIRST_TIME, updateTime: SECOND_TIME }],
      expectedRead: undefined,
    },
    {
      name: 'remove of an absent state creates no row',
      act: (store) => store.remove(KEY),
      expectedRows: [],
      expectedRead: undefined,
    },
    {
      name: 'a removed state reads as nothing and can be written again',
      act: async (store) => {
        await store.write(KEY, 'first')
        await store.remove(KEY)
        expect(await store.read(KEY)).toBeUndefined()
        vi.setSystemTime(SECOND_TIME)
        await store.write(KEY, 'again')
      },
      expectedRows: [
        { name: NAME, text: 'again', createTime: FIRST_TIME, updateTime: SECOND_TIME },
      ],
      expectedRead: 'again',
    },
  ])('$name', async ({ act, expectedRows, expectedRead }) => {
    const repository = new MemoryRepository<WalletSyncState>()
    const store = new WalletSyncStoreSQLImpl(repository)
    await act(store)
    expect(await repository.search({ criteria: [] })).toEqual(expectedRows)
    expect(await store.read(KEY)).toBe(expectedRead)
  })
})

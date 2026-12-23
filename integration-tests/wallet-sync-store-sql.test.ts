import { randomUUID } from 'node:crypto'

import { MidnightNetwork } from '@sig-net/midnight'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import type { WalletSyncKey } from '@/lib/midnight/wallet/sync-cache/wallet-sync-store'
import type { Backend } from '@/server/backend'

import { testBackend } from './backend'

const ADDRESS_PREFIX = 'wallet-sync-store-sql-test-'

/** The wallet sync store against Postgres, through the backend's composition. */
describe('WalletSyncStoreSQLImpl over Postgres', () => {
  let backend: Backend

  const key = (networkId: WalletSyncKey['networkId'] = MidnightNetwork.Preview): WalletSyncKey => ({
    networkId,
    unshieldedAddress: `${ADDRESS_PREFIX}${randomUUID().replaceAll('-', '')}`,
  })

  beforeAll(async () => {
    backend = await testBackend()
  })

  afterAll(async () => {
    await backend.db.pool.query('delete from midnight_wallet_sync_states_v1 where name like $1', [
      `midnight-networks/%/wallet-sync-states/${ADDRESS_PREFIX}%`,
    ])
    await backend.stop()
    await backend.db.pool.end()
  })

  test('reads nothing before a write', async () => {
    const { store } = backend.midnight.walletSyncStateV1
    expect(await store.read(key())).toBeUndefined()
  })

  test('a write is read back', async () => {
    const { store } = backend.midnight.walletSyncStateV1
    const written = key()
    await store.write(written, 'first')
    expect(await store.read(written)).toBe('first')
  })

  test('a second write replaces the row', async () => {
    const { store } = backend.midnight.walletSyncStateV1
    const written = key()
    const long = 'x'.repeat(200_000)
    await store.write(written, 'first')
    await store.write(written, long)
    expect(await store.read(written)).toBe(long)
  })

  test('a removed state reads as nothing and can be written again', async () => {
    const { store } = backend.midnight.walletSyncStateV1
    const written = key()
    await store.write(written, 'first')
    await store.remove(written)
    expect(await store.read(written)).toBeUndefined()
    await store.write(written, 'again')
    expect(await store.read(written)).toBe('again')
  })

  test('two networks under one address keep separate states', async () => {
    const { store } = backend.midnight.walletSyncStateV1
    const onPreview = key(MidnightNetwork.Preview)
    const onPreprod: WalletSyncKey = { ...onPreview, networkId: MidnightNetwork.Preprod }
    await store.write(onPreview, 'on preview')
    await store.write(onPreprod, 'on preprod')
    expect(await store.read(onPreview)).toBe('on preview')
    expect(await store.read(onPreprod)).toBe('on preprod')
  })
})
